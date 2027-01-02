//! What the page may touch: only files and folders a person chose in a system window,
//! or opened with Papyrash. The list is remembered for the next start.

use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::Mutex,
};

/// What the page calls the notes folder on a phone. The real path changes when an iPhone updates the app,
/// so the page must not remember it.
pub const NOTES: &str = "/Notes";

pub struct Access {
    /// Only on phones: the app's own folder.
    notes: Option<PathBuf>,
    list: Mutex<Vec<PathBuf>>,
    store: PathBuf,
}

impl Access {
    #[cfg(any(desktop, test))]
    pub fn load(store: PathBuf) -> Self {
        let list = fs::read(&store).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        Self { notes: None, list: Mutex::new(list), store }
    }

    #[cfg(any(mobile, test))]
    pub fn only(notes: &Path) -> io::Result<Self> {
        fs::create_dir_all(notes)?;
        let notes = dunce::canonicalize(notes)?;
        Ok(Self { list: Mutex::new(vec![notes.clone()]), notes: Some(notes), store: PathBuf::new() })
    }

    fn real(&self, path: &Path) -> PathBuf {
        match (&self.notes, path.strip_prefix(NOTES)) {
            (Some(notes), Ok(rest)) if rest.as_os_str().is_empty() => notes.clone(),
            (Some(notes), Ok(rest)) => notes.join(rest),
            _ => path.to_path_buf(),
        }
    }

    /// Returns the one true spelling of the path, so the same file always looks the same to the page.
    pub fn allow(&self, path: &Path) -> io::Result<PathBuf> {
        let path = dunce::canonicalize(path)?;
        let mut list = self.list.lock().unwrap();
        if !list.iter().any(|known| path.starts_with(known)) {
            list.push(path.clone());
            if let Some(dir) = self.store.parent() {
                fs::create_dir_all(dir)?;
            }
            fs::write(&self.store, serde_json::to_vec(&*list)?)?;
        }
        Ok(path)
    }

    /// Follows links first, so a link inside a chosen folder cannot lead outside it. The file itself may be missing.
    pub fn check(&self, path: &Path) -> io::Result<PathBuf> {
        let path = &*self.real(path);
        let real = match dunce::canonicalize(path) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => match (path.parent(), path.file_name()) {
                (Some(dir), Some(name)) => self.lost(dir)?.join(name),
                _ => return Err(e),
            },
            other => other?,
        };
        if self.list.lock().unwrap().iter().any(|known| real.starts_with(known)) {
            Ok(real)
        } else {
            Err(io::Error::new(io::ErrorKind::PermissionDenied, "This place was not chosen in Papyrash."))
        }
    }

    /// Removes a link itself, never the file it points to.
    pub fn remove(&self, path: &Path) -> io::Result<()> {
        self.check(path)?;
        fs::remove_file(self.real(path))
    }

    /// A folder can be missing too, such as on a drive that is not connected. Then the part that exists decides.
    fn lost(&self, dir: &Path) -> io::Result<PathBuf> {
        if dir.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
            return dunce::canonicalize(dir);
        }
        match dunce::canonicalize(dir) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => match (dir.parent(), dir.file_name()) {
                (Some(above), Some(name)) => Ok(self.lost(above)?.join(name)),
                _ => Ok(dir.to_path_buf()),
            },
            other => other,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn phones_have_one_folder() {
        let base = std::env::temp_dir().join(format!("papyrash-phone-{}", std::process::id()));
        let access = Access::only(&base.join("Documents")).unwrap();
        fs::write(base.join("Documents/a.txt"), "x").unwrap();
        fs::write(base.join("secret.txt"), "x").unwrap();
        assert_eq!(fs::read(access.check(Path::new("/Notes/a.txt")).unwrap()).unwrap(), b"x");
        assert!(access.check(Path::new("/Notes")).unwrap().is_dir());
        assert!(access.check(Path::new("/Notes/new.txt")).is_ok());
        assert!(access.check(Path::new("/Notes/../secret.txt")).is_err());
        assert!(access.check(&base.join("secret.txt")).is_err());
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn only_chosen_places() {
        let base = std::env::temp_dir().join(format!("papyrash-access-{}", std::process::id()));
        let (mine, other) = (base.join("mine"), base.join("mine too"));
        fs::create_dir_all(mine.join("deep")).unwrap();
        fs::create_dir_all(&other).unwrap();
        fs::write(other.join("secret.txt"), "x").unwrap();
        fs::write(other.join("one.txt"), "x").unwrap();
        let access = Access::load(base.join("config/access.json"));
        assert!(access.check(&mine.join("a.txt")).is_err());
        access.allow(&mine).unwrap();
        access.allow(&other.join("one.txt")).unwrap();
        let access = Access::load(base.join("config/access.json"));
        assert!(access.check(&mine.join("new.txt")).is_ok());
        assert!(access.check(&mine.join("gone/new.txt")).is_ok());
        assert!(access.check(&other.join("one.txt")).is_ok());
        assert!(access.check(&other.join("secret.txt")).is_err());
        assert!(access.check(&mine.join("../mine too/secret.txt")).is_err());
        assert!(access.check(&mine.join("gone/../../mine too/new.txt")).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&other, mine.join("link")).unwrap();
            assert!(access.check(&mine.join("link/secret.txt")).is_err());
            assert!(access.check(&mine.join("link/new.txt")).is_err());
        }
        fs::remove_dir_all(base).unwrap();
    }
}
