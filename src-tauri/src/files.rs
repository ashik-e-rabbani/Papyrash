//! File commands for the page. Each one checks `Access` first. Errors carry the same names as in
//! the browser, so the page treats both the same way.

use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicU32, Ordering},
    time::UNIX_EPOCH,
};

use serde::Serialize;
use tauri::{ipc, State};

use crate::access::Access;

#[derive(Debug, Serialize)]
pub struct Failure {
    name: &'static str,
    message: String,
}

impl From<io::Error> for Failure {
    fn from(e: io::Error) -> Self {
        use io::ErrorKind::*;
        let name = match e.kind() {
            NotFound => "NotFoundError",
            PermissionDenied | ReadOnlyFilesystem => "NotAllowedError",
            IsADirectory | NotADirectory => "TypeMismatchError",
            StorageFull | QuotaExceeded => "QuotaExceededError",
            _ => "UnknownError",
        };
        Self { name, message: e.to_string() }
    }
}

type Answer<T> = Result<T, Failure>;

#[derive(Serialize)]
pub struct Stat {
    dir: bool,
    size: u64,
    mtime: u64,
}

#[derive(Serialize)]
pub struct Entry {
    name: String,
    dir: bool,
}

#[tauri::command(async)]
pub fn allowed(access: State<Access>, path: PathBuf) -> bool {
    access.check(&path).is_ok()
}

#[tauri::command(async)]
pub fn stat(access: State<Access>, path: PathBuf) -> Answer<Stat> {
    let meta = fs::metadata(access.check(&path)?)?;
    let mtime = meta.modified()?.duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
    Ok(Stat { dir: meta.is_dir(), size: meta.len(), mtime })
}

/// Names that are not valid text, and links that lead outside the chosen folder, are left out.
#[tauri::command(async)]
pub fn list(access: State<Access>, path: PathBuf) -> Answer<Vec<Entry>> {
    Ok(fs::read_dir(access.check(&path)?)?
        .filter_map(|entry| {
            let entry = entry.ok()?;
            let dir = fs::metadata(access.check(&entry.path()).ok()?).ok()?.is_dir();
            Some(Entry { name: entry.file_name().into_string().ok()?, dir })
        })
        .collect())
}

#[tauri::command(async)]
pub fn read_file(access: State<Access>, path: PathBuf) -> Answer<ipc::Response> {
    Ok(ipc::Response::new(fs::read(access.check(&path)?)?))
}

/// The content is the whole message, and the path comes beside it, because that is much faster for large notes.
#[tauri::command(async)]
pub fn write_file(access: State<Access>, request: ipc::Request) -> Answer<()> {
    let invalid = |what: &str| Failure { name: "TypeError", message: what.into() };
    let path = request.headers().get("path").ok_or_else(|| invalid("No path."))?;
    let path = percent_encoding::percent_decode(path.as_bytes()).decode_utf8().map_err(|_| invalid("Bad path."))?;
    let path = access.check(Path::new(&*path))?;
    match request.body() {
        ipc::InvokeBody::Raw(data) => replace(&path, data)?,
        // Some phones cannot send bytes as they are.
        ipc::InvokeBody::Json(json) => {
            let data: Vec<u8> = serde_json::from_value(json.clone()).map_err(|_| invalid("Bad content."))?;
            replace(&path, &data)?
        }
    }
    Ok(())
}

/// Writes beside the file and then swaps the two, so a crash or a full disk never leaves half a file.
fn replace(path: &Path, data: &[u8]) -> io::Result<()> {
    static COUNT: AtomicU32 = AtomicU32::new(0);
    fs::metadata(path)?; // Like in the browser, saving never brings back a deleted file.
    let name = format!(".papyrash-{}-{}.tmp", std::process::id(), COUNT.fetch_add(1, Ordering::Relaxed));
    let beside = path.with_file_name(name);
    // Starting from a copy keeps permissions, and tags on a Mac.
    if let Err(e) = fs::copy(path, &beside) {
        let _ = fs::remove_file(&beside);
        if e.kind() != io::ErrorKind::PermissionDenied {
            return Err(e);
        }
        // Only this one file is ours to change, not its folder.
        let mut file = fs::OpenOptions::new().write(true).truncate(true).open(path)?;
        file.write_all(data)?;
        return file.sync_all();
    }
    let result = fs::OpenOptions::new()
        .write(true)
        .truncate(true)
        .open(&beside)
        .and_then(|mut file| {
            file.write_all(data)?;
            file.sync_all()
        })
        .and_then(|()| fs::rename(&beside, path));
    if result.is_err() {
        let _ = fs::remove_file(&beside);
    }
    result
}

/// Makes an empty file or a folder, and leaves an existing one as it is.
#[tauri::command(async)]
pub fn create(access: State<Access>, path: PathBuf, dir: bool) -> Answer<()> {
    let path = access.check(&path)?;
    let made = if dir { fs::create_dir(path) } else { fs::File::create_new(path).map(drop) };
    match made {
        Err(e) if e.kind() != io::ErrorKind::AlreadyExists => Err(e.into()),
        _ => Ok(()),
    }
}

#[tauri::command(async)]
pub fn remove_file(access: State<Access>, path: PathBuf) -> Answer<()> {
    // Not the real path: a link is removed itself, never the file it points to.
    access.check(&path)?;
    Ok(fs::remove_file(path)?)
}

// ---------- System windows ----------

#[cfg(desktop)]
mod pick {
    use super::*;
    use tauri::{AppHandle, Manager};
    use tauri_plugin_dialog::{DialogExt, FileDialogBuilder, FilePath};

    fn dialog(app: &AppHandle, near: Option<PathBuf>) -> FileDialogBuilder<tauri::Wry> {
        let near = near.and_then(|p| if p.is_dir() { Some(p) } else { p.parent().map(Path::to_path_buf) });
        let mut dialog = app.dialog().file();
        if let Some(dir) = near.filter(|p| p.is_dir()).or_else(|| app.path().document_dir().or_else(|_| app.path().home_dir()).ok()) {
            dialog = dialog.set_directory(dir);
        }
        if let Some(window) = app.get_webview_window("main") {
            dialog = dialog.set_parent(&window);
        }
        dialog
    }

    fn allow(access: &Access, path: FilePath) -> Answer<PathBuf> {
        let path = path.into_path().map_err(|e| Failure { name: "UnknownError", message: e.to_string() })?;
        Ok(access.allow(&path)?)
    }

    #[tauri::command(async)]
    pub fn pick_folder(app: AppHandle, access: State<Access>, near: Option<PathBuf>) -> Answer<Option<PathBuf>> {
        dialog(&app, near).blocking_pick_folder().map(|p| allow(&access, p)).transpose()
    }

    #[tauri::command(async)]
    pub fn pick_files(app: AppHandle, access: State<Access>, near: Option<PathBuf>) -> Answer<Vec<PathBuf>> {
        dialog(&app, near).blocking_pick_files().unwrap_or_default().into_iter().map(|p| allow(&access, p)).collect()
    }

    /// The system window has already asked before choosing an existing file. Like in the browser, the file is then made empty.
    #[tauri::command(async)]
    pub fn pick_save(app: AppHandle, access: State<Access>, near: Option<PathBuf>, name: String) -> Answer<Option<PathBuf>> {
        let Some(path) = dialog(&app, near).set_file_name(name).blocking_save_file() else { return Ok(None) };
        let file = path.clone().into_path().map_err(|e| Failure { name: "UnknownError", message: e.to_string() })?;
        fs::OpenOptions::new().append(true).create(true).open(file)?;
        allow(&access, path).map(Some)
    }
}

/// Phones keep each app's files in its own folder, which the Files app can show. Choosing other places comes later.
#[cfg(mobile)]
mod pick {
    use super::*;
    use tauri::{AppHandle, Manager};

    #[tauri::command(async)]
    pub fn pick_folder(app: AppHandle, access: State<Access>, near: Option<PathBuf>) -> Answer<Option<PathBuf>> {
        let _ = near;
        let dir = app.path().document_dir().map_err(|e| Failure { name: "UnknownError", message: e.to_string() })?;
        fs::create_dir_all(&dir)?;
        Ok(Some(access.allow(&dir)?))
    }

    #[tauri::command(async)]
    pub fn pick_files(near: Option<PathBuf>) -> Vec<PathBuf> {
        let _ = near;
        Vec::new()
    }

    #[tauri::command(async)]
    pub fn pick_save(near: Option<PathBuf>, name: String) -> Option<PathBuf> {
        let _ = (near, name);
        None
    }
}

pub use pick::*;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saving_swaps_the_whole_file() {
        let dir = std::env::temp_dir().join(format!("papyrash-files-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("কাগজ.txt");
        assert_eq!(replace(&file, b"x").unwrap_err().kind(), io::ErrorKind::NotFound);
        fs::write(&file, "a much longer old text").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&file, fs::Permissions::from_mode(0o640)).unwrap();
            replace(&file, b"new").unwrap();
            assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o640);
        }
        replace(&file, b"new").unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"new");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        fs::remove_dir_all(dir).unwrap();
    }
}
