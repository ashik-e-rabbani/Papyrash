//! The part of the apps that is not the web page: files, the window and closing.
//! Everything you see and type in is the same code as the web version, in `../src`.

mod access;
mod default_app;
mod files;

use std::{
    path::PathBuf,
    sync::Mutex,
    time::Duration,
};

use access::Access;
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WebviewWindow, WindowEvent};

/// Files the system asked us to open, until the page takes them.
#[derive(Default)]
struct Opened(Mutex<Vec<PathBuf>>);

fn open_later(app: &AppHandle, paths: impl IntoIterator<Item = PathBuf>) {
    let access = app.state::<Access>();
    let paths: Vec<_> = paths.into_iter().filter(|p| p.is_file()).filter_map(|p| access.allow(&p).ok()).collect();
    if paths.is_empty() {
        return;
    }
    app.state::<Opened>().0.lock().unwrap().extend(paths);
    let _ = app.emit("opened", ());
}

#[tauri::command]
fn take_opened(opened: State<Opened>) -> Vec<PathBuf> {
    std::mem::take(&mut *opened.0.lock().unwrap())
}

#[tauri::command]
fn quit(app: AppHandle) {
    app.exit(0);
}

#[tauri::command(async)]
fn set_full_screen(window: WebviewWindow, on: bool) -> tauri::Result<()> {
    #[cfg(desktop)]
    window.set_fullscreen(on)?;
    #[cfg(mobile)]
    let _ = (window, on);
    Ok(())
}

#[tauri::command(async)]
fn is_full_screen(window: WebviewWindow) -> tauri::Result<bool> {
    window.is_fullscreen()
}

/// Lets the page save what was just typed. It answers with `quit`.
fn close_soon(app: &AppHandle) {
    let _ = app.emit("closing", ());
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(5));
        app.exit(0);
    });
}

/// The Mac menu bar. Undo is left out because the editor has its own, and Quit saves first.
#[cfg(target_os = "macos")]
fn menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem as Item, Submenu};
    let line = || Item::separator(app);
    let name = "Papyrash";
    Menu::with_items(app, &[
        &Submenu::with_items(app, name, true, &[
            &Item::about(app, None, Some(AboutMetadata::default()))?,
            &line()?,
            &Item::hide(app, None)?,
            &Item::hide_others(app, None)?,
            &Item::show_all(app, None)?,
            &line()?,
            &MenuItem::with_id(app, "quit", format!("Quit {name}"), true, Some("Cmd+Q"))?,
        ])?,
        &Submenu::with_items(app, "Edit", true, &[
            &Item::cut(app, None)?,
            &Item::copy(app, None)?,
            &Item::paste(app, None)?,
            &Item::select_all(app, None)?,
        ])?,
        &Submenu::with_items(app, "Window", true, &[
            &Item::minimize(app, None)?,
            &Item::maximize(app, None)?,
            &Item::fullscreen(app, None)?,
        ])?,
    ])
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default();

    // Two copies saving the same tabs would overwrite each other, so a second one only hands over its files.
    // This has to be the first plugin. On a Mac the system takes care of it.
    #[cfg(any(windows, target_os = "linux"))]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, folder| {
            open_later(app, args.iter().skip(1).map(|a| PathBuf::from(&folder).join(a)));
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }));
    }
    #[cfg(target_os = "macos")]
    {
        builder = builder.menu(menu).on_menu_event(|app, event| {
            if event.id() == "quit" {
                close_soon(app);
            }
        });
    }

    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .manage(Opened::default())
        .invoke_handler(tauri::generate_handler![
            files::allowed, files::pick_folder, files::pick_files, files::pick_save,
            files::stat, files::list, files::read_file, files::write_file, files::create, files::remove_file,
            default_app::is_default, default_app::make_default,
            take_opened, quit, set_full_screen, is_full_screen,
        ])
        .setup(|app| {
            #[cfg(desktop)]
            app.manage(Access::load(app.path().app_config_dir()?.join("access.json")));
            #[cfg(mobile)]
            app.manage(Access::only(&app.path().document_dir()?)?);
            #[cfg(any(windows, target_os = "linux"))]
            open_later(app.handle(), std::env::args_os().skip(1).filter_map(|a| std::path::absolute(a).ok()));
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                close_soon(window.app_handle());
            }
        })
        .build(tauri::generate_context!())
        .expect("Papyrash could not start");

    app.run(|_app, _event| {
        #[cfg(any(target_os = "macos", target_os = "ios", target_os = "android"))]
        if let RunEvent::Opened { urls } = _event {
            open_later(_app, urls.iter().filter_map(|u| u.to_file_path().ok()));
        }
        #[cfg(not(any(target_os = "macos", target_os = "ios", target_os = "android")))]
        let _: Option<RunEvent> = Some(_event);
    });
}
