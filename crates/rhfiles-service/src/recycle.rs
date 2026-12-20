//! Recycle on the computer hosting the share, preserving its original location.
//! Windows uses the real Windows Recycle Bin (filtered strictly to shared roots);
//! non-Windows hosts use a per-share private `.rhfiles-service-trash` store.
//! Never fall back to permanent deletion when recycling fails.
use crate::{
    model::*,
    storage::{Node, Root, Storage, metadata_revision, rename_noreplace, unlink_entry, valid_name, within},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

pub const MAX_RECYCLE_ITEMS: usize = 50_000;
const PLAN_TTL: Duration = Duration::from_secs(300);

#[derive(Clone, Debug)]
pub(crate) struct Recycled {
    pub revision: String,
    pub path: PathBuf,
    pub pidl: Vec<u8>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecycleBinItem {
    pub id: String,
    pub name: String,
    pub original_path: String,
    pub original_folder: String,
    pub is_directory: bool,
    pub size: Option<u64>,
    pub deleted_at: Option<i64>,
    pub item_type: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecycleBinSnapshot {
    pub items: Vec<RecycleBinItem>,
    pub total: usize,
    pub truncated: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RestorePolicy {
    Skip,
    KeepBoth,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecycleBinCompleted {
    pub id: String,
    pub name: String,
    pub destination: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecycleBinFailure {
    pub id: String,
    pub name: String,
    pub code: String,
    pub message: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecycleBinOutcome {
    pub completed: Vec<RecycleBinCompleted>,
    pub skipped: Vec<RecycleBinFailure>,
    pub failed: Vec<RecycleBinFailure>,
    pub cancelled: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecycleBinDeletePlan {
    pub plan_id: String,
    pub count: usize,
    pub names: Vec<String>,
}

pub(crate) fn validate_ids(ids: &[String]) -> Result<()> {
    if ids.is_empty()
        || ids.len() > MAX_RECYCLE_ITEMS
        || ids
            .iter()
            .any(|id| id.len() != 16 || !id.bytes().all(|c| c.is_ascii_hexdigit()))
    {
        return Err(Error::new(
            "invalid_request",
            "请选择 1 至 50000 个有效的回收站项目",
        ));
    }
    if ids.iter().collect::<HashSet<_>>().len() != ids.len() {
        return Err(Error::new("invalid_request", "回收站项目标识重复"));
    }
    Ok(())
}

struct PendingPlan {
    owner: String,
    ids: Vec<String>,
    created: Instant,
}

#[derive(Default)]
pub(crate) struct RecyclePlans(Mutex<HashMap<String, PendingPlan>>);

impl RecyclePlans {
    pub fn prepare(
        &self,
        owner: &str,
        ids: Vec<String>,
        snapshot: &RecycleBinSnapshot,
    ) -> Result<RecycleBinDeletePlan> {
        validate_ids(&ids)?;
        let by_id: HashMap<&str, &RecycleBinItem> = snapshot
            .items
            .iter()
            .map(|item| (item.id.as_str(), item))
            .collect();
        if ids.iter().any(|id| !by_id.contains_key(id.as_str())) {
            return Err(Error::new(
                "conflict",
                "部分回收站项目已变化或不存在，请刷新后重新确认",
            ));
        }
        let names = ids
            .iter()
            .take(20)
            .map(|id| by_id[id.as_str()].name.clone())
            .collect();
        let count = ids.len();
        let plan_id = random()?;
        let mut plans = self.0.lock().unwrap();
        plans.retain(|_, plan| plan.created.elapsed() < PLAN_TTL);
        if plans.len() >= 16 {
            return Err(Error::new(
                "busy",
                "待确认的回收站清理计划过多，请关闭先前的确认窗口",
            ));
        }
        plans.insert(
            plan_id.clone(),
            PendingPlan {
                owner: owner.to_owned(),
                ids,
                created: Instant::now(),
            },
        );
        Ok(RecycleBinDeletePlan {
            plan_id,
            count,
            names,
        })
    }

    pub fn take(&self, owner: &str, plan_id: &str, confirmed: bool) -> Result<Vec<String>> {
        if !confirmed {
            return Err(Error::new(
                "confirmation_required",
                "永久删除回收站项目需要明确确认",
            ));
        }
        if plan_id.is_empty() || plan_id.len() > 128 {
            return Err(Error::new("invalid_request", "清理计划标识无效"));
        }
        let mut plans = self.0.lock().unwrap();
        let matches_owner = plans
            .get(plan_id)
            .is_some_and(|plan| plan.owner == owner);
        if !matches_owner {
            return Err(Error::new(
                "not_found",
                "清理计划不存在、已使用或不属于此设备",
            ));
        }
        let plan = plans.remove(plan_id).unwrap();
        if plan.created.elapsed() > PLAN_TTL {
            return Err(Error::new(
                "expired",
                "清理计划已过期，请刷新回收站并重新确认",
            ));
        }
        Ok(plan.ids)
    }

    pub fn discard(&self, owner: &str, plan_id: &str) {
        let mut plans = self.0.lock().unwrap();
        if plans.get(plan_id).is_some_and(|plan| plan.owner == owner) {
            plans.remove(plan_id);
        }
    }
}

/// Cross-platform per-share private trash store (`.rhfiles-service-trash/`).
/// Active on macOS, Linux, and Android hosts; compiled everywhere so unit tests
/// exercise the exact same code path on Windows development machines too.
#[cfg_attr(windows, allow(dead_code))]
pub(crate) mod portable_bin {
    use super::*;
    use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
    use cap_std::fs::{Dir, OpenOptions};
    use std::io::{Read, Write};

    #[derive(Clone, Debug, Serialize, Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct TrashMeta {
        id: String,
        name: String,
        share: String,
        relative: String,
        original_path: String,
        original_folder: String,
        is_directory: bool,
        size: Option<u64>,
        deleted_at: i64,
        revision: String,
    }

    fn trash_id() -> Result<String> {
        let mut bytes = [0u8; 8];
        getrandom::fill(&mut bytes).map_err(|_| Error::new("random", "安全随机数不可用"))?;
        Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
    }

    fn ensure_subdir(parent: &Dir, name: &str) -> Result<Dir> {
        if let Ok(meta) = parent.symlink_metadata(name) {
            #[cfg(windows)]
            {
                use cap_fs_ext::OsMetadataExt;
                if meta.file_attributes() & 0x400 != 0 {
                    return Err(Error::new("forbidden", "回收站内部目录不能是重解析点"));
                }
            }
            if meta.file_type().is_symlink() {
                return Err(Error::new("forbidden", "回收站内部目录不能是符号链接"));
            }
        }
        match parent.create_dir(name) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e.into()),
        }
        Ok(parent.open_dir_nofollow(name)?)
    }

    fn open_subdir(parent: &Dir, name: &str) -> Result<Option<Dir>> {
        match parent.symlink_metadata(name) {
            Ok(meta) => {
                #[cfg(windows)]
                {
                    use cap_fs_ext::OsMetadataExt;
                    if meta.file_attributes() & 0x400 != 0 {
                        return Err(Error::new("forbidden", "回收站内部目录不能是重解析点"));
                    }
                }
                if meta.file_type().is_symlink() {
                    return Err(Error::new("forbidden", "回收站内部目录不能是符号链接"));
                }
                Ok(Some(parent.open_dir_nofollow(name)?))
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        }
    }

    fn share_name_of(virtual_path: &str) -> Result<String> {
        virtual_path
            .split('/')
            .nth(1)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .ok_or_else(|| Error::new("invalid_path", "回收站共享路径无效"))
    }

    fn split_stem_ext(name: &str, is_dir: bool) -> (&str, &str) {
        if is_dir {
            return (name, "");
        }
        match name.rfind('.') {
            Some(idx) if idx > 0 => (&name[..idx], &name[idx..]),
            _ => (name, ""),
        }
    }

    fn unique_name(parent: &Dir, original: &str, is_dir: bool) -> Result<String> {
        if parent.symlink_metadata(original).is_err() {
            return Ok(original.to_owned());
        }
        let (stem, ext) = split_stem_ext(original, is_dir);
        for index in 1..10_000u32 {
            let candidate = format!("{stem} ({index}){ext}");
            if valid_name(&candidate).is_ok() && parent.symlink_metadata(&candidate).is_err() {
                return Ok(candidate);
            }
        }
        Err(Error::new("conflict", "目标位置同名文件过多，无法保留两者"))
    }

    fn remove_tree_nofollow(
        dir: &Dir,
        name: &Path,
        depth: usize,
        check: &dyn Fn() -> Result<()>,
    ) -> Result<()> {
        if depth > 256 {
            return Err(Error::new("too_large", "回收站目录层级过深，未继续删除"));
        }
        check()?;
        let meta = dir.symlink_metadata(name)?;
        #[cfg(windows)]
        let is_reparse = {
            use cap_fs_ext::OsMetadataExt;
            meta.file_attributes() & 0x400 != 0
        };
        #[cfg(not(windows))]
        let is_reparse = false;
        if meta.is_dir() && !meta.file_type().is_symlink() && !is_reparse {
            let child_dir = dir.open_dir_nofollow(name)?;
            for entry in child_dir.entries()? {
                let entry = entry?;
                let child_name = entry.file_name();
                remove_tree_nofollow(&child_dir, Path::new(&child_name), depth + 1, check)?;
            }
            drop(child_dir);
        }
        unlink_entry(dir, name, &meta)?;
        Ok(())
    }

    fn read_meta(meta_dir: &Dir, file_name: &str) -> Option<TrashMeta> {
        let file = meta_dir
            .open_with(
                file_name,
                OpenOptions::new().read(true).follow(FollowSymlinks::No),
            )
            .ok()?;
        let mut bytes = Vec::new();
        file.take(16385).read_to_end(&mut bytes).ok()?;
        if bytes.len() > 16384 {
            return None;
        }
        let record: TrashMeta = serde_json::from_slice(&bytes).ok()?;
        if record.id.len() != 16 || !record.id.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        if format!("{}.json", record.id) != file_name {
            return None;
        }
        Some(record)
    }

    pub(crate) fn put(
        node: Node,
        revision: String,
        check: impl Fn() -> Result<()> + Send + Sync + 'static,
    ) -> Result<Recycled> {
        node.require_child()?;
        check()?;
        let meta = node.metadata()?;
        if metadata_revision(&meta) != revision {
            return Err(Error::new("conflict", "源文件已变化，未移入回收站"));
        }
        let share = share_name_of(&node.virtual_path)?;
        let canonical = node.canonical_path();
        let name = node
            .relative
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or_else(|| Error::new("invalid_path", "文件名无效"))?
            .to_owned();
        let original_folder = canonical
            .rsplit_once('/')
            .map(|(p, _)| if p.is_empty() { format!("/{share}") } else { p.to_owned() })
            .unwrap_or_else(|| format!("/{share}"));
        let relative_str = node
            .relative
            .components()
            .map(|c| c.as_os_str().to_string_lossy().into_owned())
            .collect::<Vec<_>>()
            .join("/");
        let trash = node.root.private_dir("trash")?;
        let items_dir = ensure_subdir(&trash, "items")?;
        let meta_dir = ensure_subdir(&trash, "meta")?;
        let id = (0..16)
            .find_map(|_| {
                let candidate = trash_id().ok()?;
                if items_dir.symlink_metadata(&candidate).is_err()
                    && meta_dir.symlink_metadata(format!("{candidate}.json")).is_err()
                {
                    Some(candidate)
                } else {
                    None
                }
            })
            .ok_or_else(|| Error::new("io_error", "无法分配回收站项目标识"))?;
        let record = TrashMeta {
            id: id.clone(),
            name,
            share,
            relative: relative_str,
            original_path: canonical,
            original_folder,
            is_directory: meta.is_dir(),
            size: if meta.is_dir() { None } else { Some(meta.len()) },
            deleted_at: now_ms() as i64,
            revision: revision.clone(),
        };
        let meta_name = format!("{id}.json");
        {
            let mut file = meta_dir.open_with(
                &meta_name,
                OpenOptions::new().write(true).create_new(true),
            )?;
            file.write_all(
                &serde_json::to_vec(&record)
                    .map_err(|_| Error::new("internal", "无法序列化回收站记录"))?,
            )?;
            file.sync_all()?;
        }
        let (parent, leaf) = node.location();
        if let Err(error) = rename_noreplace(parent, leaf, &items_dir, Path::new(&id)) {
            let _ = meta_dir.remove_file(&meta_name);
            return Err(error.into());
        }
        Ok(Recycled {
            revision,
            path: node
                .root
                .host_path
                .join(format!("{}trash", crate::storage::PRIVATE_PREFIX))
                .join("items")
                .join(&id),
            pidl: id.into_bytes(),
        })
    }

    pub(crate) fn restore_to(
        recycled: &Recycled,
        node: &Node,
        destination: &Path,
        check: impl Fn() -> Result<()> + Send + Sync + 'static,
    ) -> Result<()> {
        check()?;
        let id = std::str::from_utf8(&recycled.pidl)
            .map_err(|_| Error::new("recycle_unavailable", "回收站项目标识无效"))?;
        if id.len() != 16 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(Error::new("recycle_unavailable", "回收站项目标识无效"));
        }
        let trash = node
            .root
            .trash_open()?
            .ok_or_else(|| Error::new("not_found", "回收站项目已不存在"))?;
        let items_dir = open_subdir(&trash, "items")?
            .ok_or_else(|| Error::new("not_found", "回收站项目已不存在"))?;
        let meta_dir = open_subdir(&trash, "meta")?;
        let current_meta = items_dir.symlink_metadata(id)?;
        if metadata_revision(&current_meta) != recycled.revision {
            return Err(Error::new("conflict", "回收站项目已变化，未还原"));
        }
        let captured = destination
            .file_name()
            .ok_or_else(|| Error::new("invalid_path", "还原暂存目标无效"))?;
        let stage = node.root.staging()?;
        rename_noreplace(&items_dir, Path::new(id), &stage, Path::new(captured))?;
        if let Some(meta_dir) = meta_dir {
            let _ = meta_dir.remove_file(format!("{id}.json"));
        }
        Ok(())
    }

    struct StoredEntry {
        root: Arc<Root>,
        share: String,
        relative: PathBuf,
        item: RecycleBinItem,
    }

    fn collect_entries(storage: &Storage) -> Result<(Vec<StoredEntry>, usize)> {
        let mut out = Vec::new();
        let mut total = 0usize;
        let mut seen = HashSet::new();
        let mut roots: Vec<(&String, &Arc<Root>)> = storage.roots.iter().collect();
        roots.sort_by(|a, b| a.0.cmp(b.0));
        for (share_name, root) in roots {
            let Some(trash) = root.trash_open()? else {
                continue;
            };
            let (Some(items_dir), Some(meta_dir)) =
                (open_subdir(&trash, "items")?, open_subdir(&trash, "meta")?)
            else {
                continue;
            };
            for entry in meta_dir.entries()? {
                let entry = entry?;
                let file_name = entry.file_name();
                let Some(file_name) = file_name.to_str() else {
                    continue;
                };
                if !file_name.ends_with(".json") {
                    continue;
                }
                let Some(record) = read_meta(&meta_dir, file_name) else {
                    continue;
                };
                if record.share != *share_name {
                    continue;
                }
                if items_dir.symlink_metadata(&record.id).is_err() {
                    continue;
                }
                let relative = PathBuf::from(&record.relative);
                if relative.as_os_str().is_empty()
                    || relative.is_absolute()
                    || relative
                        .components()
                        .any(|c| match c {
                            std::path::Component::Normal(s) => {
                                s.to_str().is_none_or(|name| valid_name(name).is_err())
                            }
                            _ => true,
                        })
                    || root
                        .excluded
                        .iter()
                        .any(|private| within(&relative, private) || within(private, &relative))
                {
                    continue;
                }
                if !seen.insert(record.id.clone()) {
                    continue;
                }
                total += 1;
                if out.len() >= MAX_RECYCLE_ITEMS {
                    continue;
                }
                let parts: Vec<String> = relative
                    .components()
                    .map(|c| c.as_os_str().to_string_lossy().into_owned())
                    .collect();
                let original_path = format!("/{share_name}/{}", parts.join("/"));
                let original_folder = if parts.len() == 1 {
                    format!("/{share_name}")
                } else {
                    format!("/{share_name}/{}", parts[..parts.len() - 1].join("/"))
                };
                let item_type = if record.is_directory {
                    "Folder".to_owned()
                } else {
                    Path::new(&record.name)
                        .extension()
                        .and_then(|e| e.to_str())
                        .map(|e| e.to_ascii_uppercase())
                        .unwrap_or_else(|| "File".to_owned())
                };
                out.push(StoredEntry {
                    root: root.clone(),
                    share: share_name.clone(),
                    relative,
                    item: RecycleBinItem {
                        id: record.id,
                        name: record.name,
                        original_path,
                        original_folder,
                        is_directory: record.is_directory,
                        size: record.size,
                        deleted_at: Some(record.deleted_at),
                        item_type,
                    },
                });
            }
        }
        out.sort_by(|a, b| {
            b.item
                .deleted_at
                .cmp(&a.item.deleted_at)
                .then_with(|| a.item.id.cmp(&b.item.id))
        });
        Ok((out, total))
    }

    pub(crate) fn list(storage: &Storage) -> Result<RecycleBinSnapshot> {
        let (entries, total) = collect_entries(storage)?;
        Ok(RecycleBinSnapshot {
            truncated: total > entries.len(),
            total,
            items: entries.into_iter().map(|e| e.item).collect(),
        })
    }

    pub(crate) fn restore_items(
        storage: &Storage,
        ids: Vec<String>,
        policy: RestorePolicy,
        check: impl Fn() -> Result<()> + Send + Sync + 'static,
    ) -> Result<RecycleBinOutcome> {
        validate_ids(&ids)?;
        let (entries, _) = collect_entries(storage)?;
        let by_id: HashMap<String, StoredEntry> = entries
            .into_iter()
            .map(|e| (e.item.id.clone(), e))
            .collect();
        let mut outcome = RecycleBinOutcome::default();
        for id in ids {
            check()?;
            let Some(entry) = by_id.get(&id) else {
                outcome.skipped.push(RecycleBinFailure {
                    id,
                    name: String::new(),
                    code: "missing".into(),
                    message: "项目已变化或已不在回收站中".into(),
                });
                continue;
            };
            let step = (|| -> Result<Option<String>> {
                let trash = entry
                    .root
                    .trash_open()?
                    .ok_or_else(|| Error::new("not_found", "回收站项目已不存在"))?;
                let items_dir = open_subdir(&trash, "items")?
                    .ok_or_else(|| Error::new("not_found", "回收站项目已不存在"))?;
                let meta_dir = open_subdir(&trash, "meta")?;
                let relative_parent = entry.relative.parent().unwrap_or(Path::new(""));
                let parent_dir = entry.root.ensure_parent_dir(relative_parent)?;
                let leaf_name = match policy {
                    RestorePolicy::Skip => {
                        if parent_dir.symlink_metadata(&entry.item.name).is_ok() {
                            return Ok(None);
                        }
                        entry.item.name.clone()
                    }
                    RestorePolicy::KeepBoth => {
                        unique_name(&parent_dir, &entry.item.name, entry.item.is_directory)?
                    }
                };
                rename_noreplace(
                    &items_dir,
                    Path::new(&entry.item.id),
                    &parent_dir,
                    Path::new(&leaf_name),
                )?;
                if let Some(meta_dir) = meta_dir {
                    let _ = meta_dir.remove_file(format!("{}.json", entry.item.id));
                }
                let destination = if entry.item.original_folder == format!("/{}", entry.share) {
                    format!("/{}/{}", entry.share, leaf_name)
                } else {
                    format!("{}/{}", entry.item.original_folder, leaf_name)
                };
                Ok(Some(destination))
            })();
            match step {
                Ok(Some(destination)) => outcome.completed.push(RecycleBinCompleted {
                    id,
                    name: entry.item.name.clone(),
                    destination: Some(destination),
                }),
                Ok(None) => outcome.skipped.push(RecycleBinFailure {
                    id,
                    name: entry.item.name.clone(),
                    code: "conflict".into(),
                    message: entry.item.original_path.clone(),
                }),
                Err(error) => outcome.failed.push(RecycleBinFailure {
                    id,
                    name: entry.item.name.clone(),
                    code: error.code.into(),
                    message: error.message,
                }),
            }
        }
        Ok(outcome)
    }

    pub(crate) fn delete_items(
        storage: &Storage,
        ids: Vec<String>,
        check: impl Fn() -> Result<()> + Send + Sync + 'static,
    ) -> Result<RecycleBinOutcome> {
        validate_ids(&ids)?;
        let (entries, _) = collect_entries(storage)?;
        let by_id: HashMap<String, StoredEntry> = entries
            .into_iter()
            .map(|e| (e.item.id.clone(), e))
            .collect();
        let mut outcome = RecycleBinOutcome::default();
        for id in ids {
            check()?;
            let Some(entry) = by_id.get(&id) else {
                outcome.skipped.push(RecycleBinFailure {
                    id,
                    name: String::new(),
                    code: "missing".into(),
                    message: "项目已变化或已不在回收站中".into(),
                });
                continue;
            };
            let step = (|| -> Result<()> {
                let trash = entry
                    .root
                    .trash_open()?
                    .ok_or_else(|| Error::new("not_found", "回收站项目已不存在"))?;
                let items_dir = open_subdir(&trash, "items")?
                    .ok_or_else(|| Error::new("not_found", "回收站项目已不存在"))?;
                let meta_dir = open_subdir(&trash, "meta")?;
                remove_tree_nofollow(&items_dir, Path::new(&entry.item.id), 0, &check)?;
                if let Some(meta_dir) = meta_dir {
                    let _ = meta_dir.remove_file(format!("{}.json", entry.item.id));
                }
                Ok(())
            })();
            match step {
                Ok(()) => outcome.completed.push(RecycleBinCompleted {
                    id,
                    name: entry.item.name.clone(),
                    destination: None,
                }),
                Err(error) => outcome.failed.push(RecycleBinFailure {
                    id,
                    name: entry.item.name.clone(),
                    code: error.code.into(),
                    message: error.message,
                }),
            }
        }
        Ok(outcome)
    }
}

#[cfg(not(windows))]
pub(crate) use portable_bin::{delete_items, list, put, restore_items, restore_to};

#[cfg(windows)]
pub(crate) use windows_bin::{delete_items, list, put, restore_items, restore_to};

#[cfg(windows)]
mod windows_bin {
    use super::*;
    use cap_fs_ext::{FollowSymlinks, MetadataExt, OpenOptionsFollowExt};
    use cap_std::fs::{OpenOptions, OpenOptionsExt};
    use std::{
        fs::File,
        hash::{BuildHasher, Hash, Hasher},
        os::windows::fs::{MetadataExt as _, OpenOptionsExt as _},
        sync::{Arc, LazyLock, Mutex},
    };
    use windows::{
        Win32::{
            Foundation::{E_ABORT, RPC_E_CHANGED_MODE},
            System::{
                Com::{
                    CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance,
                    CoInitializeEx, CoTaskMemFree, CoUninitialize,
                },
                Variant::{VARIANT, VT_BSTR},
            },
            UI::Shell::*,
        },
        core::{BSTR, HRESULT, HSTRING, Interface, PCWSTR, Ref, implement},
    };
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
        FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
    };

    static HASHER: LazyLock<std::collections::hash_map::RandomState> =
        LazyLock::new(Default::default);
    static BIN_MUTATION: Mutex<()> = Mutex::new(());

    fn sta<T: Send + 'static>(work: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
        std::thread::Builder::new()
            .name("RHFiles-Service-Recycle".into())
            .spawn(move || {
                let apartment = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
                if apartment.is_err() && apartment != RPC_E_CHANGED_MODE {
                    return Err(failure(windows::core::Error::from_hresult(apartment)));
                }
                struct Guard(bool);
                impl Drop for Guard {
                    fn drop(&mut self) {
                        if self.0 {
                            unsafe { CoUninitialize() };
                        }
                    }
                }
                let _guard = Guard(apartment.is_ok());
                work()
            })
            .map_err(|_| Error::new("internal", "无法启动回收站工作线程"))?
            .join()
            .map_err(|_| Error::new("internal", "回收站工作线程异常退出"))?
    }

    fn failure(error: windows::core::Error) -> Error {
        Error::new(
            "recycle_unavailable",
            format!(
                "Windows 未完成回收站操作（0x{:08X}），请检查目标电脑的回收站和权限",
                error.code().0 as u32
            ),
        )
    }

    fn string_property(item: &FolderItem2, name: &str) -> String {
        unsafe { item.ExtendedProperty(&BSTR::from(name)) }
            .ok()
            .and_then(|v| {
                if v.vt() == VT_BSTR {
                    Some(unsafe { v.Anonymous.Anonymous.Anonymous.bstrVal.to_string() })
                } else {
                    None
                }
            })
            .unwrap_or_default()
    }

    fn shell_name(item: &IShellItem) -> Option<String> {
        unsafe {
            let value = item.GetDisplayName(SIGDN_FILESYSPATH).ok()?;
            let result = value.to_string().ok();
            CoTaskMemFree(Some(value.0.cast()));
            result
        }
    }

    // The Shell requires an absolute path. Pin every parent against rename,
    // reject reparse points, and verify it still names the configured capability.
    fn pin_parents(node: &Node) -> Result<Vec<File>> {
        use std::os::windows::fs::OpenOptionsExt as _;
        let path = node.root.host_path.join(&node.relative);
        let mut guards = Vec::new();
        for parent in path
            .parent()
            .unwrap()
            .ancestors()
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
        {
            if !parent.is_absolute() {
                continue;
            }
            let file = std::fs::OpenOptions::new()
                .access_mode(FILE_READ_ATTRIBUTES)
                .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
                .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
                .open(parent)?;
            if file.metadata()?.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                return Err(Error::new("forbidden", "回收站操作不能经过重解析点"));
            }
            if parent == node.root.host_path {
                let pinned = cap_std::fs::Metadata::from_file(&file)?;
                let configured = node.root.dir.dir_metadata()?;
                if pinned.dev() != configured.dev() || pinned.ino() != configured.ino() {
                    return Err(Error::new("conflict", "共享位置已变化，文件已保留"));
                }
            }
            guards.push(file);
        }
        Ok(guards)
    }

    fn capture(item: &IShellItem) -> Result<Recycled> {
        unsafe {
            let text = item.GetDisplayName(SIGDN_FILESYSPATH).map_err(failure)?;
            let path = text
                .to_string()
                .map(PathBuf::from)
                .map_err(|_| Error::new("invalid_path", "回收站路径编码无效"));
            CoTaskMemFree(Some(text.0.cast()));
            let path = path?;
            let file = std::fs::OpenOptions::new()
                .access_mode(FILE_READ_ATTRIBUTES)
                .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
                .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
                .open(&path)?;
            let revision = crate::connection::file_revision(&file)
                .map_err(|_| Error::new("io_error", "无法核对回收站项目身份"))?;
            let id = SHGetIDListFromObject(item).map_err(failure)?;
            let size = ILGetSize(Some(id)) as usize;
            let pidl = if (2..=65536).contains(&size) {
                Some(std::slice::from_raw_parts(id.cast::<u8>(), size).to_vec())
            } else {
                None
            };
            CoTaskMemFree(Some(id.cast()));
            Ok(Recycled {
                revision,
                path,
                pidl: pidl
                    .ok_or_else(|| Error::new("recycle_unavailable", "回收站项目标识无效"))?,
            })
        }
    }

    type Receipt = Arc<Mutex<Option<Result<Recycled>>>>;
    #[implement(IFileOperationProgressSink)]
    struct Observer {
        check: Box<dyn Fn() -> Result<()> + Send + Sync>,
        receipt: Receipt,
        restoring: bool,
    }
    impl IFileOperationProgressSink_Impl for Observer_Impl {
        fn PreDeleteItem(&self, flags: u32, _: Ref<'_, IShellItem>) -> windows::core::Result<()> {
            let result = if flags & TSF_DELETE_RECYCLE_IF_POSSIBLE.0 as u32 == 0 {
                Err(Error::new(
                    "recycle_unavailable",
                    "目标电脑无法回收此项目，文件已保留",
                ))
            } else {
                (self.check)()
            };
            if let Err(error) = result {
                *self.receipt.lock().unwrap() = Some(Err(error));
                return Err(E_ABORT.into());
            }
            Ok(())
        }
        fn PostDeleteItem(
            &self,
            _: u32,
            _: Ref<'_, IShellItem>,
            result: HRESULT,
            item: Ref<'_, IShellItem>,
        ) -> windows::core::Result<()> {
            let mut receipt = self.receipt.lock().unwrap();
            if receipt.is_none() {
                *receipt = Some(result.ok().map_err(failure).and_then(|_| {
                    if let Some(item) = item.as_ref() {
                        capture(item)
                    } else {
                        Err(Error::new(
                            "recycle_unavailable",
                            "Windows 未返回回收站项目，请在目标电脑检查操作结果",
                        ))
                    }
                }));
            }
            Ok(())
        }
        fn StartOperations(&self) -> windows::core::Result<()> {
            Ok(())
        }
        fn FinishOperations(&self, _: HRESULT) -> windows::core::Result<()> {
            Ok(())
        }
        fn PreRenameItem(
            &self,
            _: u32,
            _: Ref<'_, IShellItem>,
            _: &PCWSTR,
        ) -> windows::core::Result<()> {
            Ok(())
        }
        fn PostRenameItem(
            &self,
            _: u32,
            _: Ref<'_, IShellItem>,
            _: &PCWSTR,
            _: HRESULT,
            _: Ref<'_, IShellItem>,
        ) -> windows::core::Result<()> {
            Ok(())
        }
        fn PreMoveItem(
            &self,
            _: u32,
            _: Ref<'_, IShellItem>,
            _: Ref<'_, IShellItem>,
            _: &PCWSTR,
        ) -> windows::core::Result<()> {
            (self.check)().map_err(|_| E_ABORT.into())
        }
        fn PostMoveItem(
            &self,
            _: u32,
            _: Ref<'_, IShellItem>,
            _: Ref<'_, IShellItem>,
            _: &PCWSTR,
            result: HRESULT,
            item: Ref<'_, IShellItem>,
        ) -> windows::core::Result<()> {
            if self.restoring {
                *self.receipt.lock().unwrap() = Some(result.ok().map_err(failure).and_then(|_| {
                    item.as_ref()
                        .ok_or_else(|| Error::new("recycle_unavailable", "Windows 未确认还原项目"))
                        .and_then(capture)
                }));
            }
            Ok(())
        }
        fn PreCopyItem(
            &self,
            _: u32,
            _: Ref<'_, IShellItem>,
            _: Ref<'_, IShellItem>,
            _: &PCWSTR,
        ) -> windows::core::Result<()> {
            Ok(())
        }
        fn PostCopyItem(
            &self,
            _: u32,
            _: Ref<'_, IShellItem>,
            _: Ref<'_, IShellItem>,
            _: &PCWSTR,
            _: HRESULT,
            _: Ref<'_, IShellItem>,
        ) -> windows::core::Result<()> {
            Ok(())
        }
        fn PreNewItem(
            &self,
            _: u32,
            _: Ref<'_, IShellItem>,
            _: &PCWSTR,
        ) -> windows::core::Result<()> {
            Ok(())
        }
        fn PostNewItem(
            &self,
            _: u32,
            _: Ref<'_, IShellItem>,
            _: &PCWSTR,
            _: &PCWSTR,
            _: u32,
            _: HRESULT,
            _: Ref<'_, IShellItem>,
        ) -> windows::core::Result<()> {
            Ok(())
        }
        fn UpdateProgress(&self, _: u32, _: u32) -> windows::core::Result<()> {
            Ok(())
        }
        fn ResetTimer(&self) -> windows::core::Result<()> {
            Ok(())
        }
        fn PauseTimer(&self) -> windows::core::Result<()> {
            Ok(())
        }
        fn ResumeTimer(&self) -> windows::core::Result<()> {
            Ok(())
        }
    }

    type BinReceipt = Arc<Mutex<Option<Result<Option<String>>>>>;
    #[implement(IFileOperationProgressSink)]
    struct BinObserver {
        check: Arc<dyn Fn() -> Result<()> + Send + Sync>,
        receipt: BinReceipt,
    }
    impl BinObserver_Impl {
        fn record(&self, result: HRESULT, item: Ref<'_, IShellItem>) {
            if let Ok(mut slot) = self.receipt.lock() {
                *slot = Some(
                    result
                        .ok()
                        .map(|_| item.as_ref().and_then(shell_name))
                        .map_err(failure),
                );
            }
        }
        fn authorize(&self) -> windows::core::Result<()> {
            if let Err(error) = (self.check)() {
                if let Ok(mut slot) = self.receipt.lock() {
                    *slot = Some(Err(error));
                }
                return Err(E_ABORT.into());
            }
            Ok(())
        }
    }
    impl IFileOperationProgressSink_Impl for BinObserver_Impl {
        fn StartOperations(&self) -> windows::core::Result<()> {
            self.authorize()
        }
        fn FinishOperations(&self, _: HRESULT) -> windows::core::Result<()> {
            Ok(())
        }
        fn PreRenameItem(
            &self,
            _: u32,
            _: Ref<'_, IShellItem>,
            _: &PCWSTR,
        ) -> windows::core::Result<()> {
            Ok(())
        }
        fn PostRenameItem(
            &self,
            _: u32,
            _: Ref<'_, IShellItem>,
            _: &PCWSTR,
            _: HRESULT,
            _: Ref<'_, IShellItem>,
        ) -> windows::core::Result<()> {
            Ok(())
        }
        fn PreMoveItem(
            &self,
            _: u32,
            _: Ref<'_, IShellItem>,
            _: Ref<'_, IShellItem>,
            _: &PCWSTR,
        ) -> windows::core::Result<()> {
            self.authorize()
        }
        fn PostMoveItem(
            &self,
            _: u32,
            _: Ref<'_, IShellItem>,
            _: Ref<'_, IShellItem>,
            _: &PCWSTR,
            result: HRESULT,
            item: Ref<'_, IShellItem>,
        ) -> windows::core::Result<()> {
            self.record(result, item);
            Ok(())
        }
        fn PreCopyItem(
            &self,
            _: u32,
            _: Ref<'_, IShellItem>,
            _: Ref<'_, IShellItem>,
            _: &PCWSTR,
        ) -> windows::core::Result<()> {
            Ok(())
        }
        fn PostCopyItem(
            &self,
            _: u32,
            _: Ref<'_, IShellItem>,
            _: Ref<'_, IShellItem>,
            _: &PCWSTR,
            _: HRESULT,
            _: Ref<'_, IShellItem>,
        ) -> windows::core::Result<()> {
            Ok(())
        }
        fn PreDeleteItem(&self, _: u32, _: Ref<'_, IShellItem>) -> windows::core::Result<()> {
            self.authorize()
        }
        fn PostDeleteItem(
            &self,
            _: u32,
            _: Ref<'_, IShellItem>,
            result: HRESULT,
            item: Ref<'_, IShellItem>,
        ) -> windows::core::Result<()> {
            self.record(result, item);
            Ok(())
        }
        fn PreNewItem(
            &self,
            _: u32,
            _: Ref<'_, IShellItem>,
            _: &PCWSTR,
        ) -> windows::core::Result<()> {
            Ok(())
        }
        fn PostNewItem(
            &self,
            _: u32,
            _: Ref<'_, IShellItem>,
            _: &PCWSTR,
            _: &PCWSTR,
            _: u32,
            _: HRESULT,
            _: Ref<'_, IShellItem>,
        ) -> windows::core::Result<()> {
            Ok(())
        }
        fn UpdateProgress(&self, _: u32, _: u32) -> windows::core::Result<()> {
            Ok(())
        }
        fn ResetTimer(&self) -> windows::core::Result<()> {
            Ok(())
        }
        fn PauseTimer(&self) -> windows::core::Result<()> {
            Ok(())
        }
        fn ResumeTimer(&self) -> windows::core::Result<()> {
            Ok(())
        }
    }

    struct ShellEntry {
        item: RecycleBinItem,
        source: String,
        host_original: PathBuf,
        host_folder: PathBuf,
        share: String,
        root: Arc<Root>,
        relative: PathBuf,
        shell_item: IShellItem,
    }

    fn scoped_entries(storage: &Storage) -> Result<(Vec<ShellEntry>, usize, bool)> {
        let shell: IShellDispatch =
            unsafe { CoCreateInstance(&Shell, None, CLSCTX_INPROC_SERVER) }.map_err(failure)?;
        let bin = unsafe { shell.NameSpace(&VARIANT::from(10_i32)) }.map_err(failure)?;
        let collection = unsafe { bin.Items() }.map_err(failure)?;
        let raw_count = unsafe { collection.Count() }.map_err(failure)?.max(0) as usize;
        let scan_limit = raw_count.min(MAX_RECYCLE_ITEMS * 2);
        let mut out = Vec::new();
        let mut ids = HashSet::new();
        let mut matched_total = 0usize;
        let mut truncated = raw_count > scan_limit;
        for index in 0..scan_limit {
            let item = unsafe { collection.Item(&VARIANT::from(index as i32)) }.map_err(failure)?;
            let item2: FolderItem2 = item.cast().map_err(failure)?;
            let source = unsafe { item.Path() }.map_err(failure)?.to_string();
            let folder = string_property(&item2, "System.Recycle.DeletedFrom");
            let name = string_property(&item2, "System.FileName");
            let name = if name.is_empty() {
                unsafe { item.Name() }.map_err(failure)?.to_string()
            } else {
                name
            };
            let mut components = Path::new(&name).components();
            if folder.is_empty()
                || !Path::new(&folder).is_absolute()
                || !matches!(components.next(), Some(std::path::Component::Normal(_)))
                || components.next().is_some()
            {
                continue;
            }
            let host_original = Path::new(&folder).join(&name);
            let Some((share, root, relative, virtual_path, virtual_folder)) =
                storage.map_host_to_share(&host_original)
            else {
                // Strictly filter out items outside shared roots or inside excluded dirs.
                continue;
            };
            matched_total += 1;
            if out.len() >= MAX_RECYCLE_ITEMS {
                truncated = true;
                continue;
            }
            let size = unsafe { item2.ExtendedProperty(&BSTR::from("System.Size")) }
                .ok()
                .and_then(|v| u64::try_from(&v).ok());
            let pidl = unsafe { SHGetIDListFromObject(&item) }.map_err(failure)?;
            let shell_result: windows::core::Result<IShellItem2> =
                unsafe { SHCreateItemFromIDList(pidl) };
            unsafe { CoTaskMemFree(Some(pidl.cast())) };
            let shell_item = shell_result.map_err(failure)?;
            let mut key = windows::Win32::Foundation::PROPERTYKEY::default();
            let deleted_at = unsafe {
                PropertiesSystem::PSGetPropertyKeyFromName(
                    windows::core::w!("System.Recycle.DateDeleted"),
                    &mut key,
                )
            }
            .ok()
            .and_then(|_| unsafe { shell_item.GetFileTime(&key) }.ok())
            .map(|time| (((time.dwHighDateTime as u64) << 32) | time.dwLowDateTime as u64) / 10000)
            .filter(|time| *time > 0)
            .map(|time| time as i64 - 11_644_473_600_000);
            let mut hash = HASHER.build_hasher();
            (&source, &host_original, deleted_at, size).hash(&mut hash);
            let id = format!("{:016x}", hash.finish());
            if !ids.insert(id.clone()) {
                return Err(Error::new(
                    "conflict",
                    "回收站项目标识冲突，请刷新后重试",
                ));
            }
            let is_directory = unsafe { item.IsFolder() }.map_err(failure)?.as_bool();
            let item_type = string_property(&item2, "System.ItemTypeText");
            out.push(ShellEntry {
                source,
                host_original,
                host_folder: PathBuf::from(&folder),
                share,
                root,
                relative,
                shell_item: shell_item.cast().map_err(failure)?,
                item: RecycleBinItem {
                    id,
                    name,
                    original_path: virtual_path,
                    original_folder: virtual_folder,
                    is_directory,
                    size,
                    deleted_at,
                    item_type,
                },
            });
        }
        Ok((out, matched_total, truncated))
    }

    pub(crate) fn list(storage: &Storage) -> Result<RecycleBinSnapshot> {
        // Clone only the Arc<Root> map into the STA thread; Storage stays untouched.
        let roots = storage.roots.clone();
        sta(move || {
            let view = Storage::view_only(roots);
            let (entries, total, truncated) = scoped_entries(&view)?;
            Ok(RecycleBinSnapshot {
                truncated: truncated || total > entries.len(),
                total,
                items: entries.into_iter().map(|e| e.item).collect(),
            })
        })
    }

    fn operate_bin_entry(
        entry: &ShellEntry,
        restore: bool,
        check: Arc<dyn Fn() -> Result<()> + Send + Sync>,
    ) -> Result<Option<String>> {
        if restore {
            // Create any missing parent folders safely inside the share root without
            // following symlinks or reparse points.
            let relative_parent = entry.relative.parent().unwrap_or(Path::new(""));
            let _parent_dir = entry.root.ensure_parent_dir(relative_parent)?;
        }
        unsafe {
            let operation: IFileOperation =
                CoCreateInstance(&FileOperation, None, CLSCTX_INPROC_SERVER).map_err(failure)?;
            operation
                .SetOperationFlags(FILEOPERATION_FLAGS(
                    FOF_SILENT.0
                        | FOF_NOCONFIRMATION.0
                        | FOF_NOERRORUI.0
                        | FOF_NOCONFIRMMKDIR.0
                        | FOFX_EARLYFAILURE.0
                        | if restore { FOF_RENAMEONCOLLISION.0 } else { 0 },
                ))
                .map_err(failure)?;
            let receipt: BinReceipt = Arc::new(Mutex::new(None));
            let observer: IFileOperationProgressSink = BinObserver {
                check,
                receipt: receipt.clone(),
            }
            .into();
            if restore {
                let folder_text = entry.host_folder.to_string_lossy();
                let folder_text = folder_text.strip_prefix("\\\\?\\").unwrap_or(&folder_text);
                let parent: IShellItem =
                    SHCreateItemFromParsingName(&HSTRING::from(folder_text), None)
                        .map_err(failure)?;
                operation
                    .MoveItem(
                        &entry.shell_item,
                        &parent,
                        &HSTRING::from(entry.item.name.as_str()),
                        &observer,
                    )
                    .map_err(failure)?;
            } else {
                operation
                    .DeleteItem(&entry.shell_item, &observer)
                    .map_err(failure)?;
            }
            let performed = operation.PerformOperations();
            let outcome = receipt.lock().unwrap().take();
            if let Some(Err(error)) = outcome {
                return Err(error);
            }
            performed.map_err(failure)?;
            if operation
                .GetAnyOperationsAborted()
                .map_err(failure)?
                .as_bool()
            {
                return Err(Error::new("recycle_unavailable", "Windows 回收站操作已中止"));
            }
            if std::fs::symlink_metadata(&entry.source).is_ok() {
                return Err(Error::new(
                    "recycle_unavailable",
                    "Windows 未完成回收站操作，项目仍保留在回收站中",
                ));
            }
            let host_destination = outcome
                .ok_or_else(|| Error::new("recycle_unavailable", "Windows 未确认回收站操作结果"))??;
            if restore {
                let mapped = host_destination
                    .as_deref()
                    .and_then(|p| entry.root.map_host_path(&entry.share, Path::new(p)))
                    .map(|(_, virtual_path, _)| virtual_path);
                Ok(mapped.or_else(|| Some(entry.item.original_path.clone())))
            } else {
                Ok(None)
            }
        }
    }

    pub(crate) fn restore_items(
        storage: &Storage,
        ids: Vec<String>,
        policy: RestorePolicy,
        check: impl Fn() -> Result<()> + Send + Sync + 'static,
    ) -> Result<RecycleBinOutcome> {
        validate_ids(&ids)?;
        let roots = storage.roots.clone();
        let check: Arc<dyn Fn() -> Result<()> + Send + Sync> = Arc::new(check);
        sta(move || {
            let _serial = BIN_MUTATION.lock().unwrap();
            let view = Storage::view_only(roots);
            let (entries, _, _) = scoped_entries(&view)?;
            let by_id: HashMap<String, ShellEntry> = entries
                .into_iter()
                .map(|e| (e.item.id.clone(), e))
                .collect();
            let mut outcome = RecycleBinOutcome::default();
            for id in ids {
                check()?;
                let Some(entry) = by_id.get(&id) else {
                    outcome.skipped.push(RecycleBinFailure {
                        id,
                        name: String::new(),
                        code: "missing".into(),
                        message: "项目已变化或已不在回收站中".into(),
                    });
                    continue;
                };
                if policy == RestorePolicy::Skip
                    && std::fs::symlink_metadata(&entry.host_original).is_ok()
                {
                    outcome.skipped.push(RecycleBinFailure {
                        id,
                        name: entry.item.name.clone(),
                        code: "conflict".into(),
                        message: entry.item.original_path.clone(),
                    });
                    continue;
                }
                match operate_bin_entry(entry, true, check.clone()) {
                    Ok(destination) => outcome.completed.push(RecycleBinCompleted {
                        id,
                        name: entry.item.name.clone(),
                        destination,
                    }),
                    Err(error) => outcome.failed.push(RecycleBinFailure {
                        id,
                        name: entry.item.name.clone(),
                        code: error.code.into(),
                        message: error.message,
                    }),
                }
            }
            Ok(outcome)
        })
    }

    pub(crate) fn delete_items(
        storage: &Storage,
        ids: Vec<String>,
        check: impl Fn() -> Result<()> + Send + Sync + 'static,
    ) -> Result<RecycleBinOutcome> {
        validate_ids(&ids)?;
        let roots = storage.roots.clone();
        let check: Arc<dyn Fn() -> Result<()> + Send + Sync> = Arc::new(check);
        sta(move || {
            let _serial = BIN_MUTATION.lock().unwrap();
            let view = Storage::view_only(roots);
            let (entries, _, _) = scoped_entries(&view)?;
            let by_id: HashMap<String, ShellEntry> = entries
                .into_iter()
                .map(|e| (e.item.id.clone(), e))
                .collect();
            let mut outcome = RecycleBinOutcome::default();
            for id in ids {
                check()?;
                let Some(entry) = by_id.get(&id) else {
                    outcome.skipped.push(RecycleBinFailure {
                        id,
                        name: String::new(),
                        code: "missing".into(),
                        message: "项目已变化或已不在回收站中".into(),
                    });
                    continue;
                };
                match operate_bin_entry(entry, false, check.clone()) {
                    Ok(_) => outcome.completed.push(RecycleBinCompleted {
                        id,
                        name: entry.item.name.clone(),
                        destination: None,
                    }),
                    Err(error) => outcome.failed.push(RecycleBinFailure {
                        id,
                        name: entry.item.name.clone(),
                        code: error.code.into(),
                        message: error.message,
                    }),
                }
            }
            Ok(outcome)
        })
    }

    pub(crate) fn put(
        node: Node,
        revision: String,
        check: impl Fn() -> Result<()> + Send + Sync + 'static,
    ) -> Result<Recycled> {
        let _parents = pin_parents(&node)?;
        let mut options = OpenOptions::new();
        options
            .access_mode(FILE_READ_ATTRIBUTES)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_DELETE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .follow(FollowSymlinks::No);
        let source = node.root.dir.open_with(&node.relative, &options)?;
        let path = node.root.host_path.join(&node.relative);
        let validate = move || {
            check()?;
            if metadata_revision(&source.metadata()?) != revision
                || node.stat()?.revision != revision
            {
                return Err(Error::new("conflict", "源文件已变化，未移入回收站"));
            }
            Ok(())
        };
        validate()?;
        // Keep the original path so Windows records the original name and parent.
        let text = path
            .to_str()
            .ok_or_else(|| Error::new("invalid_path", "路径编码无效"))?;
        let text = text.strip_prefix("\\\\?\\").unwrap_or(text);
        let apartment = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        if apartment.is_err() && apartment != RPC_E_CHANGED_MODE {
            return Err(failure(windows::core::Error::from_hresult(apartment)));
        }
        let result = (|| unsafe {
            let operation: IFileOperation =
                CoCreateInstance(&FileOperation, None, CLSCTX_INPROC_SERVER).map_err(failure)?;
            operation
                .SetOperationFlags(FILEOPERATION_FLAGS(
                    FOF_SILENT.0
                        | FOF_NOCONFIRMATION.0
                        | FOF_NOERRORUI.0
                        | FOFX_RECYCLEONDELETE.0
                        | FOFX_EARLYFAILURE.0,
                ))
                .map_err(failure)?;
            let item: IShellItem =
                SHCreateItemFromParsingName(&HSTRING::from(text), None).map_err(failure)?;
            let receipt: Receipt = Arc::new(Mutex::new(None));
            let observer: IFileOperationProgressSink = Observer {
                check: Box::new(validate),
                receipt: receipt.clone(),
                restoring: false,
            }
            .into();
            operation.DeleteItem(&item, &observer).map_err(failure)?;
            let performed = operation.PerformOperations();
            let recycled = if let Some(outcome) = receipt.lock().unwrap().take() {
                outcome?
            } else {
                return Err(Error::new(
                    "recycle_unavailable",
                    "Windows 未确认回收站操作，请在目标电脑检查操作结果",
                ));
            };
            performed.map_err(failure)?;
            if operation
                .GetAnyOperationsAborted()
                .map_err(failure)?
                .as_bool()
            {
                return Err(Error::new(
                    "recycle_unavailable",
                    "移入回收站已中止，请检查目标电脑的回收站",
                ));
            }
            Ok(recycled)
        })();
        if apartment.is_ok() {
            unsafe { CoUninitialize() };
        }
        result
    }

    pub(crate) fn restore_to(
        recycled: &Recycled,
        node: &Node,
        destination: &Path,
        check: impl Fn() -> Result<()> + Send + Sync + 'static,
    ) -> Result<()> {
        let _parents = pin_parents(node)?;
        use std::os::windows::fs::OpenOptionsExt as _;
        let source = std::fs::OpenOptions::new()
            .access_mode(FILE_READ_ATTRIBUTES)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_DELETE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(&recycled.path)?;
        let revision = recycled.revision.clone();
        let validate = move || {
            check()?;
            if crate::connection::file_revision(&source)
                .map_err(|_| Error::new("io_error", "无法核对回收站项目"))?
                != revision
            {
                return Err(Error::new("conflict", "回收站项目已变化，未还原"));
            }
            Ok(())
        };
        validate()?;
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED)
                .ok()
                .map_err(failure)?;
        }
        struct Apartment;
        impl Drop for Apartment {
            fn drop(&mut self) {
                unsafe { CoUninitialize() };
            }
        }
        let _apartment = Apartment;
        unsafe {
            let item: IShellItem =
                SHCreateItemFromIDList(recycled.pidl.as_ptr().cast()).map_err(failure)?;
            let parent: IShellItem = SHCreateItemFromParsingName(
                &HSTRING::from(
                    destination
                        .parent()
                        .unwrap()
                        .to_string_lossy()
                        .trim_start_matches("\\\\?\\"),
                ),
                None,
            )
            .map_err(failure)?;
            let operation: IFileOperation =
                CoCreateInstance(&FileOperation, None, CLSCTX_INPROC_SERVER).map_err(failure)?;
            operation
                .SetOperationFlags(FILEOPERATION_FLAGS(
                    FOF_SILENT.0
                        | FOF_NOCONFIRMATION.0
                        | FOF_NOERRORUI.0
                        | FOF_RENAMEONCOLLISION.0
                        | FOFX_EARLYFAILURE.0,
                ))
                .map_err(failure)?;
            let receipt: Receipt = Arc::new(Mutex::new(None));
            let observer: IFileOperationProgressSink = Observer {
                check: Box::new(validate),
                receipt: receipt.clone(),
                restoring: true,
            }
            .into();
            operation
                .MoveItem(
                    &item,
                    &parent,
                    &HSTRING::from(destination.file_name().unwrap().to_string_lossy().as_ref()),
                    &observer,
                )
                .map_err(failure)?;
            operation.PerformOperations().map_err(failure)?;
            let restored = receipt
                .lock()
                .unwrap()
                .take()
                .ok_or_else(|| Error::new("recycle_unavailable", "Windows 未确认还原操作"))??;
            // Canonicalizing a recycled symlink would resolve its target, and
            // a relative link can be dangling while it is in private staging.
            let restored_path = restored.path.to_string_lossy();
            let expected_path = destination.to_string_lossy();
            if !restored_path
                .trim_start_matches("\\\\?\\")
                .eq_ignore_ascii_case(expected_path.trim_start_matches("\\\\?\\"))
                || operation
                    .GetAnyOperationsAborted()
                    .map_err(failure)?
                    .as_bool()
            {
                return Err(Error::new(
                    "recovery_required",
                    "回收站还原未完成，数据保留在共享私有暂存区",
                ));
            }
            Ok(())
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn shell_cannot_fall_back_to_permanent_deletion() {
            let receipt: Receipt = Arc::new(Mutex::new(None));
            let observer: IFileOperationProgressSink = Observer {
                check: Box::new(|| panic!("A non-recyclable operation must be rejected first")),
                receipt: receipt.clone(),
                restoring: false,
            }
            .into();
            let result = unsafe { observer.PreDeleteItem(0, None::<&IShellItem>) };
            assert_eq!(result.unwrap_err().code(), E_ABORT);
            assert_eq!(
                receipt.lock().unwrap().take().unwrap().unwrap_err().code,
                "recycle_unavailable"
            );
        }
    }
}

#[cfg(test)]
mod portable_and_plan_tests {
    use super::*;

    fn make_storage() -> (tempfile::TempDir, PathBuf, Storage) {
        let temp = tempfile::tempdir().unwrap();
        let base = temp.path().canonicalize().unwrap();
        let share = base.join("files");
        let data = base.join("data");
        std::fs::create_dir(&share).unwrap();
        std::fs::create_dir(&data).unwrap();
        let storage = Storage::protected(
            &[ShareConfig {
                name: "Files".into(),
                path: share.clone(),
            }],
            &data,
            &[],
        )
        .unwrap();
        (temp, share, storage)
    }

    #[test]
    fn portable_trash_recycles_lists_restores_and_purges_trees_without_following_links() {
        let (_temp, share, storage) = make_storage();
        let folder = share.join("project");
        std::fs::create_dir_all(folder.join("sub")).unwrap();
        std::fs::write(folder.join("sub/a.txt"), b"hello").unwrap();
        let keep = share.join("outside-keep.txt");
        std::fs::write(&keep, b"must survive").unwrap();
        #[cfg(windows)]
        let _ = std::os::windows::fs::symlink_file(&keep, folder.join("link.txt"));
        #[cfg(unix)]
        let _ = std::os::unix::fs::symlink(&keep, folder.join("link.txt"));

        let node = storage.node("/Files/project").unwrap();
        let rev = node.stat().unwrap().revision;
        let _recycled = portable_bin::put(node, rev, || Ok(())).unwrap();
        assert!(!folder.exists());
        // Private trash directory must stay invisible in normal listings.
        assert!(storage.list("/Files").unwrap().iter().all(|e| e.name != ".rhfiles-service-trash"));

        let snap = portable_bin::list(&storage).unwrap();
        assert_eq!(snap.total, 1);
        assert!(!snap.truncated);
        let item = &snap.items[0];
        assert_eq!(item.name, "project");
        assert_eq!(item.original_path, "/Files/project");
        assert_eq!(item.original_folder, "/Files");
        assert!(item.is_directory);

        // Conflict with Skip preserves existing folder.
        std::fs::create_dir(&folder).unwrap();
        std::fs::write(folder.join("new.txt"), b"new").unwrap();
        let skipped = portable_bin::restore_items(
            &storage,
            vec![item.id.clone()],
            RestorePolicy::Skip,
            || Ok(()),
        )
        .unwrap();
        assert_eq!(skipped.skipped.len(), 1);
        assert_eq!(skipped.skipped[0].code, "conflict");

        // KeepBoth restores alongside existing folder without overwriting.
        let restored = portable_bin::restore_items(
            &storage,
            vec![item.id.clone()],
            RestorePolicy::KeepBoth,
            || Ok(()),
        )
        .unwrap();
        assert_eq!(restored.completed.len(), 1);
        assert_eq!(
            restored.completed[0].destination.as_deref(),
            Some("/Files/project (1)")
        );
        assert_eq!(
            std::fs::read(share.join("project (1)/sub/a.txt")).unwrap(),
            b"hello"
        );
        assert_eq!(std::fs::read(folder.join("new.txt")).unwrap(), b"new");
        assert_eq!(portable_bin::list(&storage).unwrap().total, 0);

        // Recycle again and permanently delete from trash: target of inner symlink survives!
        let node2 = storage.node("/Files/project (1)").unwrap();
        let rev2 = node2.stat().unwrap().revision;
        portable_bin::put(node2, rev2, || Ok(())).unwrap();
        let snap2 = portable_bin::list(&storage).unwrap();
        assert_eq!(snap2.total, 1);
        let purged =
            portable_bin::delete_items(&storage, vec![snap2.items[0].id.clone()], || Ok(()))
                .unwrap();
        assert_eq!(purged.completed.len(), 1);
        assert_eq!(portable_bin::list(&storage).unwrap().total, 0);
        assert_eq!(std::fs::read(&keep).unwrap(), b"must survive");
    }

    #[test]
    fn recycle_plans_are_owner_bound_confirmed_and_one_time() {
        let plans = RecyclePlans::default();
        let snap = RecycleBinSnapshot {
            items: vec![RecycleBinItem {
                id: "0123456789abcdef".into(),
                name: "demo.txt".into(),
                original_path: "/Files/demo.txt".into(),
                original_folder: "/Files".into(),
                is_directory: false,
                size: Some(4),
                deleted_at: Some(1),
                item_type: "TXT".into(),
            }],
            total: 1,
            truncated: false,
        };
        let plan = plans
            .prepare("owner-a", vec!["0123456789abcdef".into()], &snap)
            .unwrap();
        assert_eq!(plan.count, 1);
        assert!(plans.take("owner-a", &plan.plan_id, false).is_err());
        assert!(plans.take("owner-b", &plan.plan_id, true).is_err());
        assert_eq!(
            plans.take("owner-a", &plan.plan_id, true).unwrap(),
            vec!["0123456789abcdef"]
        );
        // Second use must fail.
        assert!(plans.take("owner-a", &plan.plan_id, true).is_err());
    }
}
