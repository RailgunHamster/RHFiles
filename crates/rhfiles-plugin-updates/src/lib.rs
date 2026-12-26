#[cfg(feature = "host")]
pub mod host;
pub mod layout;
pub mod tools;
#[cfg(feature = "host")]
mod native;
use base64::{engine::general_purpose::STANDARD, Engine};
use flate2::{read::GzDecoder, write::GzEncoder, Compression};
use minisign_verify::{PublicKey, Signature};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};

pub type Result<T> = std::result::Result<T, String>;
pub const MAX_FEED: usize = 256 * 1024;
pub const MAX_PACKAGE: usize = 64 * 1024 * 1024;
pub const MAX_BOOT_ATTEMPTS: u32 = 2;
const MAX_UNPACKED: usize = 160 * 1024 * 1024;
const TOTAL_LIMIT: usize = 256 * 1024 * 1024;
pub const FORMAT: &str = "rhfiles.cordis.assets/1";
pub const SIGNER: &str = include_str!("../release.pub");
pub type Overlay = BTreeMap<String, Option<Vec<u8>>>;
type WireFiles = BTreeMap<String, Option<String>>;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Package {
    pub digest: String,
    pub bytes: usize,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Manifest {
    pub format: String,
    pub platform: String,
    pub shell: String,
    pub baseline: String,
    pub sequence: u64,
    pub plugins: BTreeMap<String, Package>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Envelope {
    pub manifest: String,
    pub signature: String,
}

pub struct Verified {
    pub manifest: Manifest,
    pub revision: String,
}
pub struct Channel {
    pub platform: String,
    pub shell: String,
    pub baseline: String,
}

fn is_digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}
pub fn baseline(inventory: &BTreeMap<String, String>) -> String {
    layout::hash(&serde_json::to_vec(inventory).expect("string map"))
}

pub fn verify(bytes: &[u8], channel: &Channel, key: &str) -> Result<Verified> {
    if bytes.len() > MAX_FEED {
        return Err("Cordis catalog exceeds size limit".into());
    }
    let envelope: Envelope = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
    let signed = STANDARD
        .decode(envelope.manifest)
        .map_err(|e| e.to_string())?;
    let sig = STANDARD
        .decode(envelope.signature)
        .map_err(|e| e.to_string())?;
    let sig = Signature::decode(std::str::from_utf8(&sig).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    PublicKey::decode(key)
        .and_then(|k| k.verify(&signed, &sig, false))
        .map_err(|e| format!("Cordis catalog signature: {e}"))?;
    let manifest: Manifest = serde_json::from_slice(&signed).map_err(|e| e.to_string())?;
    if manifest.format != FORMAT
        || manifest.platform != channel.platform
        || manifest.shell != channel.shell
        || manifest.baseline != channel.baseline
    {
        return Err("Cordis catalog requires a different shell or bundled plugin set".into());
    }
    if manifest.sequence == 0 || manifest.plugins.len() > 128 {
        return Err("Invalid catalog generation or plugin count".into());
    }
    let mut total = 0usize;
    for (id, pkg) in &manifest.plugins {
        if !valid_id(id) || !is_digest(&pkg.digest) || !(1..=MAX_PACKAGE).contains(&pkg.bytes) {
            return Err("Invalid Cordis plugin entry".into());
        }
        total = total.saturating_add(pkg.bytes);
    }
    if total > TOTAL_LIMIT {
        return Err("Plugin download exceeds size limit".into());
    }
    Ok(Verified {
        manifest,
        revision: layout::hash(&signed),
    })
}
fn valid_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && (layout::native_id(id).is_some() || layout::tool_id(id).is_some()
            || id.bytes().all(|c| c.is_ascii_lowercase() || c == b'-')
                && !id.starts_with("native-") && !id.starts_with("tool-"))
}
pub fn read_limited(reader: impl Read, max: usize) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    reader
        .take(max as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() > max {
        return Err("Plugin data exceeds size limit".into());
    }
    Ok(bytes)
}
pub fn unpack(id: &str, bytes: &[u8], package: &Package) -> Result<Overlay> {
    if bytes.len() != package.bytes
        || bytes.len() > MAX_PACKAGE
        || layout::hash(bytes) != package.digest
    {
        return Err(format!("Checksum or length mismatch for {id}"));
    }
    let raw = read_limited(GzDecoder::new(bytes), MAX_UNPACKED)?;
    let files: WireFiles = serde_json::from_slice(&raw).map_err(|e| e.to_string())?;
    if files.is_empty() || files.len() > 8192 {
        return Err("Invalid plugin file count".into());
    }
    files
        .into_iter()
        .map(|(path, encoded)| {
            if layout::owner(&path) != Some(id) {
                return Err(format!("Invalid asset ownership for {path}"));
            }
            let data = encoded
                .map(|v| STANDARD.decode(v))
                .transpose()
                .map_err(|e| e.to_string())?;
            Ok((path, data))
        })
        .collect()
}

pub fn package(
    base: &Path,
    updated: &Path,
    out: &Path,
    platform: &str,
    shell: &str,
    sequence: u64,
) -> Result<Manifest> {
    let originals = layout::inventory(base).map_err(|e| e.to_string())?;
    let current = layout::inventory(updated).map_err(|e| e.to_string())?;
    if originals.contains_key("index.html") && !current.contains_key("index.html") {
        return Err("Missing application entry point".into());
    }
    if originals.is_empty() || current.is_empty() || sequence == 0 {
        return Err("Expected two application asset trees and a positive sequence".into());
    }
    let mut groups = BTreeMap::<_, WireFiles>::new();
    for path in originals
        .keys()
        .chain(current.keys())
        .collect::<BTreeSet<_>>()
    {
        if originals.get(path) == current.get(path) {
            continue;
        }
        let bytes = if current.contains_key(path) {
            let data = fs::read(updated.join(path)).map_err(|e| e.to_string())?;
            Some(STANDARD.encode(layout::canonical_bytes(path, data)))
        } else {
            None
        };
        groups
            .entry(layout::owner(path).unwrap().to_owned())
            .or_default()
            .insert(path.clone(), bytes);
    }
    let mut plugins = BTreeMap::new();
    for (id, files) in groups {
        let raw = serde_json::to_vec(&files).map_err(|e| e.to_string())?;
        if raw.len() > MAX_UNPACKED {
            return Err(format!("Plugin {id} exceeds unpacked size limit"));
        }
        let mut encoder = GzEncoder::new(Vec::new(), Compression::best());
        encoder.write_all(&raw).map_err(|e| e.to_string())?;
        let data = encoder.finish().map_err(|e| e.to_string())?;
        let pkg = Package {
            digest: layout::hash(&data),
            bytes: data.len(),
        };
        unpack(&id, &data, &pkg)?;
        write_file(&out.join(format!("{}.rhp", pkg.digest)), &data)?;
        plugins.insert(id.to_string(), pkg);
    }
    Ok(Manifest {
        format: FORMAT.into(),
        platform: platform.into(),
        shell: shell.into(),
        baseline: baseline(&originals),
        sequence,
        plugins,
    })
}

pub fn write_file(path: &Path, bytes: &[u8]) -> Result<()> {
    let parent = path.parent().ok_or("Missing parent")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    // tempfile uses MoveFileExW directly. Rust's standard library enables
    // extended paths for fs::write, but not for this last atomic rename.
    #[cfg(windows)]
    let parent = if parent.as_os_str().is_empty() {
        Path::new(".")
    } else {
        parent
    }
    .canonicalize()
    .map_err(|e| e.to_string())?;
    #[cfg(windows)]
    let path = parent.join(path.file_name().ok_or("Missing file name")?);
    let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    tmp.write_all(bytes)
        .and_then(|_| tmp.as_file().sync_all())
        .map_err(|e| e.to_string())?;
    tmp.persist(path).map_err(|e| e.to_string())?;
    Ok(())
}

pub struct Store {
    pub root: PathBuf,
    pub channel: Channel,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct BootAttempt {
    sequence: u64,
    revision: String,
    attempts: u32,
}

#[cfg(not(target_os = "android"))]
fn lock_catalog(file: &fs::File) -> std::io::Result<()> {
    file.lock()
}

#[cfg(target_os = "android")]
fn lock_catalog(file: &fs::File) -> std::io::Result<()> {
    use std::os::fd::AsRawFd;
    loop {
        // Bionic supplies flock; ownership ends when this file descriptor closes.
        if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX) } == 0 {
            return Ok(());
        }
        let error = std::io::Error::last_os_error();
        if error.kind() != std::io::ErrorKind::Interrupted {
            return Err(error);
        }
    }
}

impl Store {
    pub fn blob(&self, pkg: &Package) -> PathBuf {
        self.root.join(format!("{}.rhp", pkg.digest))
    }
    pub fn read_pack(&self, id: &str, pkg: &Package) -> Result<Overlay> {
        let file = fs::File::open(self.blob(pkg)).map_err(|e| e.to_string())?;
        unpack(id, &read_limited(file, pkg.bytes)?, pkg)
    }
    pub fn generations(&self) -> Result<Vec<(u64, PathBuf)>> {
        let entries = match fs::read_dir(&self.root) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
            value => value.map_err(|e| e.to_string())?,
        };
        let mut files = Vec::new();
        for entry in entries {
            let path = entry.map_err(|e| e.to_string())?.path();
            if path.extension().and_then(|s| s.to_str()) != Some("feed") {
                continue;
            }
            if let Some(n) = path
                .file_stem()
                .and_then(|n| n.to_str())
                .and_then(|s| s.parse::<u64>().ok())
            {
                files.push((n, path));
            }
        }
        files.sort_unstable_by(|a, b| b.0.cmp(&a.0));
        Ok(files)
    }
    pub fn commit(&self, verified: &Verified, envelope: &[u8], key: &str) -> Result<()> {
        fs::create_dir_all(&self.root).map_err(|e| e.to_string())?;
        let lock = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(self.root.join("activate.lock"))
            .map_err(|e| e.to_string())?;
        lock_catalog(&lock).map_err(|e| e.to_string())?;
        if self
            .generations()?
            .first()
            .is_some_and(|(n, _)| *n > verified.manifest.sequence)
        {
            return Err("Older plugin generation rejected".into());
        }
        let target = self
            .root
            .join(format!("{}.feed", verified.manifest.sequence));
        let mut tmp = tempfile::NamedTempFile::new_in(&self.root).map_err(|e| e.to_string())?;
        tmp.write_all(envelope)
            .and_then(|_| tmp.as_file().sync_all())
            .map_err(|e| e.to_string())?;
        match tmp.persist_noclobber(&target) {
            Ok(_) => Ok(()),
            Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => {
                let bytes =
                    read_limited(fs::File::open(target).map_err(|e| e.to_string())?, MAX_FEED)?;
                if verify(&bytes, &self.channel, key)?.revision == verified.revision {
                    Ok(())
                } else {
                    Err("Conflicting signed catalogs for the same plugin generation".into())
                }
            }
            Err(e) => Err(e.to_string()),
        }
    }

    fn boot_attempt_path(&self) -> PathBuf {
        self.root.join("boot-attempt.json")
    }

    fn quarantine_path(&self) -> PathBuf {
        self.root.join("quarantined.json")
    }

    pub fn quarantined(&self) -> Result<BTreeSet<String>> {
        match fs::read(self.quarantine_path()) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| e.to_string()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BTreeSet::new()),
            Err(e) => Err(e.to_string()),
        }
    }

    pub fn is_quarantined(&self, revision: &str) -> Result<bool> {
        Ok(self.quarantined()?.contains(revision))
    }

    pub fn quarantine(&self, revision: &str) -> Result<()> {
        let mut set = self.quarantined().unwrap_or_default();
        set.insert(revision.to_owned());
        let bytes = serde_json::to_vec_pretty(&set).map_err(|e| e.to_string())?;
        write_file(&self.quarantine_path(), &bytes)
    }

    pub fn record_boot_attempt(&self, sequence: u64, revision: &str) -> Result<bool> {
        let path = self.boot_attempt_path();
        let next = match fs::read(&path) {
            Ok(bytes) => match serde_json::from_slice::<BootAttempt>(&bytes) {
                Ok(existing) if existing.revision == revision => {
                    existing.attempts.saturating_add(1)
                }
                _ => 1,
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => 1,
            Err(e) => return Err(e.to_string()),
        };
        if next > MAX_BOOT_ATTEMPTS {
            self.quarantine(revision)?;
            let _ = fs::remove_file(&path);
            return Ok(false);
        }
        let record = BootAttempt {
            sequence,
            revision: revision.to_owned(),
            attempts: next,
        };
        let bytes = serde_json::to_vec(&record).map_err(|e| e.to_string())?;
        write_file(&path, &bytes)?;
        Ok(true)
    }

    pub fn confirm_boot_healthy(&self, active_revision: &str) -> Result<bool> {
        let path = self.boot_attempt_path();
        let bytes = match fs::read(&path) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
            Err(e) => return Err(e.to_string()),
        };
        let attempt: BootAttempt = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
        if attempt.revision == active_revision {
            match fs::remove_file(&path) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(e.to_string()),
            }
            Ok(true)
        } else {
            Ok(false)
        }
    }

    pub fn clear_boot_attempt(&self) {
        let _ = fs::remove_file(self.boot_attempt_path());
    }
}

#[cfg(all(test, windows))]
#[test]
fn publish_plugin_in_deep_profile() {
    let tmp = tempfile::tempdir().unwrap();
    let repo = tmp.path().join("r".repeat(80)).join("s".repeat(128));
    let path = repo.join(format!("{}.rhp", "c".repeat(64)));
    assert!(path.as_os_str().len() >= 260);
    write_file(&path, b"first").unwrap();
    write_file(&path, b"second").unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"second");
    assert_eq!(fs::read_dir(&repo).unwrap().count(), 1);
}
