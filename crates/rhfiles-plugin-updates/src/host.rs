use super::*;
use rhfiles_modules::cordis::{Descriptor, Services};
use std::{
    borrow::Cow,
    sync::{Arc, OnceLock, RwLock},
    time::Duration,
};
use tauri::{
    utils::assets::{AssetKey, AssetsIter, CspHash},
    Assets, Manager, Runtime,
};

const PREFIX: &str = "/__rhfiles_cordis/";
const BUNDLED: &str = "bundled";
struct Generation {
    plugins: Services<Arc<Overlay>>,
    native: Arc<rhfiles_modules::native::Generation>,
    tools: BTreeMap<String, PathBuf>,
    managed: BTreeMap<String, (String, Arc<[u8]>)>,
    packages: BTreeMap<String, Package>,
    sequence: u64,
}
struct Session {
    active: String,
    versions: BTreeMap<String, Arc<Generation>>,
    retired: BTreeMap<String, BTreeMap<String, Package>>,
    diagnostic: Option<String>,
    rolled_back: bool,
    pending_restart: bool,
    staged_revision: Option<String>,
}
pub struct Updates {
    store: OnceLock<Store>,
    bundled: BTreeSet<String>,
    baseline: String,
    session: RwLock<Session>,
    updating: tokio::sync::Mutex<()>,
}
pub type Handle = Arc<Updates>;

static ACTIVE_TOOLS: OnceLock<RwLock<BTreeMap<String, PathBuf>>> = OnceLock::new();
type ManagedCode = BTreeMap<String, (String, Arc<[u8]>)>;
static ACTIVE_MANAGED: OnceLock<RwLock<ManagedCode>> = OnceLock::new();
// A helper must follow the active selection, not a newer staged generation.
// No credentials or DLL paths are accepted from the request body.
static PROTOCOL_REVISION: OnceLock<RwLock<Option<(u64,String)>>> = OnceLock::new();

pub fn configure_protocol_worker(command: &mut std::process::Command, data: &Path) {
    command.env_remove("RHFILES_PROTOCOL_REVISION").env_remove("RHFILES_PROTOCOL_ROOT");
    if let Some((sequence,revision))=PROTOCOL_REVISION.get_or_init(Default::default).read().unwrap().as_ref() {
        command.env("RHFILES_PROTOCOL_REVISION",format!("{sequence}:{revision}"))
               .env("RHFILES_PROTOCOL_ROOT",data);
    }
}

pub fn mount_protocol_worker(shell: &str) -> Result<()> {
    let Some(selection)=std::env::var_os("RHFILES_PROTOCOL_REVISION") else {return Ok(())};
    let (sequence,revision)=selection.to_str().and_then(|v|v.split_once(':')).ok_or("Invalid worker selection")?;
    let number=sequence.parse::<u64>().map_err(|_|"Invalid worker sequence")?;
    let data=PathBuf::from(std::env::var_os("RHFILES_PROTOCOL_ROOT").ok_or("Missing worker cache")?);
    let platform=std::env::consts::OS;
    let digest=desktop_baseline();
    let store=Store{
        root:data.join("cordis").join(platform).join(shell).join(&digest),
        channel:Channel{platform:platform.into(),shell:shell.into(),baseline:digest}
    };
    mount_protocol_revision(&store,number,revision,SIGNER)
}

fn mount_protocol_revision(store:&Store,number:u64,revision:&str,signer:&str)->Result<()>{
    let (_,path)=store.generations()?.into_iter().find(|(n,_)|*n==number).ok_or("Missing protocol generation")?;
    let file=fs::File::open(path).map_err(|e|e.to_string())?;
    let verified=verify(&read_limited(file,MAX_FEED)?,&store.channel,signer)?;
    if verified.revision!=revision || verified.manifest.sequence!=number || store.is_quarantined(&verified.revision)?{
        return Err("Protocol generation is no longer available".into());
    }
    let id=format!("native-{}-desktop-protocols",crate::native::architecture());
    let package=verified.manifest.plugins.get(&id).ok_or("Missing protocol provider")?;
    let provider=crate::native::prepare(&id,&store.read_pack(&id,package)?,&store.root)?;
    let generation=unsafe{rhfiles_modules::native::prepare_generation(&[provider])?};
    rhfiles_modules::native::activate_generation(generation);
    Ok(())
}

static LAUNCHER_BOOT: OnceLock<LauncherBoot> = OnceLock::new();

#[derive(Clone, Debug, Default)]
pub struct LauncherBoot {
    pub runtime_library: Option<PathBuf>,
    pub sequence: u64,
    pub revision: String,
    pub rolled_back: bool,
    pub diagnostic: Option<String>,
    pub guarded: bool,
}

pub fn set_launcher_boot(boot: LauncherBoot) {
    let _ = LAUNCHER_BOOT.set(boot);
}

fn desktop_inventory() -> &'static BTreeMap<String, String> {
    static INDEX: OnceLock<BTreeMap<String, String>> = OnceLock::new();
    INDEX.get_or_init(|| {
        serde_json::from_slice(include_bytes!(concat!(env!("OUT_DIR"), "/desktop.json")))
            .expect("bundled desktop plugin inventory")
    })
}

pub fn desktop_baseline() -> String {
    baseline(desktop_inventory())
}

pub fn prepare_desktop_runtime(
    data_dir: &Path,
    platform: &str,
    shell: &str,
    signer: &str,
    owns_boot: bool,
) -> Result<LauncherBoot> {
    let digest = desktop_baseline();
    let store = Store {
        root: data_dir
            .join("cordis")
            .join(platform)
            .join(shell)
            .join(&digest),
        channel: Channel {
            platform: platform.into(),
            shell: shell.into(),
            baseline: digest,
        },
    };
    let runtime_id = format!("native-{}-desktop-runtime", crate::native::architecture());
    let mut diagnostic = None;
    let mut rolled_back = false;
    for (number, path) in store.generations()? {
        let attempt = (|| -> Result<Option<LauncherBoot>> {
            let file = fs::File::open(path).map_err(|e| e.to_string())?;
            let verified = for_device(verify(
                &read_limited(file, MAX_FEED)?,
                &store.channel,
                signer,
            )?);
            if verified.manifest.sequence != number {
                return Err("Plugin generation mismatch".into());
            }
            if store.is_quarantined(&verified.revision)? {
                rolled_back = true;
                diagnostic.get_or_insert_with(|| {
                    format!("Skipped quarantined plugin generation {number}")
                });
                return Ok(None);
            }
            // Helpers and single-instance forwarders must verify the same
            // catalog without consuming a crash attempt or clearing one.
            if owns_boot && !store.record_boot_attempt(number, &verified.revision)? {
                rolled_back = true;
                diagnostic.get_or_insert_with(|| {
                    format!("Rolled back unstable plugin generation {number}")
                });
                return Ok(None);
            }
            let runtime_library = if let Some(pkg) = verified.manifest.plugins.get(&runtime_id) {
                let overlay = store.read_pack(&runtime_id, pkg)?;
                let extension = std::env::consts::DLL_EXTENSION;
                let key = format!("native/{runtime_id}.{extension}");
                let bytes = overlay
                    .get(&key)
                    .and_then(Option::as_ref)
                    .filter(|b| !b.is_empty() && overlay.len() == 1)
                    .ok_or("Missing desktop-runtime library for this platform")?;
                let hash = layout::hash(bytes);
                Some(crate::native::stage(
                    &store.root.join("libraries"),
                    &hash,
                    extension,
                    bytes,
                )?)
            } else {
                None
            };
            Ok(Some(LauncherBoot {
                runtime_library,
                sequence: number,
                revision: verified.revision,
                rolled_back,
                diagnostic: diagnostic.clone(),
                guarded: true,
            }))
        })();
        match attempt {
            Ok(Some(boot)) => return Ok(boot),
            Ok(None) => {}
            Err(error) => {
                diagnostic.get_or_insert(error);
            }
        }
    }
    if owns_boot {
        store.clear_boot_attempt();
    }
    Ok(LauncherBoot {
        runtime_library: None,
        sequence: 0,
        revision: BUNDLED.into(),
        rolled_back,
        diagnostic,
        guarded: true,
    })
}

pub fn quarantine_desktop_revision(
    data_dir: &Path,
    platform: &str,
    shell: &str,
    revision: &str,
) -> Result<()> {
    let digest = desktop_baseline();
    let store = Store {
        root: data_dir
            .join("cordis")
            .join(platform)
            .join(shell)
            .join(&digest),
        channel: Channel {
            platform: platform.into(),
            shell: shell.into(),
            baseline: digest,
        },
    };
    store.quarantine(revision)?;
    store.clear_boot_attempt();
    Ok(())
}

/// A caller compares the digest on each operation. Bytes are copied into the
/// JVM only when its current class loader needs replacing.
pub fn managed_change(id: &str, previous: &str) -> Option<(String, Arc<[u8]>)> {
    let active = ACTIVE_MANAGED.get_or_init(Default::default).read().ok()?;
    match active.get(id) {
        Some((digest, bytes)) if digest != previous => Some((digest.clone(), bytes.clone())),
        None if !previous.is_empty() => Some((String::new(), Arc::from([]))),
        _ => None,
    }
}
pub fn runtime_directory(engine: &str) -> Option<PathBuf> {
    ACTIVE_TOOLS.get()?.read().ok()?.get(engine).cloned()
}

pub fn is_restart_required_plugin(id: &str) -> bool {
    if let Some((_, service)) = layout::native_id(id) {
        return matches!(
            service,
            "desktop-runtime"
                | "desktop-core"
                | "desktop-rhvideo"
                | "desktop-integration"
                | "android-core"
        );
    }
    if let Some((_, engine, _)) = layout::tool_id(id) {
        return engine == "vlc"
            && ACTIVE_TOOLS
                .get()
                .and_then(|t| t.read().ok())
                .is_some_and(|m| m.contains_key("vlc"));
    }
    false
}

fn for_device(mut verified: Verified) -> Verified {
    verified.manifest.plugins.retain(|id, _| {
        let arch = layout::native_id(id)
            .map(|v| v.0)
            .or_else(|| layout::tool_id(id).map(|v| v.0));
        arch.is_none_or(|arch| arch == crate::native::architecture())
    });
    verified
}

fn generation(
    base: &BTreeSet<String>,
    manifest: Option<&Manifest>,
    mut overlays: BTreeMap<String, Overlay>,
) -> Result<Generation> {
    let mut core = Services::default();
    let ids: BTreeSet<_> = base.iter().chain(overlays.keys()).cloned().collect();
    for id in ids {
        let service = Arc::new(overlays.remove(&id).unwrap_or_default());
        core.register(Descriptor::new(&id), service)?;
    }
    Ok(Generation {
        plugins: core,
        native: Arc::default(),
        tools: BTreeMap::new(),
        managed: BTreeMap::new(),
        packages: manifest.map(|m| m.plugins.clone()).unwrap_or_default(),
        sequence: manifest.map_or(0, |m| m.sequence),
    })
}
pub fn new(android: bool) -> Handle {
    let bytes = if android {
        include_bytes!(concat!(env!("OUT_DIR"), "/android.json")).as_slice()
    } else {
        include_bytes!(concat!(env!("OUT_DIR"), "/desktop.json")).as_slice()
    };
    let inventory: BTreeMap<String, String> =
        serde_json::from_slice(bytes).expect("bundled plugin inventory");
    with_inventory(&inventory)
}

/// A private Android WebView can start in another process without a Tauri
/// application. Pin only its own verified resource overlay for its lifetime.
pub struct AndroidSurface {
    scope: &'static str,
    overlay: Overlay,
}
impl AndroidSurface {
    fn inventory() -> &'static BTreeMap<String, String> {
        static INDEX: OnceLock<BTreeMap<String, String>> = OnceLock::new();
        INDEX.get_or_init(|| {
            serde_json::from_slice(include_bytes!(concat!(env!("OUT_DIR"), "/android.json")))
                .unwrap()
        })
    }
    pub fn open(data: &Path, version: &str, scope: &str) -> Result<Self> {
        let (scope, id) = match scope {
            "ebook" => ("ebook", "ebook-ui"),
            "rhvideo" => ("rhvideo", "rhvideo-ui"),
            _ => return Err("Unknown Android Cordis surface".into()),
        };
        let digest = baseline(Self::inventory());
        let store = Store {
            root: data.join("cordis/android").join(version).join(&digest),
            channel: Channel {
                platform: "android".into(),
                shell: version.into(),
                baseline: digest,
            },
        };
        let mut first_error = None;
        for (n, file) in store.generations()? {
            let load = (|| -> Result<Overlay> {
                let file = fs::File::open(file).map_err(|e| e.to_string())?;
                let catalog = verify(&read_limited(file, MAX_FEED)?, &store.channel, SIGNER)?;
                if catalog.manifest.sequence != n {
                    return Err("Invalid surface generation".into());
                }
                match catalog.manifest.plugins.get(id) {
                    Some(package) => store.read_pack(id, package),
                    None => Ok(Overlay::new()),
                }
            })();
            match load {
                Ok(overlay) => return Ok(Self { scope, overlay }),
                Err(error) => {
                    first_error.get_or_insert(error);
                }
            }
        }
        if let Some(error) = first_error {
            eprintln!("RHFiles {scope}: {error}");
        }
        Ok(Self {
            scope,
            overlay: Overlay::new(),
        })
    }

    /// None selects the corresponding APK seed. Deleted and unlisted files
    /// must never fall through to AssetManager (it serves multiple origins).
    pub fn read(&self, name: &str) -> Result<Option<&[u8]>> {
        let key = format!("surfaces/{}/{name}", self.scope);
        if layout::owner(&key).is_some() {
            match self.overlay.get(&key) {
                Some(Some(bytes)) => return Ok(Some(bytes)),
                None if Self::inventory().contains_key(&key) => return Ok(None),
                _ => {}
            }
        }
        Err("Unknown Cordis surface asset".into())
    }

    /// Reads an updated signed DEX module for cross-process Android activities
    /// (such as `:ebook`) without needing MainActivity's Tauri runtime.
    pub fn read_managed(
        data: &Path,
        version: &str,
        group: &str,
    ) -> Result<Option<(String, Vec<u8>)>> {
        let id = format!("jvm-{group}");
        if layout::managed_id(&id).is_none() {
            return Err("Unknown Android Cordis managed group".into());
        }
        let digest = baseline(Self::inventory());
        let store = Store {
            root: data.join("cordis/android").join(version).join(&digest),
            channel: Channel {
                platform: "android".into(),
                shell: version.into(),
                baseline: digest,
            },
        };
        let key = format!("managed/{id}.dex");
        for (n, file) in store.generations()? {
            let load = (|| -> Result<Option<(String, Vec<u8>)>> {
                let file = fs::File::open(file).map_err(|e| e.to_string())?;
                let catalog = verify(&read_limited(file, MAX_FEED)?, &store.channel, SIGNER)?;
                if catalog.manifest.sequence != n {
                    return Err("Invalid surface generation".into());
                }
                if store.is_quarantined(&catalog.revision)? {
                    return Err("Skipped quarantined generation".into());
                }
                let Some(package) = catalog.manifest.plugins.get(&id) else {
                    return Ok(None);
                };
                let overlay = store.read_pack(&id, package)?;
                let code = overlay
                    .get(&key)
                    .and_then(Option::as_ref)
                    .ok_or("Missing managed plugin code")?;
                if overlay.len() != 1
                    || code.len() < 112
                    || &code[..4] != b"dex\n"
                    || code[7] != 0
                    || u32::from_le_bytes(code[32..36].try_into().unwrap()) as usize != code.len()
                {
                    return Err("Invalid DEX plugin".into());
                }
                Ok(Some((layout::hash(code), code.clone())))
            })();
            match load {
                Ok(found) => return Ok(found),
                Err(_) => continue,
            }
        }
        Ok(None)
    }
}
fn with_inventory(inventory: &BTreeMap<String, String>) -> Handle {
    let ids = inventory
        .keys()
        .filter_map(|p| layout::owner(p))
        .map(str::to_owned)
        .collect();
    let base = generation(&ids, None, BTreeMap::new()).unwrap();
    Arc::new(Updates {
        store: OnceLock::new(),
        bundled: ids,
        baseline: baseline(inventory),
        updating: Default::default(),
        session: RwLock::new(Session {
            active: BUNDLED.into(),
            versions: BTreeMap::from([(BUNDLED.into(), Arc::new(base))]),
            retired: BTreeMap::new(),
            diagnostic: None,
            rolled_back: false,
            pending_restart: false,
            staged_revision: None,
        }),
    })
}
impl Updates {
    fn initialize(&self, root: PathBuf, platform: &str, shell: String, signer: &str) -> Result<()> {
        let store = Store {
            root: root
                .join("cordis")
                .join(platform)
                .join(&shell)
                .join(&self.baseline),
            channel: Channel {
                platform: platform.into(),
                shell,
                baseline: self.baseline.clone(),
            },
        };
        self.store
            .set(store)
            .map_err(|_| "Plugin cache initialized twice")?;
        let store = self.store.get().unwrap();
        let launcher_boot = LAUNCHER_BOOT.get().filter(|b| b.guarded).cloned();
        let mut diagnostic = launcher_boot.as_ref().and_then(|b| b.diagnostic.clone());
        let mut rolled_back = launcher_boot.as_ref().is_some_and(|b| b.rolled_back);
        let mut loaded = false;
        for (number, path) in store.generations()? {
            if let Some(boot) = launcher_boot.as_ref() {
                if boot.sequence == 0 || number > boot.sequence {
                    continue;
                }
            }
            let restore = (|| -> Result<bool> {
                let file = fs::File::open(path).map_err(|e| e.to_string())?;
                let verified = for_device(verify(
                    &read_limited(file, MAX_FEED)?,
                    &store.channel,
                    signer,
                )?);
                if verified.manifest.sequence != number {
                    return Err("Plugin generation mismatch".into());
                }
                if store.is_quarantined(&verified.revision)? {
                    rolled_back = true;
                    diagnostic.get_or_insert_with(|| {
                        format!("Skipped quarantined plugin generation {number}")
                    });
                    return Ok(false);
                }
                if launcher_boot.is_none()
                    && !store.record_boot_attempt(number, &verified.revision)?
                {
                    rolled_back = true;
                    diagnostic.get_or_insert_with(|| {
                        format!("Rolled back unstable plugin generation {number}")
                    });
                    return Ok(false);
                }
                let gen = self.load(&verified.manifest)?;
                self.activate(verified, gen);
                Ok(true)
            })();
            match restore {
                Ok(true) => {
                    loaded = true;
                    break;
                }
                Ok(false) => {}
                Err(e) => {
                    diagnostic.get_or_insert(e);
                }
            }
        }
        if !loaded && launcher_boot.is_none() {
            store.clear_boot_attempt();
        }
        let mut s = self.session.write().unwrap();
        s.diagnostic = diagnostic;
        s.rolled_back = rolled_back;
        Ok(())
    }

    pub fn confirm_boot_healthy(&self) -> Result<bool> {
        let active = self.session.read().unwrap().active.clone();
        if active == BUNDLED {
            return Ok(false);
        }
        self.store
            .get()
            .ok_or("Plugin cache unavailable")?
            .confirm_boot_healthy(&active)
    }
    fn load(&self, manifest: &Manifest) -> Result<Generation> {
        let store = self.store.get().ok_or("Plugin cache unavailable")?;
        let mut overlays = BTreeMap::new();
        let mut native = Vec::new();
        let mut managed = BTreeMap::new();
        let mut tools = BTreeMap::<String, BTreeMap<String, Package>>::new();
        let mut total = 0usize;
        for (id, pkg) in &manifest.plugins {
            if let Some((_, engine, _)) = layout::tool_id(id) {
                tools
                    .entry(engine.to_owned())
                    .or_default()
                    .insert(id.clone(), pkg.clone());
                continue;
            }
            let overlay = store.read_pack(id, pkg)?;
            total += overlay.values().flatten().map(Vec::len).sum::<usize>();
            if total > TOTAL_LIMIT {
                return Err("Plugin memory limit exceeded".into());
            }
            if let Some(group) = layout::managed_id(id) {
                if store.channel.platform != "android" {
                    return Err("DEX plugin requires Android".into());
                }
                let key = format!("managed/{id}.dex");
                let code = overlay
                    .get(&key)
                    .and_then(Option::as_ref)
                    .ok_or("Missing managed plugin code")?;
                if overlay.len() != 1
                    || code.len() < 112
                    || &code[..4] != b"dex\n"
                    || code[7] != 0
                    || u32::from_le_bytes(code[32..36].try_into().unwrap()) as usize != code.len()
                {
                    return Err("Invalid DEX plugin".into());
                }
                managed.insert(
                    group.to_owned(),
                    (layout::hash(code), Arc::from(code.as_slice())),
                );
            } else if let Some((_, service)) = layout::native_id(id) {
                if service != "desktop-runtime" {
                    native.push(crate::native::prepare(id, &overlay, &store.root)?);
                }
            } else {
                overlays.insert(id.clone(), overlay);
            }
        }
        let mut gen = generation(&self.bundled, Some(manifest), overlays)?;
        gen.native = unsafe { rhfiles_modules::native::prepare_generation(&native)? };
        gen.managed = managed;
        for (engine, shards) in tools {
            let location = crate::tools::prepare(store, &engine, &shards)?;
            gen.tools.insert(engine, location);
        }
        Ok(gen)
    }
    fn activate(&self, verified: Verified, gen: Generation) {
        let mut s = self.session.write().unwrap();
        if gen.sequence < s.versions[&s.active].sequence {
            return;
        }
        // Only prepared, verified, process-lifetime providers enter this table.
        let has_protocol=gen.native.get("desktop-protocols").is_some();
        *PROTOCOL_REVISION.get_or_init(Default::default).write().unwrap()=
            has_protocol.then(||(gen.sequence,verified.revision.clone()));
        rhfiles_modules::native::activate_generation(gen.native.clone());
        *ACTIVE_TOOLS.get_or_init(Default::default).write().unwrap() = gen.tools.clone();
        *ACTIVE_MANAGED
            .get_or_init(Default::default)
            .write()
            .unwrap() = gen.managed.clone();
        let older: Vec<_> = s
            .versions
            .keys()
            .filter(|id| id.as_str() != BUNDLED && id.as_str() != s.active)
            .cloned()
            .collect();
        for id in older {
            if let Some(old) = s.versions.remove(&id) {
                s.retired.insert(id, old.packages.clone());
            }
        }
        s.versions.insert(verified.revision.clone(), Arc::new(gen));
        s.pending_restart=false;
        s.staged_revision=None;
        s.active = verified.revision;
        s.diagnostic = None;
    }
}

pub fn plugin<R: Runtime>(
    handle: Handle,
    root: Option<PathBuf>,
    platform: &'static str,
) -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("cordis-updates")
        .setup(move |app, _| {
            let directory = root
                .clone()
                .map(Ok)
                .unwrap_or_else(|| app.path().app_data_dir());
            let result = directory.map_err(|e| e.to_string()).and_then(|dir| {
                handle.initialize(
                    dir,
                    platform,
                    app.config()
                        .version
                        .clone()
                        .unwrap_or_else(|| app.package_info().version.to_string()),
                    SIGNER,
                )
            });
            if let Err(e) = result {
                handle.session.write().unwrap().diagnostic = Some(e);
            }
            app.manage(handle.clone());
            Ok(())
        })
        .build()
}

// Pin relative scripts, workers, styles and subsequent requests from a document
// to one generation. Open documents retain their old services until they close.
struct Layer<R: Runtime> {
    inner: Arc<OnceLock<Box<dyn Assets<R>>>>,
    handle: Handle,
}
pub fn install_assets<R: Runtime>(context: &mut tauri::Context<R>, handle: Handle) {
    let inner = Arc::new(OnceLock::new());
    let original = context.set_assets(Box::new(Layer {
        inner: inner.clone(),
        handle,
    }));
    assert!(inner.set(original).is_ok());
}
fn pinned(path: &str) -> Option<(&str, &str)> {
    path.strip_prefix(PREFIX)?.split_once('/')
}
impl<R: Runtime> Assets<R> for Layer<R> {
    fn setup(&self, app: &tauri::App<R>) {
        self.inner.get().unwrap().setup(app);
    }
    fn iter(&self) -> Box<AssetsIter<'_>> {
        self.inner.get().unwrap().iter()
    }
    fn csp_hashes(&self, path: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        let actual = AssetKey::from(pinned(path.as_ref()).map_or(path.as_ref(), |(_, p)| p));
        self.inner.get().unwrap().csp_hashes(&actual)
    }
    fn get(&self, key: &AssetKey) -> Option<Cow<'_, [u8]>> {
        let original = self.inner.get()?;
        self.handle.asset(key.as_ref(), |relative| {
            original.get(&AssetKey::from(relative))
        })
    }
}
impl Updates {
    fn asset<'a>(
        &self,
        path: &str,
        bundled: impl FnOnce(&str) -> Option<Cow<'a, [u8]>>,
    ) -> Option<Cow<'a, [u8]>> {
        let pin = pinned(path);
        let s = self.session.read().unwrap();
        let (rev, relative) = pin.unwrap_or((&s.active, path.trim_start_matches('/')));
        if relative.starts_with("managed/")
            || relative.starts_with("native/")
            || relative.starts_with("tools/")
            || relative.starts_with("surfaces/")
        {
            return None;
        }
        let revision = rev.to_string();
        let owner = layout::owner(relative);
        let replacement = if let Some(gen) = s.versions.get(rev).cloned() {
            drop(s);
            owner.and_then(|id| {
                gen.plugins
                    .with_named(id, |overlay| overlay.get(relative).cloned())
                    .flatten()
            })
        } else {
            // A still-open document may request a worker or a page from an older
            // revision. Keep its signed descriptors, not every decoded generation.
            let package = s.retired.get(rev)?.get(owner.unwrap_or("")).cloned();
            drop(s);
            match (owner, package) {
                (Some(id), Some(package)) => self
                    .store
                    .get()?
                    .read_pack(id, &package)
                    .ok()?
                    .remove(relative),
                _ => None,
            }
        };
        let content = match replacement {
            Some(Some(bytes)) => Cow::Owned(bytes),
            Some(None) => return None,
            None => bundled(relative)?,
        };
        if pin.is_none() && relative.ends_with(".html") {
            if let Some(end) = content
                .windows(6)
                .position(|s| s.eq_ignore_ascii_case(b"<head>"))
                .map(|i| i + 6)
            {
                let dir = relative.rsplit_once('/').map_or("", |(dir, _)| dir);
                let mut url = format!("{PREFIX}{revision}/");
                if !dir.is_empty() {
                    url.push_str(dir);
                    url.push('/');
                }
                let base = format!("<base href=\"{url}\">");
                let mut html = Vec::with_capacity(content.len() + base.len());
                html.extend_from_slice(&content[..end]);
                html.extend_from_slice(base.as_bytes());
                html.extend_from_slice(&content[end..]);
                return Some(Cow::Owned(html));
            }
        }
        Some(content)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub revision: String,
    pub compatible_documents: Vec<String>,
    pub sequence: u64,
    pub diagnostic: Option<String>,
    pub rolled_back: bool,
    pub pending_restart: bool,
    pub plugins: Vec<ComponentInfo>,
}
#[derive(Serialize)]
pub struct ComponentInfo {
    #[serde(flatten)]
    lifecycle: rhfiles_modules::cordis::PluginInfo,
    origin: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    package: Option<Package>,
}
#[tauri::command]
pub fn component_status(handle: tauri::State<'_, Handle>) -> Status {
    let s = handle.session.read().unwrap();
    let gen = &s.versions[&s.active];
    let mut plugins = gen.plugins.snapshot("components");
    plugins.extend(
        gen.managed
            .keys()
            .map(|group| rhfiles_modules::cordis::PluginInfo {
                scope: "managed-components".into(),
                id: group.clone(),
                state: rhfiles_modules::cordis::State::Active,
                detail: vec![],
                toggleable: false,
            }),
    );
    plugins.extend(
        gen.tools
            .keys()
            .map(|engine| rhfiles_modules::cordis::PluginInfo {
                scope: "runtime".into(),
                id: engine.clone(),
                state: rhfiles_modules::cordis::State::Active,
                detail: vec![],
                toggleable: false,
            }),
    );
    plugins.extend(gen.native.snapshot("native-components"));
    if handle.store.get().is_some_and(|st| st.channel.platform != "android") {
        plugins.push(rhfiles_modules::cordis::PluginInfo {
            scope: "native-components".into(),
            id: "desktop-runtime".into(),
            state: rhfiles_modules::cordis::State::Active,
            detail: vec![],
            toggleable: false,
        });
    }
    let plugins = plugins
        .into_iter()
        .map(|lifecycle| {
            let key = if lifecycle.scope == "native-components" {
                format!("native-{}-{}", crate::native::architecture(), lifecycle.id)
            } else if lifecycle.scope == "managed-components" {
                format!("jvm-{}", lifecycle.id)
            } else {
                lifecycle.id.clone()
            };
            let package = gen.packages.get(&key).cloned();
            ComponentInfo {
                origin: if package.is_some() || lifecycle.scope == "runtime" {
                    "update"
                } else {
                    "bundled"
                },
                lifecycle,
                package,
            }
        })
        .collect();
    // Other windows can still be pinned to the bundled or a retired document.
    // Only a change to non-native assets invalidates that document. The new
    // generation has already passed the lifecycle and restart checks.
    let compatible_documents = s.versions.iter()
        .map(|(revision,generation)|(revision,&generation.packages))
        .chain(s.retired.iter())
        .filter(|(_,packages)| {
            let current=gen.packages.iter().filter(|(id,_)|layout::native_id(id).is_none());
            current.eq(packages.iter().filter(|(id,_)|layout::native_id(id).is_none()))
        })
        .map(|(revision,_)| revision.clone())
        .collect();
    Status {
        compatible_documents,
        revision: s.active.clone(),
        sequence: gen.sequence,
        diagnostic: s.diagnostic.clone(),
        rolled_back: s.rolled_back,
        pending_restart: s.pending_restart,
        plugins,
    }
}

#[tauri::command]
pub fn component_boot_ok(handle: tauri::State<'_, Handle>) -> Result<bool> {
    handle.confirm_boot_healthy()
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Offer {
    pub sequence: u64,
    pub available: bool,
    pub revision: String,
    pub changed: Vec<String>,
    pub download_bytes: usize,
    pub applied: bool,
    pub requires_restart: bool,
    pub unpublished: bool,
}

fn feed_directory(source: &str, channel: &Channel) -> Result<String> {
    let url = reqwest::Url::parse(source).map_err(|e| e.to_string())?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.port().is_some()
    {
        return Err("Invalid plugin update source".into());
    }
    let repo = url.path().trim_matches('/');
    if repo.split('/').count() < 2
        || !repo.split('/').all(|s| {
            !s.is_empty()
                && s != "."
                && s != ".."
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        })
    {
        return Err("Invalid plugin repository".into());
    }
    let root = match url.host_str() {
        Some("github.com") if repo.split('/').count() == 2 => {
            format!("https://raw.githubusercontent.com/{repo}/cordis-updates")
        }
        Some("cnb.cool") => format!("https://cnb.cool/{repo}/-/git/raw/cordis-updates"),
        _ => return Err("Unsupported plugin update source".into()),
    };
    Ok(format!(
        "{root}/{}/{}/{}",
        channel.platform, channel.shell, channel.baseline
    ))
}
async fn fetch(
    client: &reqwest::Client,
    url: String,
    max: usize,
    optional: bool,
) -> Result<Option<Vec<u8>>> {
    let mut res = client.get(url).send().await.map_err(|e| e.to_string())?;
    if optional && res.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    res = res.error_for_status().map_err(|e| e.to_string())?;
    if res.content_length().is_some_and(|l| l > max as u64) {
        return Err("Plugin response exceeds size limit".into());
    }
    let mut result = Vec::new();
    while let Some(part) = res.chunk().await.map_err(|e| e.to_string())? {
        if part.len() > max - result.len() {
            return Err("Plugin response exceeds size limit".into());
        }
        result.extend_from_slice(&part);
    }
    Ok(Some(result))
}
#[tauri::command]
pub async fn component_update(
    handle: tauri::State<'_, Handle>,
    source: String,
    proxy: Option<String>,
    expected_revision: Option<String>,
) -> Result<Offer> {
    let _guard = handle.updating.lock().await;
    let store = handle.store.get().ok_or("Plugin cache unavailable")?;
    let root = feed_directory(&source, &store.channel)?;
    let mut builder = reqwest::Client::builder()
        .https_only(true)
        .timeout(Duration::from_secs(45))
        .connect_timeout(Duration::from_secs(8))
        .no_proxy();
    if let Some(proxy) = proxy.filter(|s| !s.trim().is_empty()) {
        builder = builder.proxy(reqwest::Proxy::all(proxy).map_err(|e| e.to_string())?);
    }
    let client = builder.build().map_err(|e| e.to_string())?;
    let Some(envelope) = fetch(&client, format!("{root}/catalog.json"), MAX_FEED, true).await?
    else {
        if expected_revision.is_some() {
            return Err("Plugin offer is no longer available".into());
        }
        return Ok(Offer {
            unpublished: true,
            ..Default::default()
        });
    };
    update_from_catalog(&handle, &envelope, expected_revision, SIGNER, |pkg| {
        let url = format!("{root}/{}.rhp", pkg.digest);
        let limit = pkg.bytes;
        let client = &client;
        async move {
            fetch(client, url, limit, false)
                .await?
                .ok_or_else(|| "Missing plugin package".into())
        }
    })
    .await
}

async fn update_from_catalog<F: std::future::Future<Output = Result<Vec<u8>>>>(
    handle: &Updates,
    envelope: &[u8],
    expected_revision: Option<String>,
    signer: &str,
    download: impl Fn(&Package) -> F,
) -> Result<Offer> {
    let store = handle.store.get().ok_or("Plugin cache unavailable")?;
    let verified = for_device(verify(envelope, &store.channel, signer)?);
    if store.is_quarantined(&verified.revision)? {
        return Err(format!("[plugin_quarantined] {}", verified.manifest.sequence));
    }
    if expected_revision
        .as_ref()
        .is_some_and(|r| r != &verified.revision)
    {
        return Err("Plugin catalog changed; check again".into());
    }
    let current = {
        let s = handle.session.read().unwrap();
        if s.active == verified.revision {
            return Ok(Offer::default());
        }
        if s.staged_revision.as_deref() == Some(verified.revision.as_str()) {
            return Ok(Offer {
                requires_restart: true,
                ..Default::default()
            });
        }
        s.versions[&s.active].clone()
    };
    if verified.manifest.sequence <= current.sequence {
        return Err("Outdated or conflicting plugin catalog".into());
    }
    let wanted = &verified.manifest.plugins;
    let changed = current
        .packages
        .keys()
        .chain(wanted.keys())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .filter(|k| current.packages.get(*k) != wanted.get(*k))
        .cloned()
        .collect::<Vec<_>>();
    if changed.is_empty() {
        return Ok(Offer::default());
    }
    let requires_restart = changed.iter().any(|id| is_restart_required_plugin(id));
    let mut offer = Offer {
        sequence: verified.manifest.sequence,
        available: true,
        revision: verified.revision.clone(),
        changed,
        requires_restart,
        ..Default::default()
    };
    for (id, pkg) in wanted {
        if expected_revision.is_none() && current.packages.get(id) == Some(pkg) {
            continue;
        }
        if store.read_pack(id, pkg).is_ok() {
            continue;
        }
        offer.download_bytes += pkg.bytes;
        if expected_revision.is_none() {
            continue;
        }
        let bytes = download(pkg).await?;
        unpack(id, &bytes, pkg)?;
        write_file(&store.blob(pkg), &bytes)?;
    }
    if expected_revision.is_some() {
        if requires_restart {
            store.commit(&verified, envelope, signer)?;
            let mut s = handle.session.write().unwrap();
            s.pending_restart = true;
            s.staged_revision = Some(verified.revision);
            offer.applied = true;
            offer.requires_restart = true;
        } else {
            let gen = handle.load(&verified.manifest)?;
            let manifest_restart = offer
                .changed
                .iter()
                .filter_map(|id| layout::native_id(id).map(|(_, svc)| svc))
                .any(|svc| gen.native.requires_restart(svc));
            store.commit(&verified, envelope, signer)?;
            if manifest_restart {
                let mut s = handle.session.write().unwrap();
                s.pending_restart = true;
                s.staged_revision = Some(verified.revision);
                offer.applied = true;
                offer.requires_restart = true;
            } else {
                handle.activate(verified, gen);
                offer.applied = true;
            }
        }
    }
    Ok(offer)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    include!("desktop_live_test.rs");

    const QA_KEY: &str = include_str!("../tests/fixtures/qa.pub");
    const FIRST: &[u8] = include_bytes!("../tests/fixtures/one1.json");
    const SECOND: &[u8] = include_bytes!("../tests/fixtures/two2.json");
    const CONFLICT: &[u8] = include_bytes!("../tests/fixtures/two1.json");
    const PLAYER: &str = "js/file-viewer-window.js";
    const PDF: &str = "js/pdf-reader.js";
    static HOST_TEST: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn fixture(root: &Path, folder: &str, player: &str) -> PathBuf {
        let dir = root.join(folder);
        fs::create_dir_all(dir.join("js")).unwrap();
        fs::write(dir.join(PLAYER), player).unwrap();
        fs::write(dir.join(PDF), "unchanged").unwrap();
        dir
    }

    #[test]
    fn android_managed_updates_require_signed_code_and_switch_by_digest() {
        let _exclusive = HOST_TEST.lock().unwrap();
        let temp = tempfile::tempdir().unwrap();
        let base = fixture(temp.path(), "seed", "bundled");
        let next = fixture(temp.path(), "new", "bundled");
        let output = temp.path().join("packages");
        fs::create_dir(next.join("managed")).unwrap();
        let mut dex = vec![0; 112];
        dex[..8].copy_from_slice(b"dex\n035\0");
        dex[32..36].copy_from_slice(&112u32.to_le_bytes());
        fs::write(next.join("managed/jvm-applications.dex"), &dex).unwrap();
        let manifest = package(&base, &next, &output, "android", "1.0.0", 1).unwrap();
        fs::write(
            output.join("manifest.json"),
            serde_json::to_vec(&manifest).unwrap(),
        )
        .unwrap();
        let signer = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/sign-fixture.cjs");
        assert!(std::process::Command::new("node")
            .arg(signer)
            .arg(&output)
            .status()
            .unwrap()
            .success());
        let key = fs::read_to_string(output.join("qa.pub")).unwrap();
        let feed = fs::read(output.join("catalog.json")).unwrap();
        let host = with_inventory(&layout::inventory(&base).unwrap());
        host.initialize(temp.path().join("client"), "android", "1.0.0".into(), &key)
            .unwrap();
        let download = |p: &Package| {
            std::future::ready(
                fs::read(output.join(format!("{}.rhp", p.digest))).map_err(|e| e.to_string()),
            )
        };
        tauri::async_runtime::block_on(async {
            assert!(update_from_catalog(&host, &feed, None, SIGNER, download)
                .await
                .is_err());
            let offer = update_from_catalog(&host, &feed, None, &key, download)
                .await
                .unwrap();
            assert_eq!(offer.changed, ["jvm-applications"]);
            assert!(
                update_from_catalog(&host, &feed, Some(offer.revision), &key, download)
                    .await
                    .unwrap()
                    .applied
            );
        });
        let (digest, installed) = managed_change("applications", "").unwrap();
        assert_eq!(installed.as_ref(), dex);
        assert!(managed_change("applications", &digest).is_none());
        ACTIVE_MANAGED.get().unwrap().write().unwrap().clear();
        assert!(managed_change("applications", &digest)
            .unwrap()
            .1
            .is_empty());
    }

    #[test]
    fn signed_updates_switch_new_documents_and_survive_interruption() {
        let _isolated = HOST_TEST.lock().unwrap();
        tauri::async_runtime::block_on(async {
            let temp = tempfile::tempdir().unwrap();
            let base = fixture(temp.path(), "base", "old");
            let inventory = layout::inventory(&base).unwrap();
            let cache = temp.path().join("client");
            let packages = temp.path().join("release");
            for (n, value) in [(1, "new"), (2, "newer")] {
                let updated = fixture(temp.path(), value, value);
                let manifest = package(&base, &updated, &packages, "windows", "1.0.0", n).unwrap();
                assert_eq!(
                    manifest.plugins.keys().collect::<Vec<_>>(),
                    vec!["media-viewer"]
                );
                let entry = &manifest.plugins["media-viewer"];
                let blob = fs::read(packages.join(format!("{}.rhp", entry.digest))).unwrap();
                assert_eq!(
                    unpack("media-viewer", &blob, entry).unwrap()[PLAYER].as_deref(),
                    Some(value.as_bytes())
                );
            }
            // A real client gets the publisher's exact signed bytes. Workspace
            // feature unification can select a different valid gzip encoder.
            for text in [
                include_str!("../tests/fixtures/one1.rhp.b64"),
                include_str!("../tests/fixtures/two2.rhp.b64"),
            ] {
                let bytes = STANDARD.decode(text.trim()).unwrap();
                fs::write(
                    packages.join(format!("{}.rhp", layout::hash(&bytes))),
                    &bytes,
                )
                .unwrap();
            }
            let start = || {
                let host = with_inventory(&inventory);
                host.initialize(cache.clone(), "windows", "1.0.0".into(), QA_KEY)
                    .unwrap();
                host
            };
            let host = start();
            let fetches = Cell::new(0);
            let download = |p: &Package| {
                fetches.set(fetches.get() + 1);
                std::future::ready(
                    fs::read(packages.join(format!("{}.rhp", p.digest))).map_err(|e| e.to_string()),
                )
            };
            let asset = |host: &Updates, key: &str| {
                host.asset(key, |name| fs::read(base.join(name)).ok().map(Cow::Owned))
                    .map(|data| data.into_owned())
            };
            let html = |host: &Updates| {
                String::from_utf8(
                    host.asset("/index.html", |_| {
                        Some(Cow::Borrowed(b"<html><head></head></html>"))
                    })
                    .unwrap()
                    .into_owned(),
                )
                .unwrap()
            };
            assert!(html(&host).contains("/__rhfiles_cordis/bundled/"));
            let offer = update_from_catalog(&host, FIRST, None, QA_KEY, download)
                .await
                .unwrap();
            assert_eq!(offer.changed, vec!["media-viewer"]);
            assert_eq!(offer.download_bytes, 58);
            assert_eq!(fetches.get(), 0);
            assert!(update_from_catalog(&host, FIRST, None, SIGNER, download)
                .await
                .is_err());
            assert!(update_from_catalog(
                &host,
                SECOND,
                Some(offer.revision.clone()),
                QA_KEY,
                download
            )
            .await
            .is_err());
            let mut edited: Envelope = serde_json::from_slice(FIRST).unwrap();
            edited.manifest = serde_json::from_slice::<Envelope>(SECOND).unwrap().manifest;
            assert!(verify(
                &serde_json::to_vec(&edited).unwrap(),
                &host.store.get().unwrap().channel,
                QA_KEY
            )
            .is_err());
            let first = Some(offer.revision.clone());
            assert!(
                update_from_catalog(&host, FIRST, first.clone(), QA_KEY, |_| std::future::ready(
                    Ok(vec![0; 58])
                ))
                .await
                .is_err()
            );
            assert_eq!(asset(&host, PLAYER).unwrap(), b"old");
            assert!(
                update_from_catalog(&host, FIRST, first.clone(), QA_KEY, download)
                    .await
                    .unwrap()
                    .applied
            );
            assert_eq!(fetches.get(), 1);
            assert_eq!(asset(&host, PLAYER).unwrap(), b"new");
            assert_eq!(
                asset(&host, &format!("{PREFIX}bundled/{PLAYER}")).unwrap(),
                b"old"
            );
            assert!(html(&host).contains(&offer.revision));
            assert_eq!(asset(&host, PDF).unwrap(), b"unchanged");
            assert_eq!(asset(&start(), PLAYER).unwrap(), b"new");
            assert!(
                !update_from_catalog(&host, FIRST, first, QA_KEY, download)
                    .await
                    .unwrap()
                    .available
            );
            assert!(update_from_catalog(&host, CONFLICT, None, QA_KEY, download)
                .await
                .is_err());
            let second = update_from_catalog(&host, SECOND, None, QA_KEY, download)
                .await
                .unwrap();
            assert!(
                update_from_catalog(&host, SECOND, Some(second.revision), QA_KEY, download)
                    .await
                    .unwrap()
                    .applied
            );
            assert_eq!(fetches.get(), 2);
            assert_eq!(
                asset(&host, &format!("{PREFIX}{}/{PLAYER}", offer.revision)).unwrap(),
                b"new"
            );
            assert_eq!(asset(&start(), PLAYER).unwrap(), b"newer");
            assert!(update_from_catalog(&host, FIRST, None, QA_KEY, download)
                .await
                .is_err());
            let store = host.store.get().unwrap();
            let signed = verify(SECOND, &store.channel, QA_KEY).unwrap();
            fs::write(
                store.blob(&signed.manifest.plugins["media-viewer"]),
                b"truncated",
            )
            .unwrap();
            let recovery = start();
            assert_eq!(asset(&recovery, PLAYER).unwrap(), b"new");
            assert!(recovery.session.read().unwrap().diagnostic.is_some());
            let repaired = update_from_catalog(&recovery, SECOND, None, QA_KEY, download)
                .await
                .unwrap();
            assert!(
                update_from_catalog(&recovery, SECOND, Some(repaired.revision), QA_KEY, download)
                    .await
                    .unwrap()
                    .applied
            );
            assert_eq!(asset(&start(), PLAYER).unwrap(), b"newer");
        });
    }

    #[cfg(any(windows, target_os = "macos"))]
    #[test]
    fn installs_signed_workspace_provider_without_restarting() {
        use rhfiles_modules::native;
        use std::process::Command;
        let _isolated = HOST_TEST.lock().unwrap();
        let crate_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
        let root = crate_dir.join("../..").canonicalize().unwrap();
        let out = root.join("target/cordis-ui-fixture");
        assert!(Command::new("cargo")
            .current_dir(&root)
            .args(["build", "--offline", "--locked", "-p", "rhfiles-ui-files", "--target-dir"])
            .arg(&out)
            .status().unwrap().success());
        let temp = tempfile::tempdir().unwrap();
        let base = fixture(temp.path(), "base", "same");
        let next = fixture(temp.path(), "next", "same");
        let id = format!("native-{}-ui-files", crate::native::architecture());
        let ext = std::env::consts::DLL_EXTENSION;
        let lib = format!("{}rhfiles_ui_files.{ext}", std::env::consts::DLL_PREFIX);
        fs::create_dir(next.join("native")).unwrap();
        fs::copy(out.join("debug").join(lib), next.join("native").join(format!("{id}.{ext}"))).unwrap();
        let packages = temp.path().join("release");
        let platform = std::env::consts::OS;
        let manifest = package(&base, &next, &packages, platform, "1.0.0", 1).unwrap();
        fs::write(packages.join("manifest.json"), serde_json::to_vec(&manifest).unwrap()).unwrap();
        assert!(Command::new("node").arg(crate_dir.join("tests/sign-fixture.cjs"))
            .arg(&packages).status().unwrap().success());
        let key = fs::read_to_string(packages.join("qa.pub")).unwrap();
        let envelope = fs::read(packages.join("catalog.json")).unwrap();
        let host = with_inventory(&layout::inventory(&base).unwrap());
        // Loaded DLLs stay mapped until the test process terminates.
        let cache = out.join("loaded").join(std::process::id().to_string());
        host.initialize(cache, platform, "1.0.0".into(), &key).unwrap();
        let before = native::generation();
        let download = |p: &Package| std::future::ready(
            fs::read(packages.join(format!("{}.rhp", p.digest))).map_err(|e| e.to_string())
        );
        tauri::async_runtime::block_on(async {
            let offer = update_from_catalog(&host, &envelope, None, &key, download).await.unwrap();
            assert_eq!(offer.changed, [id]);
            assert!(!offer.requires_restart);
            let tampered = |_p: &Package| std::future::ready(Ok(b"corrupt provider".to_vec()));
            assert!(update_from_catalog(&host, &envelope, Some(offer.revision.clone()), &key, tampered).await.is_err());
            assert!(native::generation().and_then(|g| g.get("ui-files")).is_none());
            let installed = update_from_catalog(&host, &envelope, Some(offer.revision), &key, download).await.unwrap();
            assert!(installed.applied && !installed.requires_restart);
        });
        assert!(before.and_then(|g| g.get("ui-files")).is_none());
        let factory = native::generation().unwrap().get("ui-files").unwrap();
        let request = serde_json::json!({
            "schema":1,"slot":{"kind":"files","pane":0,"rect":{"x":0,"y":0,"w":600,"h":500}},
            "model":{"panes":[{"epoch":"test","count":1,"layout":"details"}]},
            "items":[{"index":0,"name":"fixture.txt","icon":"txt"}],"drawer":0,"offset":0
        });
        let result = unsafe { native::call(factory,"workspace.layout.v1",&serde_json::to_vec(&request).unwrap()) };
        let Some(native::Reply::Json(bytes)) = result else { panic!("Missing layout response") };
        let scene: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(scene["schema"],1);
        assert!(scene["draw"].as_array().unwrap().iter().any(|p| p["Hit"][1]=="file:0:0"));
    }

    #[cfg(any(windows, target_os = "macos"))]
    #[test]
    fn installs_a_signed_directory_provider_and_calls_its_c_abi() {
        use std::process::Command;
        let _isolated = HOST_TEST.lock().unwrap();
        let crate_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
        let root = crate_dir.join("../..").canonicalize().unwrap();
        let temp = tempfile::tempdir().unwrap();
        let build = temp.path().join("build");
        assert!(Command::new("cargo")
            .current_dir(&root)
            .args([
                "build",
                "--offline",
                "--locked",
                "--release",
                "-p",
                "rhfiles-directory-plugin",
                "--target-dir"
            ])
            .arg(&build)
            .status()
            .unwrap()
            .success());
        let lib = format!(
            "{}rhfiles_directory_plugin.{}",
            std::env::consts::DLL_PREFIX,
            std::env::consts::DLL_EXTENSION
        );
        let id = format!("native-{}-directory", crate::native::architecture());
        let base = fixture(temp.path(), "base", "unchanged");
        let updated = fixture(temp.path(), "updated", "unchanged");
        fs::create_dir(updated.join("native")).unwrap();
        fs::copy(
            build.join("release").join(lib),
            updated
                .join("native")
                .join(format!("{id}.{}", std::env::consts::DLL_EXTENSION)),
        )
        .unwrap();
        let packages = temp.path().join("release");
        let platform = std::env::consts::OS;
        let manifest = package(&base, &updated, &packages, platform, "1.0.0", 1).unwrap();
        fs::write(
            packages.join("manifest.json"),
            serde_json::to_vec(&manifest).unwrap(),
        )
        .unwrap();
        assert!(Command::new("node")
            .arg(crate_dir.join("tests/sign-fixture.cjs"))
            .arg(&packages)
            .status()
            .unwrap()
            .success());
        // Windows retains mapped libraries for the v1 process-lifetime contract.
        // Use the build artifact directory for the immutable copy used by dlopen.
        let cache = root
            .join("test-artifacts/cordis-native")
            .join(platform)
            .join(std::process::id().to_string());
        verify_native_fixture(&base, &packages, cache);
    }

    #[cfg(target_os = "android")]
    #[test]
    fn installs_prebuilt_android_native_fixture() {
        let _isolated = HOST_TEST.lock().unwrap();
        let root =
            PathBuf::from(std::env::var_os("RHFILES_QA_FIXTURE").expect("signed emulator fixture"));
        let temp = tempfile::tempdir().unwrap();
        let base = fixture(temp.path(), "base", "unchanged");
        verify_native_fixture(&base, &root, temp.path().join("cache"));
    }

    fn verify_native_fixture(base: &Path, packages: &Path, cache: PathBuf) {
        let platform = std::env::consts::OS;
        let id = format!("native-{}-directory", crate::native::architecture());
        let key = fs::read_to_string(packages.join("qa.pub")).unwrap();
        let envelope = fs::read(packages.join("catalog.json")).unwrap();
        let host = with_inventory(&layout::inventory(base).unwrap());
        host.initialize(cache, platform, "1.0.0".into(), &key)
            .unwrap();
        let download = |p: &Package| {
            std::future::ready(
                fs::read(packages.join(format!("{}.rhp", p.digest))).map_err(|e| e.to_string()),
            )
        };
        tauri::async_runtime::block_on(async {
            let offer = update_from_catalog(&host, &envelope, None, &key, download)
                .await
                .unwrap();
            assert_eq!(offer.changed, [id.clone()]);
            assert!(
                update_from_catalog(&host, &envelope, Some(offer.revision), &key, download)
                    .await
                    .unwrap()
                    .applied
            );
        });
        let session = host.session.read().unwrap();
        let gen = &session.versions[&session.active];
        let factory = gen
            .native
            .get("directory")
            .expect("verified directory provider");
        assert!(unsafe { rhfiles_modules::native::identifies(factory, "directory") });
        let mut batch = rhfiles_modules::directory::Batch::default();
        batch
            .push(Default::default(), ["文件", "/文件", "", "", "", ""])
            .unwrap();
        let encoded = batch.finish(b"metadata").unwrap();
        assert!(encoded.starts_with(b"RHDB"));
        assert!(encoded.ends_with("文件/文件".as_bytes()));
        assert!(host
            .asset(&format!("/native/{id}.dll"), |_| panic!(
                "native library routed to WebView"
            ))
            .is_none());
    }

    #[test]
    fn crash_loop_automatically_quarantines_and_rolls_back_to_previous_healthy_generation() {
        let _isolated = HOST_TEST.lock().unwrap();
        tauri::async_runtime::block_on(async {
            let temp = tempfile::tempdir().unwrap();
            let base = fixture(temp.path(), "base", "old");
            let inventory = layout::inventory(&base).unwrap();
            let cache = temp.path().join("client");
            let packages = temp.path().join("release");
            for text in [
                include_str!("../tests/fixtures/one1.rhp.b64"),
                include_str!("../tests/fixtures/two2.rhp.b64"),
            ] {
                let bytes = STANDARD.decode(text.trim()).unwrap();
                fs::create_dir_all(&packages).unwrap();
                fs::write(
                    packages.join(format!("{}.rhp", layout::hash(&bytes))),
                    &bytes,
                )
                .unwrap();
            }
            let start = || {
                let host = with_inventory(&inventory);
                host.initialize(cache.clone(), "windows", "1.0.0".into(), QA_KEY)
                    .unwrap();
                host
            };
            let download = |p: &Package| {
                std::future::ready(
                    fs::read(packages.join(format!("{}.rhp", p.digest))).map_err(|e| e.to_string()),
                )
            };
            let asset = |host: &Updates, key: &str| {
                host.asset(key, |name| fs::read(base.join(name)).ok().map(Cow::Owned))
                    .map(|data| data.into_owned())
            };

            let host = start();
            let first = update_from_catalog(&host, FIRST, None, QA_KEY, download)
                .await
                .unwrap();
            assert!(
                update_from_catalog(&host, FIRST, Some(first.revision), QA_KEY, download)
                    .await
                    .unwrap()
                    .applied
            );
            let booted1 = start();
            assert!(booted1.confirm_boot_healthy().unwrap());
            assert_eq!(asset(&booted1, PLAYER).unwrap(), b"new");

            let second = update_from_catalog(&booted1, SECOND, None, QA_KEY, download)
                .await
                .unwrap();
            assert!(
                update_from_catalog(&booted1, SECOND, Some(second.revision.clone()), QA_KEY, download)
                    .await
                    .unwrap()
                    .applied
            );

            // Simulate 2 crashes on generation 2 (without calling confirm_boot_healthy).
            assert_eq!(asset(&start(), PLAYER).unwrap(), b"newer");
            assert_eq!(asset(&start(), PLAYER).unwrap(), b"newer");

            // 3rd launch quarantines generation 2 and rolls back to generation 1.
            let recovered = start();
            assert_eq!(asset(&recovered, PLAYER).unwrap(), b"new");
            {
                let s = recovered.session.read().unwrap();
                assert!(s.rolled_back);
                assert!(s.diagnostic.is_some());
            }
            assert!(recovered
                .store
                .get()
                .unwrap()
                .is_quarantined(&second.revision)
                .unwrap());
            assert!(
                update_from_catalog(&recovered, SECOND, None, QA_KEY, download)
                    .await
                    .is_err()
            );
        });
    }

    #[test]
    fn healthy_boot_confirmation_clears_attempt_counter() {
        let _isolated = HOST_TEST.lock().unwrap();
        tauri::async_runtime::block_on(async {
            let temp = tempfile::tempdir().unwrap();
            let base = fixture(temp.path(), "base", "old");
            let inventory = layout::inventory(&base).unwrap();
            let cache = temp.path().join("client");
            let packages = temp.path().join("release");
            fs::create_dir_all(&packages).unwrap();
            let bytes = STANDARD
                .decode(include_str!("../tests/fixtures/one1.rhp.b64").trim())
                .unwrap();
            fs::write(
                packages.join(format!("{}.rhp", layout::hash(&bytes))),
                &bytes,
            )
            .unwrap();
            let start = || {
                let host = with_inventory(&inventory);
                host.initialize(cache.clone(), "windows", "1.0.0".into(), QA_KEY)
                    .unwrap();
                host
            };
            let download = |p: &Package| {
                std::future::ready(
                    fs::read(packages.join(format!("{}.rhp", p.digest))).map_err(|e| e.to_string()),
                )
            };
            let host = start();
            let first = update_from_catalog(&host, FIRST, None, QA_KEY, download)
                .await
                .unwrap();
            assert!(
                update_from_catalog(&host, FIRST, Some(first.revision), QA_KEY, download)
                    .await
                    .unwrap()
                    .applied
            );
            for _ in 0..4 {
                let booted = start();
                assert!(booted.confirm_boot_healthy().unwrap());
                assert!(!booted.session.read().unwrap().rolled_back);
            }
        });
    }

    #[test]
    fn restart_required_plugin_stages_update_until_next_launch() {
        let _isolated = HOST_TEST.lock().unwrap();
        assert!(is_restart_required_plugin("native-x64-desktop-core"));
        assert!(is_restart_required_plugin("native-arm64-desktop-rhvideo"));
        assert!(is_restart_required_plugin("native-arm64-android-core"));
        assert!(!is_restart_required_plugin("native-x64-desktop-vcs"));

        tauri::async_runtime::block_on(async {
            let temp = tempfile::tempdir().unwrap();
            let base = fixture(temp.path(), "base", "old");
            let updated = fixture(temp.path(), "updated", "old");
            let id = format!("native-{}-desktop-core", crate::native::architecture());
            fs::create_dir(updated.join("native")).unwrap();
            fs::write(
                updated
                    .join("native")
                    .join(format!("{id}.{}", std::env::consts::DLL_EXTENSION)),
                b"not-loaded-until-restart",
            )
            .unwrap();
            let packages = temp.path().join("release");
            let platform = std::env::consts::OS;
            let manifest = package(&base, &updated, &packages, platform, "1.0.0", 1).unwrap();
            fs::write(
                packages.join("manifest.json"),
                serde_json::to_vec(&manifest).unwrap(),
            )
            .unwrap();
            let crate_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
            assert!(std::process::Command::new("node")
                .arg(crate_dir.join("tests/sign-fixture.cjs"))
                .arg(&packages)
                .status()
                .unwrap()
                .success());
            let key = fs::read_to_string(packages.join("qa.pub")).unwrap();
            let envelope = fs::read(packages.join("catalog.json")).unwrap();
            let host = with_inventory(&layout::inventory(&base).unwrap());
            host.initialize(temp.path().join("cache"), platform, "1.0.0".into(), &key)
                .unwrap();
            let download = |p: &Package| {
                std::future::ready(
                    fs::read(packages.join(format!("{}.rhp", p.digest))).map_err(|e| e.to_string()),
                )
            };
            let offer = update_from_catalog(&host, &envelope, None, &key, download)
                .await
                .unwrap();
            assert!(offer.requires_restart);
            let applied =
                update_from_catalog(&host, &envelope, Some(offer.revision), &key, download)
                    .await
                    .unwrap();
            assert!(applied.applied);
            assert!(applied.requires_restart);
            assert!(host.session.read().unwrap().pending_restart);
        });
    }

    #[test]
    fn launcher_boot_stages_desktop_runtime_and_quarantines_bad_revision() {
        let _isolated = HOST_TEST.lock().unwrap();
        let temp = tempfile::tempdir().unwrap();
        let repo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let base = repo.join("src");
        let updated = temp.path().join("updated");
        let arch = crate::native::architecture();
        let ext = std::env::consts::DLL_EXTENSION;
        let id = format!("native-{arch}-desktop-runtime");
        fs::create_dir_all(updated.join("native")).unwrap();
        fs::write(updated.join("index.html"), fs::read(base.join("index.html")).unwrap()).unwrap();
        fs::write(updated.join("native").join(format!("{id}.{ext}")), b"synthetic-runtime").unwrap();
        // Copy remaining desktop inventory files so only desktop-runtime differs, or simply use base + updated copy.
        let copy_dir = |src: &Path, dst: &Path| {
            fn walk(src: &Path, dst: &Path) {
                for entry in fs::read_dir(src).unwrap() {
                    let entry = entry.unwrap();
                    let to = dst.join(entry.file_name());
                    if entry.file_type().unwrap().is_dir() {
                        fs::create_dir_all(&to).unwrap();
                        walk(&entry.path(), &to);
                    } else if !to.exists() {
                        fs::copy(entry.path(), to).unwrap();
                    }
                }
            }
            walk(src, dst);
        };
        copy_dir(&base, &updated);

        let packages = temp.path().join("release");
        let platform = std::env::consts::OS;
        let manifest = package(&base, &updated, &packages, platform, "9.9.9", 1).unwrap();
        fs::write(
            packages.join("manifest.json"),
            serde_json::to_vec(&manifest).unwrap(),
        )
        .unwrap();
        let crate_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
        assert!(std::process::Command::new("node")
            .arg(crate_dir.join("tests/sign-fixture.cjs"))
            .arg(&packages)
            .status()
            .unwrap()
            .success());
        let key = fs::read_to_string(packages.join("qa.pub")).unwrap();
        let envelope = fs::read(packages.join("catalog.json")).unwrap();
        let data_dir = temp.path().join("app-data");
        let baseline_digest = desktop_baseline();
        let store = Store {
            root: data_dir
                .join("cordis")
                .join(platform)
                .join("9.9.9")
                .join(&baseline_digest),
            channel: Channel {
                platform: platform.into(),
                shell: "9.9.9".into(),
                baseline: baseline_digest,
            },
        };
        let verified = verify(&envelope, &store.channel, &key).unwrap();
        for pkg in verified.manifest.plugins.values() {
            let bytes = fs::read(packages.join(format!("{}.rhp", pkg.digest))).unwrap();
            write_file(&store.blob(pkg), &bytes).unwrap();
        }
        store.commit(&verified, &envelope, &key).unwrap();

        let select = |owner| prepare_desktop_runtime(&data_dir, platform, "9.9.9", &key, owner).unwrap();
        let attempt = store.root.join("boot-attempt.json");
        for _ in 0..5 {
            let helper = select(false);
            assert!(helper.guarded);
            assert_eq!(helper.sequence, 1);
            assert!(!attempt.exists());
        }
        let boot = select(true);
        assert!(boot.guarded);
        assert_eq!(boot.sequence, 1);
        assert_eq!(boot.revision, verified.revision);
        assert_eq!(
            fs::read(boot.runtime_library.as_ref().unwrap()).unwrap(),
            b"synthetic-runtime"
        );

        let pending = fs::read(&attempt).unwrap();
        for _ in 0..5 {
            assert_eq!(select(false).sequence, 1);
            assert_eq!(fs::read(&attempt).unwrap(), pending);
        }
        assert!(store.confirm_boot_healthy(&verified.revision).unwrap());
        assert_eq!(select(false).sequence, 1);
        assert!(!attempt.exists());
        assert!(!store.is_quarantined(&verified.revision).unwrap());
        quarantine_desktop_revision(&data_dir, platform, "9.9.9", &verified.revision).unwrap();
        assert_eq!(select(false).sequence, 0);
        let fallback = select(true);
        assert!(fallback.rolled_back);
        assert!(fallback.runtime_library.is_none());
        assert_eq!(fallback.sequence, 0);
    }
}
