//! Decides where a link goes: the app window only ever shows the app.

use tauri::Url;

#[derive(Debug, PartialEq)]
pub enum Target {
    /// The app itself, or a frame it built (book chapters, compiled PDFs).
    App,
    /// The user's browser or mail program.
    External,
    Blocked,
}

pub fn target(url: &Url, app_origin: &str) -> Target {
    match url.scheme() {
        "about" | "blob" | "data" => Target::App,
        // `Url::origin()` is opaque for tauri://, so compare the text.
        _ if url.as_str().strip_prefix(app_origin).is_some_and(|rest| rest.is_empty() || rest.starts_with('/')) => {
            Target::App
        }
        "http" | "https" | "mailto" => Target::External,
        _ => Target::Blocked,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_app_in_the_window_and_sends_the_rest_out() {
        let cases = [
            ("tauri://localhost", "tauri://localhost/index.html", Target::App),
            ("http://tauri.localhost", "http://tauri.localhost/", Target::App),
            ("http://tauri.localhost", "http://tauri.localhost.evil.com/", Target::External),
            ("tauri://localhost", "about:srcdoc", Target::App),
            ("tauri://localhost", "blob:tauri://localhost/1f0e", Target::App),
            ("tauri://localhost", "https://example.com/post", Target::External),
            ("tauri://localhost", "mailto:someone@example.com", Target::External),
            ("tauri://localhost", "file:///etc/passwd", Target::Blocked),
        ];
        for (origin, url, expected) in cases {
            assert_eq!(target(&Url::parse(url).unwrap(), origin), expected, "{url}");
        }
    }
}
