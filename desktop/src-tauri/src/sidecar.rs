//! Runs the bundled Velocity server and keeps it running for as long as the shell lives.
//!
//! The server exits when its stdin closes (server/desktop.ts), so holding the pipe is the whole lifecycle:
//! dropping it is a clean stop, and the OS closes it for us if the shell crashes or is killed.

use std::{
    fs::File,
    io::{self, BufRead, BufReader, Read},
    path::PathBuf,
    process::{Child, ChildStdin, Command, Stdio},
    sync::{mpsc, Arc, Mutex},
    thread,
    time::Duration,
};

/// The first start runs the database migrations.
const READY_TIMEOUT: Duration = Duration::from_secs(30);
const STOP_TIMEOUT: Duration = Duration::from_secs(3);
const RESTART_DELAY: Duration = Duration::from_secs(1);

pub struct Config {
    pub program: PathBuf,
    /// Working directory. The server reads an optional `.env` from it.
    pub data_dir: PathBuf,
    pub log_file: PathBuf,
    pub env: Vec<(String, String)>,
}

enum State {
    /// Held only to keep the pipe open; replacing the state closes it.
    Running(#[allow(dead_code)] ChildStdin),
    Restarting,
    Stopped,
}

pub struct Sidecar {
    pub port: u16,
    state: Arc<Mutex<State>>,
    supervisor_done: Mutex<mpsc::Receiver<()>>,
}

impl Sidecar {
    pub fn start(config: Config) -> Result<Self, String> {
        let log = File::create(&config.log_file)
            .map_err(|e| format!("Couldn't open {}: {e}", config.log_file.display()))?;
        let (mut child, stdin, port) = spawn(&config, &log, 0)?;
        let state = Arc::new(Mutex::new(State::Running(stdin)));
        let (done_tx, supervisor_done) = mpsc::channel::<()>();

        let shared = state.clone();
        thread::spawn(move || {
            // Dropped when this thread ends, which wakes stop().
            let _done = done_tx;
            loop {
                let _ = child.wait();
                if !set_unless_stopped(&shared, State::Restarting) {
                    return;
                }
                // The page keeps its address, so its queued saves go through once the server is back.
                child = loop {
                    thread::sleep(RESTART_DELAY);
                    if matches!(*shared.lock().unwrap(), State::Stopped) {
                        return;
                    }
                    match spawn(&config, &log, port) {
                        Ok((child, stdin, _)) => {
                            // If stop() ran meanwhile, stdin is dropped here and the new server exits.
                            set_unless_stopped(&shared, State::Running(stdin));
                            break child;
                        }
                        Err(e) => eprintln!("[sidecar] restart failed: {e}"),
                    }
                };
            }
        });

        Ok(Self { port, state, supervisor_done: Mutex::new(supervisor_done) })
    }

    /// Lets the server close its database and exit. Safe to call twice.
    pub fn stop(&self) {
        *self.state.lock().unwrap() = State::Stopped;
        let _ = self.supervisor_done.lock().unwrap().recv_timeout(STOP_TIMEOUT);
    }
}

fn set_unless_stopped(state: &Mutex<State>, next: State) -> bool {
    let mut current = state.lock().unwrap();
    if matches!(*current, State::Stopped) {
        return false;
    }
    *current = next;
    true
}

/// Starts the server and waits until it reports its port. Port 0 lets the OS pick a free one.
fn spawn(config: &Config, log: &File, port: u16) -> Result<(Child, ChildStdin, u16), String> {
    let log_handle = || log.try_clone().map_err(|e| e.to_string());
    let mut command = Command::new(&config.program);
    command
        .current_dir(&config.data_dir)
        .envs(config.env.iter().map(|(k, v)| (k, v)))
        .env("VELOCITY_PORT", port.to_string())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(log_handle()?);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = command
        .spawn()
        .map_err(|e| format!("Couldn't start {}: {e}", config.program.display()))?;
    let stdin = child.stdin.take().expect("stdin is piped");
    let stdout = child.stdout.take().expect("stdout is piped");

    let mut log_out = log_handle()?;
    let (ready_tx, ready_rx) = mpsc::channel();
    thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        let _ = reader.read_line(&mut line);
        let _ = ready_tx.send(parse_ready(&line));
        // Keep reading, or the server blocks once the pipe is full.
        let _ = io::copy(&mut reader.by_ref(), &mut log_out);
    });

    match ready_rx.recv_timeout(READY_TIMEOUT) {
        Ok(Some(port)) => Ok((child, stdin, port)),
        _ => {
            let _ = child.kill();
            let _ = child.wait();
            Err(format!("The Velocity server didn't start. See {}", config.log_file.display()))
        }
    }
}

fn parse_ready(line: &str) -> Option<u16> {
    let json = line.trim().strip_prefix("VELOCITY_READY ")?;
    let value: serde_json::Value = serde_json::from_str(json).ok()?;
    value["port"].as_u64()?.try_into().ok()
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::PermissionsExt, time::Instant};

    /// A stand-in server: logs each start with its port, then lives until stdin closes.
    fn fake(name: &str, script: &str) -> Config {
        let dir = std::env::temp_dir().join(format!("velocity-sidecar-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let program = dir.join("server.sh");
        fs::write(&program, format!("#!/bin/sh\n{script}")).unwrap();
        fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
        Config { program, log_file: dir.join("server.log"), data_dir: dir, env: vec![] }
    }

    fn starts(dir: &std::path::Path) -> Vec<String> {
        fs::read_to_string(dir.join("starts")).unwrap_or_default().lines().map(String::from).collect()
    }

    #[test]
    fn restarts_on_the_same_port_after_a_crash_and_stops_cleanly() {
        let config = fake(
            "restart",
            "echo $VELOCITY_PORT >> starts\necho 'VELOCITY_READY {\"port\":4567}'\n\
             [ $(wc -l < starts) = 1 ] && exit 1\ncat > /dev/null\necho clean > stopped\n",
        );
        let dir = config.data_dir.clone();
        let sidecar = Sidecar::start(config).unwrap();
        assert_eq!(sidecar.port, 4567);

        let deadline = Instant::now() + Duration::from_secs(10);
        while !matches!(*sidecar.state.lock().unwrap(), State::Running(_)) || starts(&dir).len() < 2 {
            assert!(Instant::now() < deadline, "the server was not restarted");
            thread::sleep(Duration::from_millis(20));
        }
        sidecar.stop();
        assert_eq!(starts(&dir), ["0", "4567"]);
        assert_eq!(fs::read_to_string(dir.join("stopped")).unwrap(), "clean\n");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn reports_a_server_that_exits_before_it_is_ready() {
        let config = fake("fail", "echo boom >&2\nexit 1\n");
        let dir = config.data_dir.clone();
        assert!(Sidecar::start(config).is_err());
        assert_eq!(fs::read_to_string(dir.join("server.log")).unwrap(), "boom\n");
        let _ = fs::remove_dir_all(dir);
    }
}
