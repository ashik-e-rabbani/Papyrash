//! Makes Papyrash the app that opens text files and notes. Code and web pages keep the app they have.

/// What the page tells the person afterwards.
#[derive(serde::Serialize)]
#[serde(rename_all = "lowercase")]
#[allow(dead_code)]
pub enum Made {
    Done,
    /// Windows only lets people choose this themselves, so its settings are open now.
    Settings,
}

#[tauri::command(async)]
pub fn is_default() -> bool {
    system::is_default()
}

#[tauri::command(async)]
pub fn make_default() -> Result<Made, String> {
    system::make_default()
}

#[cfg(target_os = "macos")]
mod system {
    use std::{sync::mpsc, time::Duration};

    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2_app_kit::NSWorkspace;
    use objc2_foundation::{NSBundle, NSError, NSString};
    use objc2_uniform_type_identifiers::UTType;

    use super::Made;

    fn kind(ext: &str) -> Option<Retained<UTType>> {
        UTType::typeWithFilenameExtension(&NSString::from_str(ext))
    }

    fn opens(ext: &str) -> bool {
        let now = kind(ext).and_then(|kind| NSWorkspace::sharedWorkspace().URLForApplicationToOpenContentType(&kind));
        let path = now.and_then(|url| url.path());
        path.is_some() && path == NSBundle::mainBundle().bundleURL().path()
    }

    pub fn is_default() -> bool {
        opens("txt") && opens("md")
    }

    pub fn make_default() -> Result<Made, String> {
        let mut problem = "The Mac did not accept it.".to_string();
        let app = NSBundle::mainBundle().bundleURL();
        for ext in ["txt", "log", "md", "markdown", "ash"] {
            let Some(kind) = kind(ext) else { continue };
            let (tell, told) = mpsc::channel();
            let finished = RcBlock::new(move |error: *mut NSError| {
                // The system passes either nothing or a valid error.
                let refused = unsafe { error.as_ref() }.map(|e| e.localizedDescription().to_string());
                let _ = tell.send(refused);
            });
            NSWorkspace::sharedWorkspace()
                .setDefaultApplicationAtURL_toOpenContentType_completionHandler(&app, &kind, Some(&finished));
            // The system may ask the person first.
            match told.recv_timeout(Duration::from_secs(60)) {
                Ok(None) => {}
                Ok(Some(refused)) => problem = refused,
                Err(_) => return Err("The Mac did not answer.".into()),
            }
        }
        if is_default() { Ok(Made::Done) } else { Err(problem) }
    }
}

#[cfg(windows)]
mod system {
    use std::ptr::null;

    use windows_sys::{
        w,
        Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
    };

    use super::Made;

    pub fn is_default() -> bool {
        false
    }

    /// The installer puts the name after the `=` into the registry, see windows/default-apps.nsh.
    pub fn make_default() -> Result<Made, String> {
        let page = w!("ms-settings:defaultapps?registeredAppUser=Papyrash");
        let answer = unsafe { ShellExecuteW(std::ptr::null_mut(), w!("open"), page, null(), null(), SW_SHOWNORMAL) };
        // Anything up to 32 is an error.
        if answer as usize > 32 { Ok(Made::Settings) } else { Err("Windows settings did not open.".into()) }
    }
}

#[cfg(target_os = "linux")]
mod system {
    use std::{env, path::PathBuf, process::Command};

    use super::Made;

    const ENTRY: &str = "Papyrash.desktop";
    const KINDS: [&str; 4] = ["text/plain", "text/markdown", "text/x-log", "application/x-papyrash"];

    fn opens(kind: &str) -> bool {
        Command::new("xdg-mime").args(["query", "default", kind]).output()
            .is_ok_and(|out| String::from_utf8_lossy(&out.stdout).trim() == ENTRY)
    }

    pub fn is_default() -> bool {
        opens("text/plain") && opens("text/markdown")
    }

    /// A copy that runs without being installed has no entry the system could start.
    fn installed() -> bool {
        let own = env::var_os("XDG_DATA_HOME").map(PathBuf::from)
            .or_else(|| env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/share")));
        let shared = env::var_os("XDG_DATA_DIRS").filter(|dirs| !dirs.is_empty()).unwrap_or("/usr/local/share:/usr/share".into());
        own.into_iter().chain(env::split_paths(&shared)).any(|dir| dir.join("applications").join(ENTRY).is_file())
    }

    pub fn make_default() -> Result<Made, String> {
        if !installed() {
            return Err("Install Papyrash first.".into());
        }
        let out = Command::new("xdg-mime").args(["default", ENTRY]).args(KINDS).output().map_err(|e| e.to_string())?;
        if out.status.success() && is_default() {
            Ok(Made::Done)
        } else {
            Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
        }
    }
}

/// On phones the system decides, and opening files from other places is not built yet.
#[cfg(mobile)]
mod system {
    pub fn is_default() -> bool {
        false
    }

    pub fn make_default() -> Result<super::Made, String> {
        Err("Not available on phones.".into())
    }
}
