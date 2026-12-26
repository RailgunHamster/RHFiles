//! A provider keeps the same C ABI for the copy shipped with the shell and
//! for signed updates. A returned factory remains mapped until process exit.
use crate::native::{self, Factory};
use std::sync::OnceLock;

pub struct Seed {
    id: &'static str,
    library: &'static str,
    bundled: OnceLock<libloading::Library>,
}

impl Seed {
    pub const fn new(id: &'static str, library: &'static str) -> Self {
        Self {
            id,
            library,
            bundled: OnceLock::new(),
        }
    }

    pub fn factory(&'static self) -> Result<Factory, String> {
        if let Some(factory) = native::mounted(self.id) {
            return Ok(factory);
        }
        self.bundled_factory()
    }

    /// Resolve this particular snapshot even if another thread applies a
    /// plugin update between the chrome and file-list passes.
    pub fn for_generation(&'static self, generation: Option<&native::Generation>) -> Result<Factory, String> {
        if let Some(factory) = generation.and_then(|g| g.get(self.id)).or_else(|| native::mounted_core(self.id)) {
            return Ok(factory);
        }
        self.bundled_factory()
    }

    fn bundled_factory(&'static self) -> Result<Factory, String> {
        let name = format!(
            "{}{}.{}",
            std::env::consts::DLL_PREFIX,
            self.library,
            std::env::consts::DLL_EXTENSION
        );
        if self.bundled.get().is_none() {
            // On Android only fixed sonames provided by the APK are visible.
            #[cfg(target_os = "android")]
            let library = unsafe { libloading::Library::new(&name) };
            #[cfg(not(target_os = "android"))]
            let library = {
                let exe = std::env::current_exe().map_err(|e| e.to_string())?;
                let dir = exe.parent().ok_or("Missing application directory")?;
                let mut roots = vec![dir.join("cordis"), dir.to_owned()];
                #[cfg(target_os = "macos")]
                if let Some(contents) = dir.parent() {
                    roots.insert(0, contents.join("Resources/cordis"));
                }
                #[cfg(debug_assertions)]
                if dir.ends_with("deps") || dir.ends_with("examples") {
                    roots.extend(dir.parent().map(std::path::Path::to_owned));
                }
                let path = roots
                    .iter()
                    .map(|r| r.join(&name))
                    .find(|p| p.is_file())
                    .ok_or_else(|| format!("Missing bundled Cordis plugin: {}", self.id))?;
                #[cfg(windows)]
                let library = unsafe {
                    libloading::os::windows::Library::load_with_flags(path, 0x100 | 0x800)
                        .map(libloading::Library::from)
                };
                #[cfg(not(windows))]
                let library = unsafe { libloading::Library::new(path) };
                library
            };
            let _ = self
                .bundled
                .set(library.map_err(|e| format!("{}: {e}", self.id))?);
        }
        unsafe {
            let factory = *self
                .bundled
                .get()
                .unwrap()
                .get::<Factory>(b"rhfiles_plugin_factory_v1\0")
                .map_err(|e| e.to_string())?;
            if !native::identifies(factory, self.id) {
                return Err(format!("Incompatible Cordis plugin: {}", self.id));
            }
            native::rhfiles_module_register_v1(Some(factory));
            Ok(native::mounted_core(self.id).unwrap_or(factory))
        }
    }
}
