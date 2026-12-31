//! Capability-relative I/O. Neither protocol is allowed to construct ambient
//! host paths or follow a symlink/junction out of a shared root.
use crate::model::*;
#[cfg(windows)]
use cap_fs_ext::OsMetadataExt;
use cap_std::fs::{Dir, OpenOptions};
use cap_fs_ext::{DirExt, FollowSymlinks, MetadataExt as IdentityMetadataExt, OpenOptionsFollowExt};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::UNIX_EPOCH,
};

pub const PRIVATE_PREFIX: &str = ".rhfiles-service-";
mod read_links;

pub fn valid_name(name: &str) -> Result<()> {
    let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
    if name.is_empty()
        || name.len() > 240
        || name == "."
        || name == ".."
        || name.ends_with(['.', ' '])
        || name
            .chars()
            .any(|c| c.is_control() || "/\\:*?\"<>|".contains(c))
        || name.to_ascii_lowercase().starts_with(PRIVATE_PREFIX)
        || name.eq_ignore_ascii_case("lan-service-v1")
        || matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ((stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.len() == 4
            && matches!(stem.as_bytes()[3], b'1'..=b'9'))
    {
        return Err(Error::new(
            "invalid_path",
            "名称包含保留字符或不是有效文件名",
        ));
    }
    Ok(())
}
pub fn components(path: &str) -> Result<Vec<&str>> {
    if path.len() > 8192
        || !path.starts_with('/')
        || path.contains("//")
        || path.contains('\\')
        || path.contains('\0')
    {
        return Err(Error::new("invalid_path", "必须使用共享内的绝对虚拟路径"));
    }
    let mut parts = Vec::new();
    for part in path.trim_matches('/').split('/') {
        if part.is_empty() {
            continue;
        }
        valid_name(part)?;
        parts.push(part);
    }
    Ok(parts)
}

#[derive(Debug)]
pub struct Root {
    pub dir: Dir,
    pub host_path: PathBuf,
    #[cfg(windows)]
    pub(crate) short_host_path: Option<PathBuf>,
    pub(crate) excluded: Vec<PathBuf>,
    pub(crate) excluded_ids: Vec<(u64, u64)>,
}
#[derive(Debug)]
pub struct Storage {
    pub roots: HashMap<String, Arc<Root>>,
    pub mutation: Mutex<()>,
    pub recovery_warnings: Mutex<Vec<String>>,
    recycled: Mutex<std::collections::VecDeque<(String, RecycleRecord)>>,
}
#[derive(Debug)]
struct RecycleRecord {
    owner: String,
    node: Node,
    item: crate::recycle::Recycled,
}
#[derive(Clone, Debug)]
pub struct Node {
    pub root: Arc<Root>,
    pub relative: PathBuf,
    pub virtual_path: String,
    parent: Option<(Arc<Dir>, std::ffi::OsString)>,
}

fn local_root(path: &Path) -> Result<PathBuf> {
    // Rust canonicalize() returns the extended local-drive form on Windows.
    // Accept only VerbatimDisk (\\?\C:\…), never VerbatimUNC, DeviceNS or
    // arbitrary volume/device namespaces. Re-run all normal local-root checks.
    #[cfg(windows)]
    if matches!(path.components().next(),Some(std::path::Component::Prefix(prefix)) if matches!(prefix.kind(),std::path::Prefix::VerbatimDisk(_)))
    {
        let text = path
            .to_str()
            .ok_or_else(|| Error::new("invalid_root", "共享路径不是有效 Unicode"))?;
        return local_root(Path::new(&text[4..]));
    }
    let value = path.to_string_lossy();
    if !path.is_absolute() || value.starts_with("\\\\") || value.starts_with("//") {
        return Err(Error::new(
            "invalid_root",
            "首版仅共享本机磁盘目录，不接受 SMB、映射网络盘或设备路径",
        ));
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        let mut root = path
            .components()
            .take(2)
            .collect::<PathBuf>()
            .as_os_str()
            .encode_wide()
            .collect::<Vec<_>>();
        root.push(0);
        let kind = unsafe { windows_sys::Win32::Storage::FileSystem::GetDriveTypeW(root.as_ptr()) };
        if kind != 2 && kind != 3 {
            return Err(Error::new("invalid_root", "仅允许本机固定或可移动磁盘目录"));
        }
    }
    // Reject reparse points before canonicalization, so a local-looking UNC
    // junction cannot hang the service while opening a root.
    let mut current = PathBuf::new();
    for part in path.components() {
        if let std::path::Component::Normal(name) = part {
            let name = name.to_string_lossy();
            if name.eq_ignore_ascii_case("lan-service-v1")
                || name.to_ascii_lowercase().starts_with(PRIVATE_PREFIX)
            {
                return Err(Error::new("invalid_root", "不能直接共享服务内部目录"));
            }
        }
        current.push(part);
        let metadata = std::fs::symlink_metadata(&current)?;
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if metadata.file_attributes() & 0x400 != 0 {
                return Err(Error::new("invalid_root", "共享目录及其上级不能是重解析点"));
            }
        }
        if metadata.file_type().is_symlink() {
            return Err(Error::new("invalid_root", "共享目录及其上级不能是符号链接"));
        }
    }
    Ok(path.canonicalize()?)
}

impl Storage {
    pub fn protected(shares: &[ShareConfig], data: &Path, protected: &[PathBuf]) -> Result<Self> {
        if shares.is_empty() || shares.len() > 32 {
            return Err(Error::new("invalid_config", "请选择 1–32 个本机共享文件夹"));
        }
        let mut roots = HashMap::new();
        let data = data.canonicalize()?;
        let mut exclusions = vec![data];
        for path in protected {
            exclusions.push(path.canonicalize()?);
        }
        let mut seen = std::collections::HashSet::new();
        let mut locations = Vec::<PathBuf>::new();
        for share in shares {
            valid_name(&share.name)?;
            if !seen.insert(share.name.to_lowercase()) {
                return Err(Error::new("invalid_config", "共享名称不能重复"));
            }
            let path = local_root(&share.path)?;
            if locations
                .iter()
                .any(|other| within(&path, other) || within(other, &path))
            {
                return Err(Error::new(
                    "invalid_root",
                    "共享目录不能互相重叠，避免同一文件出现多个权限或锁别名",
                ));
            }
            locations.push(path.clone());
            let mut excluded = Vec::new();
            for private in &exclusions {
                if within(&path, private) {
                    return Err(Error::new(
                        "invalid_root",
                        "不能直接共享服务的私钥、授权或配置目录",
                    ));
                }
                if within(private, &path) {
                    excluded.push(
                        private
                            .components()
                            .skip(path.components().count())
                            .collect(),
                    );
                }
            }
            let dir = Dir::open_ambient_dir(&path, cap_std::ambient_authority())?;
            let excluded_ids = excluded.iter().map(|path| dir.metadata(path).map(|meta| object_id(&meta))).collect::<std::io::Result<Vec<_>>>()?;
            roots.insert(share.name.clone(), Arc::new(Root {
                dir,
                #[cfg(windows)]
                short_host_path: read_links::short_path(&path),
                host_path: path,
                excluded,
                excluded_ids,
            }));
        }
        let storage=Self {
            roots,
            mutation: Mutex::new(()),
            recovery_warnings: Mutex::new(Vec::new()),
            recycled: Mutex::new(std::collections::VecDeque::new()),
        };
        storage.recover_checked()?;
        Ok(storage)
    }
    pub fn node(&self, path: &str) -> Result<Node> {
        let parts = components(path)?;
        let first = parts
            .first()
            .ok_or_else(|| Error::new("forbidden", "不能修改共享列表根目录"))?;
        let root = self
            .roots
            .get(*first)
            .ok_or_else(|| Error::new("not_found", "共享不存在"))?
            .clone();
        let relative = parts.iter().skip(1).collect::<PathBuf>();
        if root
            .excluded
            .iter()
            .any(|private| within(&relative, private))
        {
            return Err(Error::new(
                "forbidden",
                "不允许访问服务的私钥、授权或配置目录",
            ));
        }
        let mut partial = PathBuf::new();
        for part in parts.iter().skip(1) {
            partial.push(part);
            match root.dir.symlink_metadata(&partial) {
                Ok(meta) => {
                    #[cfg(windows)]
                    if meta.file_attributes() & 0x400 != 0 {
                        return Err(Error::new("forbidden", "不允许访问重解析点"));
                    }
                    if meta.file_type().is_symlink() {
                        return Err(Error::new("forbidden", "不允许访问符号链接"));
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => break,
                Err(e) => return Err(e.into()),
            }
        }
        Ok(Node {
            root,
            relative,
            virtual_path: format!("/{}", parts.join("/")),
            parent: None,
        })
    }
    pub fn stat(&self, path: &str) -> Result<Entry> {
        if components(path)?.is_empty() {
            return Ok(Entry {
                name: String::new(),
                path: "/".into(),
                is_dir: true,
                size: 0,
                modified_ms: 0,
                created_ms:0,readonly:false,is_hidden:false,is_system:false,
                revision: "root".into(),
                link_revision: None,
                link_target_available: None,
                total_bytes: None,
                free_bytes: None,
                is_volume_root: None,
                volume_name: None,
            });
        }
        self.node(path)?.stat()
    }
    pub fn list(&self, path: &str) -> Result<Vec<Entry>> {
        if components(path)?.is_empty() {
            let mut items = self
                .roots
                .keys()
                .map(|name| self.stat(&format!("/{name}")))
                .collect::<Result<Vec<_>>>()?;
            items.sort_by(|a, b| a.name.cmp(&b.name));
            return Ok(items);
        }
        let node = self.node(path)?;
        let dir = node.root.dir.open_dir(node.relative_or_dot())?;
        scan_entries(&dir, &node.virtual_path, |_, child| self.stat(child))
    }
}

fn scan_entries(dir: &Dir, path: &str, mut stat: impl FnMut(&str, &str) -> Result<Entry>) -> Result<Vec<Entry>> {
        let mut entries = Vec::new();
        let mut bytes = 0usize;
        for item in dir.entries()? {
            let item = item?;
            let Some(name) = item.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            if valid_name(&name).is_err() {
                continue;
            }
            let child = format!("{path}/{name}");
            if let Ok(entry) = stat(&name, &child) {
                bytes += entry.path.len() + entry.name.len() + entry.revision.len() + 128;
                if bytes > 32 * 1024 * 1024 {
                    return Err(Error::new(
                        "too_large",
                        "目录元数据超过 32 MiB，请缩小共享范围",
                    ));
                }
                entries.push(entry);
            }
            if entries.len() > 100000 {
                return Err(Error::new("too_large", "目录超过十万项，请缩小共享范围"));
            }
        }
        entries.sort_by(|a, b| {
            b.is_dir
                .cmp(&a.is_dir)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
                .then_with(|| a.name.cmp(&b.name))
        });
        Ok(entries)
}

impl Storage {
    pub fn mkdir(&self, path: &str) -> Result<()> {
        self.mkdir_node(self.node(path)?)
    }
    pub(crate) fn mkdir_node(&self, node: Node) -> Result<()> {
        node.require_child()?;
        let _guard = self.mutation.lock().unwrap();
        let (dir, leaf) = node.location();
        dir.create_dir(leaf)?;
        Ok(())
    }
    pub fn remove(&self, path: &str, directory: bool) -> Result<()> {
        let node = self.node(path)?;
        node.require_child()?;
        let _guard = self.mutation.lock().unwrap();
        let (dir, leaf) = node.location();
        remove_entry(dir, leaf, directory)?;
        Ok(())
    }
    pub(crate) fn remove_node(&self, node: Node) -> Result<()> {
        node.require_child()?;
        let _guard = self.mutation.lock().unwrap();
        let (dir, leaf) = node.location();
        unlink_entry(dir, leaf, &node.metadata()?)?;
        Ok(())
    }
    pub(crate) fn recycle_node(&self, node: Node, revision: &str, owner: &str, check: impl Fn() -> Result<()> + Send + Sync + 'static) -> Result<String> {
        let _guard = self.mutation.lock().unwrap();
        node.require_child()?;
        check()?;
        if node.stat()?.revision != revision {
            return Err(Error::new("conflict", "源文件已变化，未移入回收站"));
        }
        let token = random()?;
        let item = crate::recycle::put(node.clone(), revision.to_owned(), check)?;
        let mut records = self.recycled.lock().unwrap();
        records.push_back((token.clone(), RecycleRecord { owner:owner.into(), node, item }));
        // Keep at least one complete maximum-size client deletion batch.
        if records.len() > 10000 { records.pop_front(); }
        Ok(token)
    }
    pub fn restore_recycled(&self, token: &str, owner: &str, check: impl Fn() -> Result<()> + Send + Sync + 'static) -> Result<Entry> {
        let _guard = self.mutation.lock().unwrap();
        let mut records = self.recycled.lock().unwrap();
        let index = records.iter().position(|(id, record)| id == token && record.owner == owner)
            .ok_or_else(|| Error::new("history_unavailable", "回收站撤销记录已过期或不属于此设备，未按路径猜测还原"))?;
        let record = &records[index].1;
        let node = self.mutation_node(&record.node.canonical_path(), false, false)?;
        if node.binding()? != record.node.binding()? {
            return Err(Error::new("conflict", "还原目录已变化，文件仍保留在回收站"));
        }
        node.require_child()?;
        let check=Arc::new(check);
        check()?;
        if node.metadata().is_ok() { return Err(Error::new("conflict", "原位置已有新项目，未覆盖")); }
        let stage = node.root.staging()?;
        let captured = format!("capture-{token}");
        let journal = format!("mutation-{token}.json");
        // Let the Shell remove its Recycle Bin metadata into journalled staging.
        // The final capability-relative rename cannot overwrite a racing creator.
        // Existing crash recovery restores staged originals into vacant names.
        if stage.symlink_metadata(&captured).is_err() {
            let state=serde_json::json!({"source":node.relative.to_string_lossy(),"captured":captured,"backup":format!("backup-{token}"),"sourceRevision":record.item.revision});
            use std::io::Write;
            let mut file=stage.open_with(&journal,OpenOptions::new().write(true).create(true).truncate(true))?;
            file.write_all(&serde_json::to_vec(&state).map_err(|_|Error::new("internal","无法记录还原状态"))?)?;
            file.sync_all()?;
            let authorize=check.clone();
            crate::recycle::restore_to(&record.item,&node,&node.root.host_path.join(format!("{PRIVATE_PREFIX}staging")).join(&captured),move||authorize())?;
        }
        if metadata_revision(&stage.symlink_metadata(&captured)?) != record.item.revision { return Err(Error::new("conflict", "待还原项目已变化，未覆盖")); }
        check()?;
        let (parent, leaf) = node.location();
        rename_noreplace(&stage,Path::new(&captured),parent,leaf)?;
        let entry=node.stat()?;
        let _=stage.remove_file(&journal);
        records.remove(index);
        Ok(entry)
    }
    pub(crate) fn recycled_path(&self, token: &str, owner: &str) -> Result<String> {
        self.recycled.lock().unwrap().iter().find(|(id,record)|id==token&&record.owner==owner)
          .map(|(_,record)|record.node.canonical_path()).ok_or_else(||Error::new("history_unavailable","回收站撤销记录不可用"))
    }
    pub fn rename(&self, from: &str, to: &str) -> Result<()> {
        self.rename_nodes(self.node(from)?, self.node(to)?)
    }
    pub(crate) fn rename_nodes(&self, from: Node, to: Node) -> Result<()> {
        from.require_child()?;
        to.require_child()?;
        let _guard = self.mutation.lock().unwrap();
        let (from_dir, from_leaf) = from.location();
        let (to_dir, to_leaf) = to.location();
        rename_noreplace(from_dir, from_leaf, to_dir, to_leaf)?;
        Ok(())
    }
    /// Capture by no-replace rename before checking identity. A path which was
    /// replaced since selection is restored, never removed as the old object.
    pub(crate) fn checked_mutation(&self, source: Node, destination: Option<Node>, revision: &str, target_revision: Option<&str>, authorize: impl FnOnce() -> Result<()>) -> Result<()> {
        self.checked_nodes(source,destination,revision,target_revision,true,authorize)
    }
    fn checked_nodes(&self,source:Node,destination:Option<Node>,revision:&str,target_revision:Option<&str>,lock_source:bool,authorize:impl FnOnce()->Result<()>)->Result<()>{
        source.require_child()?;
        if let Some(target) = &destination {
            target.require_child()?;
            if !Arc::ptr_eq(&source.root, &target.root) || source.relative == target.relative
                || within(&target.relative, &source.relative) && !within(&source.relative, &target.relative)
                || within(&source.relative, &target.relative) && !within(&target.relative, &source.relative) {
                return Err(Error::new("invalid_path", "条件移动必须在同一共享内，且不能互相包含"));
            }
        }
        let _guard = self.mutation.lock().unwrap();
        authorize()?;
        if source.stat()?.revision != revision { return Err(Error::new("conflict", "源文件已变化，未修改")); }
        let lock_file=|node:&Node|->Result<Option<cap_std::fs::File>>{let meta=node.metadata()?;if meta.is_dir()||meta.file_type().is_symlink(){return Ok(None);}let mut options=OpenOptions::new();options.read(true).follow(FollowSymlinks::No);
            #[cfg(windows)]{use cap_std::fs::OpenOptionsExt;options.share_mode(1|4);}
            let (dir,leaf)=node.location();Ok(Some(dir.open_with(leaf,&options)?))};
        let _source_lock=if lock_source{lock_file(&source)?}else{None};
        let stage = source.root.staging()?;
        let id = random()?;
        let captured = format!("capture-{id}");
        let backup = format!("backup-{id}");
        let record = format!("mutation-{id}.json");
        let target = destination.as_ref().map(|n| n.relative.to_string_lossy().into_owned());
        let state = serde_json::json!({"source":source.relative.to_string_lossy(),"target":target,
            "captured":captured,"backup":backup,"sourceRevision":revision,"targetRevision":target_revision});
        let mut log = stage.open_with(&record, OpenOptions::new().write(true).create_new(true))?;
        use std::io::Write;
        log.write_all(&serde_json::to_vec(&state).map_err(|_| Error::new("internal", "无法记录移动状态"))?)?;
        log.sync_all()?;
        drop(log);
        let result = (|| -> Result<()> {
            let mut _target_lock=None;
            let (parent, leaf) = source.location();
            rename_noreplace(parent, leaf, &stage, Path::new(&captured))?;
            let captured_meta = stage.symlink_metadata(&captured)?;
            if metadata_revision(&captured_meta) != revision {
                return Err(Error::new("conflict", "源文件身份已变化，未删除或覆盖"));
            }
            if let Some(target) = &destination {
                let (parent, leaf) = target.location();
                match target.stat() {
                    Ok(entry) => {
                        if entry.readonly{return Err(Error::new("forbidden","目标文件是只读的，未覆盖"));}
                        if entry.is_dir || target_revision != Some(entry.revision.as_str()) {
                            return Err(Error::new("conflict", "目标已变化或是文件夹，未覆盖"));
                        }
                        _target_lock=lock_file(target)?;
                        rename_noreplace(parent, leaf, &stage, Path::new(&backup))?;
                        if metadata_revision(&stage.symlink_metadata(&backup)?) != entry.revision {
                            return Err(Error::new("conflict", "目标文件身份已变化，未覆盖"));
                        }
                    }
                    Err(e) if e.code == "not_found" && target_revision.is_none() => {}
                    Err(e) if e.code == "not_found" => return Err(Error::new("conflict", "原目标已移走，未覆盖")),
                    Err(e) => return Err(e),
                }
                rename_noreplace(&stage, Path::new(&captured), parent, leaf)?;
                if let Ok(meta) = stage.symlink_metadata(&backup) { unlink_entry(&stage, Path::new(&backup), &meta)?; }
            } else {
                // Never recursively delete a directory: a newly created child
                // must survive an already accepted move/removal.
                unlink_entry(&stage, Path::new(&captured), &captured_meta)?;
            }
            Ok(())
        })();
        if let Err(error) = result {
            let rollback = (|| -> Result<()> {
                if stage.symlink_metadata(&captured).is_ok() {
                    let (parent, leaf) = source.location();
                    rename_noreplace(&stage, Path::new(&captured), parent, leaf)?;
                }
                if let Some(target) = &destination {
                    if stage.symlink_metadata(&backup).is_ok() {
                        let (parent, leaf) = target.location();
                        rename_noreplace(&stage, Path::new(&backup), parent, leaf)?;
                    }
                }
                Ok(())
            })();
            return Err(match rollback { Ok(()) => {let _=stage.remove_file(&record);error}, Err(_) => {let message=format!("条件操作未完成：{record}。原数据保留在共享私有暂存区，未覆盖现有文件。");let mut warnings=self.recovery_warnings.lock().unwrap();if warnings.len()<256{warnings.push(message.clone());}Error::new("recovery_required", message)} });
        }
        stage.remove_file(&record)?;
        Ok(())
    }
    pub(crate) fn commit_edit(&self,staged:&mut Staged,expected:&str)->Result<()>{
        self.commit_edit_inner(staged, expected, false, || Ok(()))
    }
    pub(crate) fn commit_edit_authorized(&self,staged:&mut Staged,expected:&str,authorize:impl FnOnce()->Result<()>)->Result<()>{
        self.commit_edit_inner(staged, expected, false, authorize)
    }
    pub(crate) fn commit_edit_authorized_synced(&self,staged:&mut Staged,expected:&str,authorize:impl FnOnce()->Result<()>)->Result<()>{
        self.commit_edit_inner(staged, expected, true, authorize)
    }
    fn commit_edit_inner(&self,staged:&mut Staged,expected:&str,already_synced:bool,authorize:impl FnOnce()->Result<()>)->Result<()>{
        if staged.committed{return Ok(());}
        if !already_synced {
            staged.file.sync_all()?;
        }
        let revision=crate::connection::file_revision(&staged.file).map_err(|_|Error::new("io_error","无法核对编辑副本身份"))?;
        // This source is our exclusively writable, private staged file, never
        // a URI accepted from a client. Its open handles deny other writers.
        let source=Node{root:staged.node.root.clone(),relative:PathBuf::from(format!("{PRIVATE_PREFIX}staging")).join(&staged.name),virtual_path:String::new(),parent:None};
        self.checked_nodes(source,Some(staged.node.clone()),&revision,Some(expected),false,authorize)?;
        staged.committed=true;Ok(())
    }
    fn restore_checked(&self, root: &Arc<Root>, state: &serde_json::Value) -> Result<()> {
        let stage = root.staging()?;
        let get = |key| state[key].as_str().ok_or_else(|| Error::new("invalid_config", "移动恢复记录无效"));
        let source = Path::new(get("source")?);
        let captured = get("captured")?;
        let backup = get("backup")?;
        for name in [captured, backup] { valid_name(name)?; }
        if source.is_absolute() || source.components().any(|p| !matches!(p, std::path::Component::Normal(_))) {
            return Err(Error::new("invalid_config", "恢复路径越界"));
        }
        if stage.symlink_metadata(captured).is_ok() {
            let (parent, leaf) = root.recovery_destination(source)?;
            rename_noreplace(&stage, Path::new(captured), &parent, leaf)?;
        }
        if stage.symlink_metadata(backup).is_ok() {
            let target = Path::new(get("target")?);
            if target.is_absolute() || target.components().any(|p| !matches!(p,std::path::Component::Normal(_))) {
                return Err(Error::new("invalid_config", "恢复目标越界"));
            }
            let (parent, leaf) = root.recovery_destination(target)?;
            rename_noreplace(&stage, Path::new(backup), &parent, leaf)?;
        }
        Ok(())
    }
    fn recover_checked(&self)->Result<()> {
        for root in self.roots.values(){
            let private=format!("{PRIVATE_PREFIX}staging");
            if root.dir.symlink_metadata(&private).is_err(){continue;}
            let stage=root.staging()?;
            let mut count=0;
            for item in stage.entries()? {
                let item=item?;let name=item.file_name();let Some(name)=name.to_str() else{continue};
                if !name.starts_with("mutation-")||!name.ends_with(".json"){continue;}
                count+=1;if count>256{self.recovery_warnings.lock().unwrap().push("待恢复操作超过 256 项，剩余记录已保留，未继续自动处理".into());break;}
                let file=stage.open(name)?;
                use std::io::Read;let mut bytes=Vec::new();file.take(16385).read_to_end(&mut bytes)?;
                let state:serde_json::Value=match serde_json::from_slice(&bytes){Ok(value)if bytes.len()<=16384=>value,_=>{let mut warnings=self.recovery_warnings.lock().unwrap();if warnings.len()<256{warnings.push(format!("恢复记录 {name} 无效或过大，已保留，未执行文件操作。"));}continue;}};
                if let (Some(target),Some(captured),Some(backup),Some(expected),Some(previous))=(state["target"].as_str(),state["captured"].as_str(),state["backup"].as_str(),state["sourceRevision"].as_str(),state["targetRevision"].as_str()) {
                    valid_name(captured)?;valid_name(backup)?;
                    let target_path=Path::new(target);
                    if target_path.is_absolute()||target_path.components().any(|v|!matches!(v,std::path::Component::Normal(_))){return Err(Error::new("invalid_config","恢复目标越界"));}
                    let installed = root.recovery_destination(target_path).ok().and_then(|(parent, leaf)|parent.symlink_metadata(leaf).ok());
                    let saved = stage.symlink_metadata(backup).ok();
                    if stage.symlink_metadata(captured).is_err()&&installed.is_some_and(|m|metadata_revision(&m)==expected)
                        &&saved.as_ref().is_some_and(|m|!m.is_dir()&&metadata_revision(m)==previous){
                        unlink_entry(&stage,Path::new(backup),&saved.unwrap())?;stage.remove_file(name)?;continue;
                    }
                }
                // Recovery only restores captured originals into vacant names.
                // It never replays a move/delete or overwrites a new file.
                if self.restore_checked(root,&state).is_err(){
                    let mut warnings=self.recovery_warnings.lock().unwrap();if warnings.len()<256{warnings.push(format!("未完成操作 {name}：原数据保留在私有暂存区；路径已被占用，未覆盖、删除或重放。"));}
                    continue;
                }
                stage.remove_file(name)?;
            }
        }
        Ok(())
    }
    pub fn copy_file(&self, from: &str, to: &str, check: impl Fn() -> Result<()>) -> Result<()> {
        self.copy_from(self.node(from)?.open_read()?, to, check)
    }
    pub(crate) fn copy_device_file(&self, from: &str, destination: Node, check: impl Fn() -> Result<()>) -> Result<()> {
        self.copy_to(self.device_open_read(from)?, destination, check)
    }
    fn copy_from(&self, input: std::fs::File, to: &str, check: impl Fn() -> Result<()>) -> Result<()> {
        self.copy_to(input, self.node(to)?, check)
    }
    fn copy_to(&self, mut input: std::fs::File, destination: Node, check: impl Fn() -> Result<()>) -> Result<()> {
        destination.require_child()?;
        let mut staged = destination.stage()?;
        use std::io::{Read, Write};
        let mut buffer = [0u8; 65536];
        loop {
            check()?;
            let n = input.read(&mut buffer)?;
            if n == 0 {
                break;
            }
            staged.file.write_all(&buffer[..n])?;
        }
        check()?;
        staged.commit()?;
        Ok(())
    }
}
impl Node {
    pub(crate) fn location(&self) -> (&Dir, &Path) {
        match &self.parent {
            Some((parent, leaf)) => (parent, Path::new(leaf)),
            None => (&self.root.dir, self.relative_or_dot()),
        }
    }
    pub(crate) fn metadata(&self) -> Result<cap_std::fs::Metadata> {
        let (dir, leaf) = self.location();
        let meta = dir.symlink_metadata(leaf)?;
        #[cfg(windows)]
        if meta.file_attributes() & 0x400 != 0 && !meta.file_type().is_symlink() {
            return Err(Error::new("forbidden", "不允许修改此类重解析点"));
        }
        Ok(meta)
    }
    pub(crate) fn canonical_path(&self) -> String {
        let share = self.virtual_path.split('/').nth(1).unwrap_or_default();
        let mut path = format!("/{share}");
        for part in &self.relative {
            path.push('/');
            path.push_str(&part.to_string_lossy());
        }
        path
    }
    pub(crate) fn binding(&self) -> Result<String> {
        let parent = match &self.parent {
            Some((parent, _)) => parent.dir_metadata()?,
            None => self.root.dir.metadata(self.relative.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new(".")))?,
        };
        let (device, inode) = object_id(&parent);
        Ok(format!("{device:x}:{inode:x}:{}", self.canonical_path()))
    }
    pub fn relative_or_dot(&self) -> &Path {
        if self.relative.as_os_str().is_empty() {
            Path::new(".")
        } else {
            &self.relative
        }
    }
    pub fn require_child(&self) -> Result<()> {
        if self.relative.as_os_str().is_empty() {
            Err(Error::new("forbidden", "不能修改共享根目录"))
        } else if self
            .root
            .excluded
            .iter()
            .any(|private| within(private, &self.relative))
        {
            // Renaming an ancestor would move keys outside the exclusion and
            // make them reachable. The same guard covers all mutation protocols.
            Err(Error::new("forbidden", "不能修改包含服务配置的目录"))
        } else {
            Ok(())
        }
    }
    pub fn stat(&self) -> Result<Entry> {
        let meta = self.metadata()?;
        Ok(entry_for(&meta, &self.virtual_path,
            self.relative.as_os_str().is_empty().then_some(&self.root.host_path), false))
    }
    pub fn open_read(&self) -> Result<std::fs::File> {
        let (dir, leaf) = self.location();
        let file = dir.open_with(leaf, OpenOptions::new().read(true).follow(FollowSymlinks::No))?;
        if !file.metadata()?.is_file() {
            return Err(Error::new("forbidden", "只能读取普通文件"));
        }
        Ok(file.into_std())
    }
}

fn entry_for(meta: &cap_std::fs::Metadata, virtual_path: &str, mount: Option<&PathBuf>, linked: bool) -> Entry {
        let modified = meta
            .modified()
            .ok()
            .and_then(|v| v.into_std().duration_since(UNIX_EPOCH).ok())
            .unwrap_or_default();
        #[cfg(windows)]
        let attributes=meta.file_attributes();
        #[cfg(not(windows))]
        let attributes=0u32;
        let space = mount.and_then(|path| volume_space(path));
        let volume_name = mount.and_then(|path| volume_root_name(path));
        Entry {
            name: virtual_path.rsplit('/').next().unwrap_or("").into(),
            path: virtual_path.into(),
            is_dir: meta.is_dir(),
            size: meta.len(),
            modified_ms: modified.as_millis() as u64,
            created_ms:meta.created().ok().and_then(|v|v.into_std().duration_since(UNIX_EPOCH).ok()).map(|v|v.as_millis() as u64).unwrap_or(0),
            readonly:linked||meta.permissions().readonly(),
            // An explicitly configured share is a virtual mount, not the
            // backing directory. Windows volume roots normally carry hidden
            // and system bits; inheriting them hides every advertised drive.
            // Descendant files retain their actual visibility attributes.
            is_hidden:mount.is_none()&&(attributes&2!=0||virtual_path.rsplit('/').next().unwrap_or("").starts_with('.')),
            is_system:mount.is_none()&&attributes&4!=0,
            revision: metadata_revision(meta),
            link_revision: None,
            link_target_available: None,
            total_bytes: space.map(|v| v.0),
            free_bytes: space.map(|v| v.1),
            is_volume_root: mount.map(|_| volume_name.is_some()),
            volume_name,
        }
}

impl Node {
    pub fn stage(&self) -> Result<Staged> {
        self.require_child()?;
        if self.metadata().is_ok() {
            return Err(Error::new("conflict", "目标已存在，未覆盖"));
        }
        self.stage_private(false)
    }
    pub(crate) fn stage_edit(&self,revision:&str)->Result<Staged>{
        self.require_child()?;
        if self.metadata()?.file_type().is_symlink() { return Err(Error::new("conflict", "编辑目标已变成符号链接")); }
        let entry=self.stat()?;
        if entry.readonly{return Err(Error::new("forbidden","原文件为只读，未修改"));}
        if entry.is_dir||entry.revision!=revision{return Err(Error::new("conflict","编辑的原文件已变化，未覆盖"));}
        self.stage_private(true)
    }
    fn stage_private(&self,exclusive:bool)->Result<Staged>{
        let name = random()?;
        let mut options=OpenOptions::new();options.create_new(true).read(true).write(true);
        #[cfg(windows)]
        if exclusive {use cap_std::fs::OpenOptionsExt;options.share_mode(1|4);}
        #[cfg(not(windows))]
        let _=exclusive;
        let file = self
            .root
            .staging()?
            .open_with(
                &name,
                &options,
            )?
            .into_std();
        Ok(Staged {
            node: self.clone(),
            name,
            file,
            committed: false,
            retain: false,
        })
    }
}

pub(crate) fn object_id(meta: &cap_std::fs::Metadata) -> (u64, u64) {
    (meta.dev(), meta.ino())
}

pub(crate) fn metadata_revision(meta: &cap_std::fs::Metadata) -> String {
    let stamp = |time: Option<cap_std::time::SystemTime>| time.and_then(|v|v.into_std().duration_since(UNIX_EPOCH).ok()).unwrap_or_default().as_nanos();
    format!("v2-{:x}-{:x}-{:x}-{:x}-{:x}-{}",meta.dev(),meta.ino(),meta.len(),stamp(meta.modified().ok()),stamp(meta.created().ok()),meta.is_dir() as u8)
}

#[cfg(test)]
mod checked_tests{
    use super::*;
    #[cfg(windows)]
    #[test]
    fn drive_name_only_on_canonical_volume_roots(){
        let dir = std::env::temp_dir().canonicalize().unwrap();
        let root = dir.ancestors().last().unwrap();
        let label = volume_root_name(root).expect("canonical volume root");
        assert!(label.contains(':') && !label.contains('\\'));
        let (total,free) = volume_space(root).unwrap();
        assert!(total > 0 && total >= free);
        assert!(volume_root_name(&dir).is_none());
        assert!(volume_root_name(&root.join("D")).is_none());
    }
    fn make()->(tempfile::TempDir,PathBuf,PathBuf,Vec<ShareConfig>,Storage){
        let temp=tempfile::tempdir().unwrap();let base=temp.path().canonicalize().unwrap();let files=base.join("files");let data=base.join("data");std::fs::create_dir(&files).unwrap();std::fs::create_dir(&data).unwrap();
        let shares=vec![ShareConfig{name:"Files".into(),path:files.clone()}];let storage=Storage::protected(&shares,&data,&[]).unwrap();(temp,files,data,shares,storage)
    }
    #[test]
    fn explicit_share_mounts_are_visible_but_hidden_children_keep_their_attributes(){
        let(_temp,files,data,_,_storage)=make();
        std::fs::write(files.join(".child"),b"owned fixture").unwrap();
        #[cfg(windows)] {
            use std::os::windows::ffi::OsStrExt;
            for path in [&files,&files.join(".child")] {
                let wide:Vec<u16>=path.as_os_str().encode_wide().chain(Some(0)).collect();
                assert_ne!(unsafe{windows_sys::Win32::Storage::FileSystem::SetFileAttributesW(wide.as_ptr(),2|4)},0);
            }
        }
        let storage=Storage::protected(&[ShareConfig{name:".ExplicitShare".into(),path:files}],&data,&[]).unwrap();
        let mounts=storage.list("/").unwrap();assert_eq!(mounts.len(),1);
        assert_eq!(mounts[0].name,".ExplicitShare");assert!(mounts[0].is_dir);
        assert_eq!(mounts[0].is_volume_root,Some(false));assert!(mounts[0].volume_name.is_none());
        assert!(!mounts[0].is_hidden&&!mounts[0].is_system);
        let mount=storage.stat("/.ExplicitShare").unwrap();assert!(!mount.is_hidden&&!mount.is_system);
        #[cfg(windows)] assert!(mount.total_bytes.unwrap_or(0) > 0 && mount.free_bytes.is_some());
        let child=storage.list("/.ExplicitShare").unwrap().remove(0);assert!(child.is_hidden);
        assert!(child.total_bytes.is_none() && child.free_bytes.is_none());
        #[cfg(windows)] assert!(child.is_system);
    }
    #[test]
    fn conditional_edit_is_staged_and_cannot_overwrite_a_newer_occupant(){
        use std::io::Write;
        let(_temp,files,_,_,storage)=make();std::fs::write(files.join("edit"),b"original").unwrap();
        let original=storage.stat("/Files/edit").unwrap().revision;
        {let mut abandoned=storage.node("/Files/edit").unwrap().stage_edit(&original).unwrap();abandoned.file.write_all(b"partial").unwrap();}
        assert_eq!(std::fs::read(files.join("edit")).unwrap(),b"original");
        let mut first=storage.node("/Files/edit").unwrap().stage_edit(&original).unwrap();first.file.write_all(b"first edit").unwrap();
        let mut second=storage.node("/Files/edit").unwrap().stage_edit(&original).unwrap();second.file.write_all(b"stale edit").unwrap();
        storage.commit_edit(&mut first,&original).unwrap();assert_eq!(std::fs::read(files.join("edit")).unwrap(),b"first edit");
        assert!(storage.commit_edit(&mut second,&original).is_err());assert_eq!(std::fs::read(files.join("edit")).unwrap(),b"first edit");
        let current=storage.stat("/Files/edit").unwrap().revision;let mut pending=storage.node("/Files/edit").unwrap().stage_edit(&current).unwrap();pending.file.write_all(b"not authorized").unwrap();
        std::fs::rename(files.join("edit"),files.join("prior")).unwrap();std::fs::write(files.join("edit"),b"new occupant").unwrap();
        assert!(storage.commit_edit(&mut pending,&current).is_err());assert_eq!(std::fs::read(files.join("edit")).unwrap(),b"new occupant");assert_eq!(std::fs::read(files.join("prior")).unwrap(),b"first edit");
    }
    fn pending(files:&Path,storage:&Storage,with_backup:bool)->serde_json::Value{
        std::fs::write(files.join("source"),b"new data").unwrap();std::fs::write(files.join("target"),b"old data").unwrap();
        let source=storage.stat("/Files/source").unwrap();let target=storage.stat("/Files/target").unwrap();
        let root=&storage.roots["Files"];let stage=root.staging().unwrap();
        let record=serde_json::json!({"source":"source","target":"target","captured":"capture-fixture","backup":"backup-fixture","sourceRevision":source.revision,"targetRevision":if with_backup{Some(target.revision)}else{None}});
        std::fs::write(files.join(format!("{PRIVATE_PREFIX}staging/mutation-fixture.json")),record.to_string()).unwrap();
        rename_noreplace(&root.dir,Path::new("source"),&stage,Path::new("capture-fixture")).unwrap();
        if with_backup{rename_noreplace(&root.dir,Path::new("target"),&stage,Path::new("backup-fixture")).unwrap();}
        record
    }
    #[test]
    fn interrupted_capture_restores_source_and_never_replays_a_rename(){
        let(_temp,files,data,shares,storage)=make();pending(&files,&storage,false);drop(storage);
        let recovered=Storage::protected(&shares,&data,&[]).unwrap();assert!(recovered.recovery_warnings.lock().unwrap().is_empty());assert_eq!(std::fs::read(files.join("source")).unwrap(),b"new data");assert_eq!(std::fs::read(files.join("target")).unwrap(),b"old data");assert!(!files.join(format!("{PRIVATE_PREFIX}staging/mutation-fixture.json")).exists());
    }
    #[test]
    fn committed_replace_is_proved_by_identity_before_old_backup_cleanup(){
        let(_temp,files,data,shares,storage)=make();let record=pending(&files,&storage,true);let root=&storage.roots["Files"];let stage=root.staging().unwrap();rename_noreplace(&stage,Path::new("capture-fixture"),&root.dir,Path::new("target")).unwrap();
        // NTFS creation-time tunneling can change the published stamp. In that
        // case recovery must keep the old backup rather than weaken its proof.
        let proved=storage.stat("/Files/target").unwrap().revision==record["sourceRevision"].as_str().unwrap();drop(storage);
        let recovered=Storage::protected(&shares,&data,&[]).unwrap();assert_eq!(std::fs::read(files.join("target")).unwrap(),b"new data");assert!(!files.join("source").exists());
        let backup=files.join(format!("{PRIVATE_PREFIX}staging/backup-fixture"));
        if proved {assert!(recovered.recovery_warnings.lock().unwrap().is_empty());assert!(!backup.exists());}
        else {assert_eq!(recovered.recovery_warnings.lock().unwrap().len(),1);assert_eq!(std::fs::read(backup).unwrap(),b"old data");}
    }
    #[test]
    fn a_racing_creator_is_not_overwritten_and_recovery_warning_does_not_disable_unrelated_reads(){
        let(_temp,files,data,shares,storage)=make();pending(&files,&storage,false);std::fs::write(files.join("source"),b"external").unwrap();drop(storage);
        let recovered=Storage::protected(&shares,&data,&[]).unwrap();assert_eq!(recovered.recovery_warnings.lock().unwrap().len(),1);assert!(recovered.stat("/Files/target").is_ok());assert_eq!(std::fs::read(files.join("source")).unwrap(),b"external");assert_eq!(std::fs::read(files.join(format!("{PRIVATE_PREFIX}staging/capture-fixture"))).unwrap(),b"new data");
    }
    #[test]
    fn a_torn_preparation_journal_never_runs_or_disables_the_service(){
        let(_temp,files,data,shares,storage)=make();let _=storage.roots["Files"].staging().unwrap();std::fs::write(files.join(format!("{PRIVATE_PREFIX}staging/mutation-torn.json")),b"{\"source\":").unwrap();drop(storage);
        let recovered=Storage::protected(&shares,&data,&[]).unwrap();assert_eq!(recovered.recovery_warnings.lock().unwrap().len(),1);assert!(recovered.list("/Files").is_ok());
    }
}
pub(crate) fn within(path: &Path, parent: &Path) -> bool {
    #[cfg(windows)]
    {
        let path = path
            .components()
            .map(|p| p.as_os_str().to_string_lossy().to_lowercase())
            .collect::<Vec<_>>();
        let parent = parent
            .components()
            .map(|p| p.as_os_str().to_string_lossy().to_lowercase())
            .collect::<Vec<_>>();
        path.starts_with(&parent)
    }
    #[cfg(not(windows))]
    path.starts_with(parent)
}
impl Root {
    fn recovery_destination<'a>(&self, relative: &'a Path) -> Result<(Dir, &'a Path)> {
        let leaf = relative.file_name().map(Path::new).ok_or_else(|| Error::new("invalid_path", "恢复路径无效"))?;
        let relative_parent = relative.parent().unwrap_or(Path::new(""));
        if relative_parent == Path::new(".rhfiles-service-staging") {
            return Ok((self.staging()?, leaf));
        }
        valid_name(leaf.to_str().unwrap_or_default())?;
        if self.excluded.iter().any(|private| within(relative, private)) {
            return Err(Error::new("forbidden", "恢复路径位于私有目录"));
        }
        let mut parent = self.dir.try_clone()?;
        for part in relative_parent {
            valid_name(part.to_str().unwrap_or_default())?;
            parent = parent.open_dir_nofollow(part)?;
            let metadata = parent.dir_metadata()?;
            #[cfg(windows)]
            if metadata.file_attributes() & 0x400 != 0 {
                return Err(Error::new("forbidden", "恢复路径经过重解析点"));
            }
            if self.excluded_ids.contains(&object_id(&metadata)) {
                return Err(Error::new("forbidden", "恢复路径位于私有目录"));
            }
        }
        Ok((parent, leaf))
    }
    pub fn staging(&self) -> Result<Dir> {
        self.private_dir("staging")
    }
    pub(crate) fn private_dir(&self, suffix: &str) -> Result<Dir> {
        let private = format!("{PRIVATE_PREFIX}{suffix}");
        if let Ok(meta) = self.dir.symlink_metadata(&private) {
            #[cfg(windows)]
            if meta.file_attributes() & 0x400 != 0 {
                return Err(Error::new("forbidden", "内部目录不能是重解析点"));
            }
            if meta.file_type().is_symlink() {
                return Err(Error::new("forbidden", "内部目录不能是符号链接"));
            }
        }
        match self.dir.create_dir(&private) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e.into()),
        }
        let dir = self.dir.open_dir_nofollow(&private)?;
        #[cfg(windows)]
        if dir.dir_metadata()?.file_attributes() & 0x400 != 0 {
            return Err(Error::new("forbidden", "内部目录不能是重解析点"));
        }
        Ok(dir)
    }
    pub(crate) fn trash_open(&self) -> Result<Option<Dir>> {
        let private = format!("{PRIVATE_PREFIX}trash");
        match self.dir.symlink_metadata(&private) {
            Ok(meta) => {
                #[cfg(windows)]
                if meta.file_attributes() & 0x400 != 0 {
                    return Err(Error::new("forbidden", "回收站目录不能是重解析点"));
                }
                if meta.file_type().is_symlink() {
                    return Err(Error::new("forbidden", "回收站目录不能是符号链接"));
                }
                let dir = self.dir.open_dir_nofollow(&private)?;
                #[cfg(windows)]
                if dir.dir_metadata()?.file_attributes() & 0x400 != 0 {
                    return Err(Error::new("forbidden", "回收站目录不能是重解析点"));
                }
                Ok(Some(dir))
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        }
    }
    pub(crate) fn ensure_parent_dir(&self, relative_folder: &Path) -> Result<Dir> {
        if relative_folder.is_absolute()
            || relative_folder
                .components()
                .any(|c| !matches!(c, std::path::Component::Normal(_)))
        {
            return Err(Error::new("invalid_path", "还原路径越界"));
        }
        if !relative_folder.as_os_str().is_empty()
            && self
                .excluded
                .iter()
                .any(|private| within(relative_folder, private) || within(private, relative_folder))
        {
            return Err(Error::new("forbidden", "还原路径位于私有目录"));
        }
        let mut parent = self.dir.try_clone()?;
        let mut partial = PathBuf::new();
        for part in relative_folder {
            let name = part
                .to_str()
                .ok_or_else(|| Error::new("invalid_path", "还原路径编码无效"))?;
            valid_name(name)?;
            partial.push(part);
            if self.excluded.iter().any(|private| within(&partial, private)) {
                return Err(Error::new("forbidden", "还原路径位于私有目录"));
            }
            match parent.create_dir(part) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(e) => return Err(e.into()),
            }
            parent = parent.open_dir_nofollow(part)?;
            let metadata = parent.dir_metadata()?;
            #[cfg(windows)]
            if metadata.file_attributes() & 0x400 != 0 {
                return Err(Error::new("forbidden", "还原路径经过重解析点"));
            }
            if self.excluded_ids.contains(&object_id(&metadata)) {
                return Err(Error::new("forbidden", "还原路径位于私有目录"));
            }
        }
        Ok(parent)
    }
    pub(crate) fn map_host_path(
        &self,
        share_name: &str,
        host_path: &Path,
    ) -> Option<(PathBuf, String, String)> {
        let strip_verbatim = |p: &Path| -> PathBuf {
            #[cfg(windows)]
            if let Some(text) = p.to_str().and_then(|s| s.strip_prefix("\\\\?\\")) {
                return PathBuf::from(text);
            }
            p.to_path_buf()
        };
        let target = strip_verbatim(host_path);
        let root_long = strip_verbatim(&self.host_path);
        let root_components: Vec<_> = root_long.components().collect();
        let target_components: Vec<_> = target.components().collect();
        if target_components.len() <= root_components.len() {
            return None;
        }
        let prefix_matches = |base: &Path| -> bool {
            let base_parts: Vec<_> = base.components().collect();
            if target_components.len() <= base_parts.len() {
                return false;
            }
            target_components
                .iter()
                .zip(base_parts.iter())
                .all(|(a, b)| {
                    #[cfg(windows)]
                    {
                        a.as_os_str()
                            .to_string_lossy()
                            .eq_ignore_ascii_case(&b.as_os_str().to_string_lossy())
                    }
                    #[cfg(not(windows))]
                    {
                        a == b
                    }
                })
        };
        let matched_len = if prefix_matches(&root_long) {
            Some(root_components.len())
        } else {
            #[cfg(windows)]
            {
                self.short_host_path
                    .as_ref()
                    .map(|p| strip_verbatim(p))
                    .filter(|short| prefix_matches(short))
                    .map(|short| short.components().count())
            }
            #[cfg(not(windows))]
            {
                None
            }
        }?;
        let mut relative = PathBuf::new();
        let mut parts = Vec::new();
        for comp in &target_components[matched_len..] {
            let std::path::Component::Normal(seg) = comp else {
                return None;
            };
            let text = seg.to_str()?;
            if valid_name(text).is_err() {
                return None;
            }
            relative.push(seg);
            parts.push(text.to_owned());
        }
        if parts.is_empty() {
            return None;
        }
        if self
            .excluded
            .iter()
            .any(|private| within(&relative, private) || within(private, &relative))
        {
            return None;
        }
        let virtual_path = format!("/{share_name}/{}", parts.join("/"));
        let virtual_folder = if parts.len() == 1 {
            format!("/{share_name}")
        } else {
            format!("/{share_name}/{}", parts[..parts.len() - 1].join("/"))
        };
        Some((relative, virtual_path, virtual_folder))
    }
}
impl Storage {
    #[cfg(windows)]
    pub(crate) fn view_only(roots: HashMap<String, Arc<Root>>) -> Self {
        Self {
            roots,
            mutation: Mutex::new(()),
            recovery_warnings: Mutex::new(Vec::new()),
            recycled: Mutex::new(std::collections::VecDeque::new()),
        }
    }
    pub(crate) fn map_host_to_share(
        &self,
        host_path: &Path,
    ) -> Option<(String, Arc<Root>, PathBuf, String, String)> {
        for (share_name, root) in &self.roots {
            if let Some((relative, virtual_path, virtual_folder)) =
                root.map_host_path(share_name, host_path)
            {
                return Some((
                    share_name.clone(),
                    root.clone(),
                    relative,
                    virtual_path,
                    virtual_folder,
                ));
            }
        }
        None
    }
}
#[derive(Debug)]
pub struct Staged {
    pub node: Node,
    pub name: String,
    pub file: std::fs::File,
    pub committed: bool,
    pub retain: bool,
}
impl Staged {
    pub fn reopen(node: Node, name: String) -> Result<Self> {
        valid_name(&name)?;
        let file = node
            .root
            .staging()?
            .open_with(&name, OpenOptions::new().read(true).write(true))?
            .into_std();
        Ok(Self {
            node,
            name,
            file,
            committed: false,
            retain: true,
        })
    }
    pub fn commit(&mut self) -> Result<()> {
        if self.committed {
            return Ok(());
        }
        self.file.sync_all()?;
        self.commit_synced()
    }
    pub(crate) fn commit_synced(&mut self) -> Result<()> {
        if self.committed {
            return Ok(());
        }
        let (parent, leaf) = self.node.location();
        rename_noreplace(
            &self.node.root.staging()?,
            Path::new(&self.name),
            parent,
            leaf,
        )?;
        self.committed = true;
        Ok(())
    }
}

#[cfg(windows)]
fn clear_readonly_attr(dir: &Dir, path: &Path) -> std::io::Result<bool> {
    use cap_std::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_NORMAL, FILE_ATTRIBUTE_READONLY, FILE_BASIC_INFO,
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
        FILE_WRITE_ATTRIBUTES, FileBasicInfo, GetFileInformationByHandleEx,
        SetFileInformationByHandle,
    };
    let mut options = OpenOptions::new();
    options
        .access_mode(FILE_READ_ATTRIBUTES | FILE_WRITE_ATTRIBUTES)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .follow(FollowSymlinks::No);
    let handle = dir.open_with(path, &options)?;
    let mut info: FILE_BASIC_INFO = unsafe { std::mem::zeroed() };
    let ok = unsafe {
        GetFileInformationByHandleEx(
            handle.as_raw_handle(),
            FileBasicInfo,
            (&mut info as *mut FILE_BASIC_INFO).cast(),
            std::mem::size_of::<FILE_BASIC_INFO>() as u32,
        )
    };
    if ok == 0 {
        return Err(std::io::Error::last_os_error());
    }
    if info.FileAttributes & FILE_ATTRIBUTE_READONLY == 0 {
        return Ok(false);
    }
    let mut updated: FILE_BASIC_INFO = unsafe { std::mem::zeroed() };
    let attrs = info.FileAttributes & !FILE_ATTRIBUTE_READONLY;
    updated.FileAttributes = if attrs == 0 {
        FILE_ATTRIBUTE_NORMAL
    } else {
        attrs
    };
    let ok = unsafe {
        SetFileInformationByHandle(
            handle.as_raw_handle(),
            FileBasicInfo,
            (&updated as *const FILE_BASIC_INFO).cast(),
            std::mem::size_of::<FILE_BASIC_INFO>() as u32,
        )
    };
    if ok == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(true)
}

fn remove_entry(dir: &Dir, path: &Path, directory: bool) -> std::io::Result<()> {
    let attempt = || {
        if directory {
            dir.remove_dir(path)
        } else {
            dir.remove_file(path)
        }
    };
    match attempt() {
        Ok(()) => Ok(()),
        #[cfg(windows)]
        Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied => {
            if clear_readonly_attr(dir, path).unwrap_or(false) {
                attempt()
            } else {
                Err(error)
            }
        }
        Err(error) => Err(error),
    }
}

pub(crate) fn unlink_entry(dir: &Dir, path: &Path, meta: &cap_std::fs::Metadata) -> std::io::Result<()> {
    #[cfg(windows)]
    let directory = meta.file_attributes() & 0x10 != 0;
    #[cfg(not(windows))]
    let directory = meta.is_dir();
    remove_entry(dir, path, directory)
}
impl Drop for Staged {
    fn drop(&mut self) {
        if !self.committed && !self.retain {
            if let Ok(staging) = self.node.root.staging() {
                let _ = staging.remove_file(&self.name);
            }
        }
    }
}

/// OS no-replace rename with both parents held as directory capabilities.
/// The destination can never be silently removed, including a racing creator.
#[cfg(windows)]
pub(crate) fn rename_noreplace(
    from: &Dir,
    source: &Path,
    to: &Dir,
    destination: &Path,
) -> std::io::Result<()> {
    use cap_fs_ext::{FollowSymlinks, OpenOptionsFollowExt};
    use cap_std::fs::OpenOptionsExt;
    use std::os::windows::{ffi::OsStrExt, io::AsRawHandle};
    use windows_sys::Wdk::Storage::FileSystem::{
        FILE_RENAME_INFORMATION, FileRenameInformation, NtSetInformationFile,
    };
    use windows_sys::Win32::Storage::FileSystem::*;
    let mut options = OpenOptions::new();
    options
        .access_mode(DELETE | SYNCHRONIZE | FILE_READ_ATTRIBUTES)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .follow(FollowSymlinks::No);
    let source = from.open_with(source, &options)?;
    let parent = to.open_dir(
        destination
            .parent()
            .filter(|v| !v.as_os_str().is_empty())
            .unwrap_or(Path::new(".")),
    )?;
    let name: Vec<u16> = destination
        .file_name()
        .ok_or_else(|| std::io::Error::from(std::io::ErrorKind::InvalidInput))?
        .encode_wide()
        .collect();
    let offset = std::mem::offset_of!(FILE_RENAME_INFORMATION, FileName);
    let length = offset + name.len() * 2;
    let mut buffer = vec![0usize; (length + 7) / 8];
    let info = buffer.as_mut_ptr() as *mut FILE_RENAME_INFORMATION;
    // Zeroed union means ReplaceIfExists=false; no FILE_RENAME_REPLACE_IF_EXISTS.
    unsafe {
        (*info).RootDirectory = parent.as_raw_handle();
        (*info).FileNameLength = (name.len() * 2) as u32;
        std::ptr::copy_nonoverlapping(name.as_ptr(), (*info).FileName.as_mut_ptr(), name.len());
        let mut result = std::mem::zeroed();
        let status = NtSetInformationFile(
            source.as_raw_handle(),
            &mut result,
            info.cast(),
            length as u32,
            FileRenameInformation,
        );
        if status < 0 {
            return Err(std::io::Error::from_raw_os_error(
                windows_sys::Win32::Foundation::RtlNtStatusToDosError(status) as i32,
            ));
        }
    }
    Ok(())
}
#[cfg(not(windows))]
pub(crate) fn rename_noreplace(
    from: &Dir,
    source: &Path,
    to: &Dir,
    destination: &Path,
) -> std::io::Result<()> {
    #[cfg(any(target_os = "linux", target_os = "android"))]
    {
        return rustix::fs::renameat_with(
            from,
            source,
            to,
            destination,
            rustix::fs::RenameFlags::NOREPLACE,
        )
        .map_err(Into::into);
    }
    #[cfg(target_os = "macos")]
    {
        use std::os::{fd::AsRawFd, unix::ffi::OsStrExt};
        let source = std::ffi::CString::new(source.as_os_str().as_bytes())?;
        let destination = std::ffi::CString::new(destination.as_os_str().as_bytes())?;
        if unsafe {
            libc::renameatx_np(
                from.as_raw_fd(),
                source.as_ptr(),
                to.as_raw_fd(),
                destination.as_ptr(),
                libc::RENAME_EXCL,
            )
        } != 0
        {
            return Err(std::io::Error::last_os_error());
        }
        Ok(())
    }
    #[cfg(not(any(target_os = "linux", target_os = "android", target_os = "macos")))]
    {
        // macOS support is deliberately no-overwrite: files can be published
        // with an atomic hard-link; directory moves require platform support.
        if from.metadata(source)?.is_dir() {
            return Err(std::io::Error::from(std::io::ErrorKind::Unsupported));
        }
        from.hard_link(source, to, destination)?;
        from.remove_file(source)
    }
}
#[cfg(test)]
mod long_operation_tests {
    use super::*;
    use crate::{Service,Permissions,connection::{Connector,FileRequest},groups::Groups};
    use serde_json::json;
    #[tokio::test(flavor="multi_thread",worker_threads=2)]
    async fn real_tls_mutation_waits_beyond_thirty_seconds_and_receipt_never_deletes_a_new_occupant(){
        let data=tempfile::tempdir().unwrap();let files=tempfile::tempdir().unwrap();
        let root=files.path().canonicalize().unwrap();let path=root.join("delayed.txt");std::fs::write(&path,b"original").unwrap();
        let server=Service::start(data.path(),vec![ShareConfig{name:"Files".into(),path:root}],"127.0.0.1:0".parse().unwrap()).unwrap();
        let host=server.groups();let group=host.create("Async QA","Host",Permissions{write:true,delete:true}).unwrap();server.advertise_group_host().unwrap();
        let guest_data=tempfile::tempdir().unwrap();let guest=Arc::new(Groups::open(guest_data.path()).unwrap());
        guest.join(host.approve(&group,&guest.request("Client").unwrap(),true).unwrap(),Permissions::default()).unwrap();
        let connector=Arc::new(Connector::new(guest.clone()));let peer=host.device_id();
        let stat=connector.file_request(&group,&peer,FileRequest::Stat{path:"/Files/delayed.txt".into()}).await.unwrap().json(65536).await.unwrap();
        let revision=stat["revision"].as_str().unwrap().to_string();
        // Hold the real storage mutation lock. The HTTP acknowledgement must
        // return independently while the actual filesystem operation waits.
        let storage=server.state.storage.clone();let (ready_tx,ready_rx)=tokio::sync::oneshot::channel();let (release_tx,release_rx)=std::sync::mpsc::channel();
        let holder=std::thread::spawn(move||{let _guard=storage.mutation.lock().unwrap();ready_tx.send(()).unwrap();let _=release_rx.recv_timeout(std::time::Duration::from_secs(80));});
        ready_rx.await.unwrap();
        let c=connector.clone();let g=group.clone();let p=peer.clone();let rev=revision.clone();
        let task=tokio::spawn(async move{c.file_request(&g,&p,FileRequest::CheckedMutation{path:"/Files/delayed.txt".into(),destination:None,revision:rev,target_revision:None}).await});
        tokio::time::sleep(std::time::Duration::from_secs(31)).await;
        assert!(!task.is_finished(),"A slow operation must remain pending, not fail after 30 seconds");assert!(path.exists());
        release_tx.send(()).unwrap();holder.join().unwrap();
        let result=tokio::time::timeout(std::time::Duration::from_secs(12),task).await.unwrap().unwrap().unwrap();
        assert_eq!(result.response.status(),reqwest::StatusCode::NO_CONTENT);assert!(!path.exists());
        let id=result.response.headers().get(crate::operations::HEADER).unwrap().to_str().unwrap().to_string();
        std::fs::write(&path,b"new occupant").unwrap();
        let credential=server.state.auth.group_session(host.clone(),&group,&guest.device_id()).unwrap();
        let http=reqwest::Client::builder().no_proxy().add_root_certificate(reqwest::Certificate::from_pem(server.status().certificate_pem.as_bytes()).unwrap()).build().unwrap();
        let url=format!("https://127.0.0.1:{}",server.status().port);
        let auth=|request:reqwest::RequestBuilder|request.basic_auth(credential["username"].as_str().unwrap(),credential["password"].as_str());
        let same=auth(http.post(format!("{url}/api/v1/delete-checked"))).header(crate::operations::HEADER,&id).json(&json!({"path":"/Files/delayed.txt","revision":revision,"destination":null,"targetRevision":null})).send().await.unwrap();
        assert_eq!(same.status(),reqwest::StatusCode::NO_CONTENT);assert_eq!(std::fs::read(&path).unwrap(),b"new occupant");
        let changed=auth(http.post(format!("{url}/api/v1/delete-checked"))).header(crate::operations::HEADER,&id).json(&json!({"path":"/Files/other.txt","revision":revision,"destination":null,"targetRevision":null})).send().await.unwrap();
        assert_eq!(changed.status(),reqwest::StatusCode::CONFLICT);
        assert_eq!(auth(http.get(format!("{url}{}{id}",crate::operations::PREFIX))).send().await.unwrap().status(),reqwest::StatusCode::NO_CONTENT);
        host.remove(&group,&guest.device_id()).unwrap();
        assert!(!auth(http.get(format!("{url}{}{id}",crate::operations::PREFIX))).send().await.unwrap().status().is_success());
        assert_eq!(std::fs::read(&path).unwrap(),b"new occupant");
    }
}

/// Only the display name crosses the wire. Never expose the host share path.
#[cfg(windows)]
fn volume_root_name(path: &Path) -> Option<String> {
    use std::path::{Component, Prefix};
    use windows_sys::Win32::Storage::FileSystem::GetVolumeInformationW;
    let mut parts = path.components();
    let Component::Prefix(prefix) = parts.next()? else { return None };
    let (Prefix::Disk(letter) | Prefix::VerbatimDisk(letter)) = prefix.kind() else { return None };
    if parts.next() != Some(Component::RootDir) || parts.next().is_some() {
        return None;
    }
    let drive = format!("{}:", char::from(letter.to_ascii_uppercase()));
    let root: Vec<u16> = format!("{drive}\\\0").encode_utf16().collect();
    let mut label = [0_u16; 261];
    let ok = unsafe {
        GetVolumeInformationW(
            root.as_ptr(), label.as_mut_ptr(), label.len() as u32,
            std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(),
            std::ptr::null_mut(), 0,
        )
    };
    let end = label.iter().position(|&c| c == 0).unwrap_or(label.len());
    let name = String::from_utf16_lossy(&label[..end]);
    Some(if ok == 0 || name.trim().is_empty() { drive } else { format!("{} ({drive})", name.trim()) })
}

#[cfg(not(windows))]
fn volume_root_name(_: &Path) -> Option<String> {
    None
}

fn volume_space(path: &Path) -> Option<(u64, u64)> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        let mut free_available = 0u64;
        let mut total = 0u64;
        let mut total_free = 0u64;
        let ok = unsafe {
            windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(
                wide.as_ptr(),
                &mut free_available,
                &mut total,
                &mut total_free,
            )
        };
        if ok != 0 && total > 0 {
            return Some((total, free_available));
        }
        None
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        None
    }
}
