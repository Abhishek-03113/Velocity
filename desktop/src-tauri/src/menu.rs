//! The macOS menu bar. Tauri's default one has a "Close Window" item on ⌘W, which Velocity uses to close a
//! note, and a Quit item that ends the process without letting the page save.

use tauri::{
    menu::{AboutMetadata, MenuBuilder, MenuItemBuilder, SubmenuBuilder},
    AppHandle, Manager,
};

pub fn install(app: &AppHandle) -> tauri::Result<()> {
    let quit = MenuItemBuilder::with_id("quit", "Quit Velocity").accelerator("Cmd+Q").build(app)?;
    let velocity = SubmenuBuilder::new(app, "Velocity")
        .about(Some(AboutMetadata::default()))
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .item(&quit)
        .build()?;
    // WKWebView only handles the clipboard and undo keys when the menu has these items.
    let edit = SubmenuBuilder::new(app, "Edit").undo().redo().separator().cut().copy().paste().select_all().build()?;
    let window = SubmenuBuilder::new(app, "Window").minimize().maximize().fullscreen().build()?;

    app.set_menu(MenuBuilder::new(app).items(&[&velocity, &edit, &window]).build()?)?;
    app.on_menu_event(|app, event| {
        if event.id() != "quit" {
            return;
        }
        match app.get_webview_window("main") {
            // Goes through the page's close handler, which saves first. The app exits with its last window.
            Some(window) => drop(window.close()),
            None => app.exit(0),
        }
    });
    Ok(())
}
