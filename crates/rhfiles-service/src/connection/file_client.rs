//! File operations use the same identity-bound routes as discovery. No URL,
//! credential, proxy or redirect escape hatch is exposed to a renderer.
use super::*;
use base64::{Engine, engine::general_purpose::STANDARD as B64};
use reqwest::{Method, RequestBuilder, Response};
use std::sync::atomic::{AtomicU64, Ordering};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DevicePath {
    pub group: String,
    pub peer: String,
    pub path: String,
}
impl DevicePath {
    pub const PREFIX: &'static str = "rhfiles-device://";
    pub fn new(group: &str, peer: &str, path: &str) -> Result<Self, String> {
        for id in [group, peer] {
            if id.len() != 64 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err("[invalid_path] 设备身份无效".into());
            }
        }
        validate_path(path)?;
        Ok(Self {
            group: group.to_ascii_lowercase(),
            peer: peer.to_ascii_lowercase(),
            path: if path == "/" {
                "/".into()
            } else {
                path.trim_end_matches('/').into()
            },
        })
    }
    pub fn parse(uri: &str) -> Result<Self, String> {
        if uri.len() > 27000
            || !uri
                .get(..Self::PREFIX.len())
                .is_some_and(|p| p.eq_ignore_ascii_case(Self::PREFIX))
            || uri.contains(['?', '#'])
        {
            return Err("[invalid_path] 设备路径无效".into());
        }
        let mut pieces = uri[Self::PREFIX.len()..].splitn(3, '/');
        let group = pieces.next().unwrap_or_default();
        let peer = pieces.next().unwrap_or_default();
        let raw = pieces.next().unwrap_or_default();
        if raw.contains("//") {
            return Err("[invalid_path] 设备路径包含空段".into());
        }
        let mut parts = Vec::new();
        if !raw.is_empty() {
            for piece in raw.trim_end_matches('/').split('/') {
                // Decode exactly once. Encoded slash/backslash and dot components
                // cannot be normalized away by a general URL parser.
                let name = percent_encoding::percent_decode_str(piece)
                    .decode_utf8()
                    .map_err(|_| "[invalid_path] 路径编码无效")?;
                if name.contains(['/', '\\'])
                    || (piece.contains('%') && !valid_percent_encoding(piece))
                {
                    return Err("[invalid_path] 路径分隔符编码无效".into());
                }
                parts.push(name.into_owned());
            }
        }
        Self::new(group, peer, &format!("/{}", parts.join("/")))
    }
    pub fn uri(&self) -> String {
        const SET: &percent_encoding::AsciiSet = &percent_encoding::NON_ALPHANUMERIC
            .remove(b'-')
            .remove(b'_')
            .remove(b'.')
            .remove(b'!')
            .remove(b'~')
            .remove(b'*')
            .remove(b'\'')
            .remove(b'(')
            .remove(b')');
        format!(
            "{}{}/{}/{}",
            Self::PREFIX,
            self.group,
            self.peer,
            self.path
                .trim_start_matches('/')
                .split('/')
                .map(|p| percent_encoding::utf8_percent_encode(p, SET).to_string())
                .collect::<Vec<_>>()
                .join("/")
        )
    }
    pub fn child(&self, name: &str) -> Result<Self, String> {
        crate::storage::valid_name(name).map_err(|e| format!("[{}] {}", e.code, e.message))?;
        Self::new(
            &self.group,
            &self.peer,
            &format!("{}/{}", self.path.trim_end_matches('/'), name),
        )
    }
}
fn valid_percent_encoding(value: &str) -> bool {
    let b = value.as_bytes();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            if i + 2 >= b.len() || !b[i + 1..i + 3].iter().all(u8::is_ascii_hexdigit) {
                return false;
            }
            i += 3
        } else {
            i += 1
        }
    }
    true
}

#[derive(Clone)]
pub enum FileRequest {
    Capabilities,
    WindowsAccessCredential,
    List {
        path: String,
        offset: usize,
        limit: usize,
        revision: Option<String>,
        fresh: bool,
    },
    Stat {
        path: String,
    },
    Content {
        path: String,
        range: Option<String>,
    },
    ContentChecked {
        path: String,
        range: Option<String>,
        revision: String,
    },
    Thumbnail {
        path: String,
    },
    Mkdir {
        path: String,
    },
    Rename {
        path: String,
        destination: String,
    },
    Copy {
        path: String,
        destination: String,
    },
    Delete {
        path: String,
    },
    Recycle { path: String, revision: String },
    RecycleBatch { entries: Vec<(String, Option<String>)> },
    RestoreRecycle { receipt: String },
    RecycleBinList,
    RecycleBinRestore { ids: Vec<String>, policy: String },
    RecycleBinPrepareDelete { ids: Vec<String> },
    RecycleBinDelete { plan_id: String, confirmed: bool },
    RecycleBinDiscardPlan { plan_id: String },
    CheckedMutation { path:String, destination:Option<String>, revision:String, target_revision:Option<String> },
    UploadCreate {
        path: String,
        length: u64,
        revision: Option<String>,
    },
    UploadStatus {
        id: String,
    },
    UploadAppend {
        id: String,
        offset: u64,
        bytes: Vec<u8>,
    },
    UploadCancel {
        id: String,
    },
}
impl FileRequest {
    fn validate(&self) -> Result<(), String> {
        match self {
            Self::Capabilities | Self::WindowsAccessCredential | Self::RecycleBinList => Ok(()),
            Self::RecycleBinRestore { ids, policy } => {
                crate::recycle::validate_ids(ids).map_err(|e| format!("[{}] {}", e.code, e.message))?;
                if !matches!(policy.as_str(), "skip" | "keepBoth") {
                    return Err("[invalid_request] 回收站恢复策略无效".into());
                }
                Ok(())
            }
            Self::RecycleBinPrepareDelete { ids } => {
                crate::recycle::validate_ids(ids).map_err(|e| format!("[{}] {}", e.code, e.message))
            }
            Self::RecycleBinDelete { plan_id, confirmed } => {
                if !confirmed {
                    return Err("[confirmation_required] 永久删除回收站项目需要明确确认".into());
                }
                if plan_id.is_empty() || plan_id.len() > 128 {
                    return Err("[invalid_request] 清理计划标识无效".into());
                }
                Ok(())
            }
            Self::RecycleBinDiscardPlan { plan_id } => {
                if plan_id.is_empty() || plan_id.len() > 128 {
                    return Err("[invalid_request] 清理计划标识无效".into());
                }
                Ok(())
            }
            Self::RestoreRecycle { receipt } => {
                if receipt.len()!=43||!receipt.bytes().all(|c|c.is_ascii_alphanumeric()||b"_-".contains(&c)){return Err("[invalid_request] 回收站撤销标识无效".into());}
                Ok(())
            }
            Self::Recycle { path, revision } => {
                validate_path(path)?;
                if revision.is_empty() || revision.len() > 256 {return Err("[invalid_request] 文件版本无效".into());}
                Ok(())
            }
            Self::RecycleBatch { entries } => {
                if entries.is_empty() || entries.len()>64 {return Err("[invalid_request] 批量回收数量无效".into());}
                for (path,revision) in entries {validate_path(path)?;if revision.as_ref().is_some_and(|v|v.is_empty()||v.len()>256){return Err("[invalid_request] 文件版本无效".into());}}
                if serde_json::to_vec(&serde_json::json!({"entries":entries.iter().map(|(path,revision)|serde_json::json!({"path":path,"revision":revision})).collect::<Vec<_>>()})).map_err(|e|e.to_string())?.len()>65536{return Err("[too_large] 批次路径过长，请缩小操作范围".into());}
                Ok(())
            }
            Self::CheckedMutation { path,destination,revision,target_revision } => {
                validate_path(path)?;
                if let Some(to)=destination {validate_path(to)?;}
                if revision.is_empty()||revision.len()>256||target_revision.as_ref().is_some_and(|v|v.is_empty()||v.len()>256) {return Err("[invalid_request] 文件版本无效".into());}
                Ok(())
            }
            Self::UploadStatus { id }
            | Self::UploadCancel { id }
            | Self::UploadAppend { id, .. } => {
                if id.is_empty()
                    || id.len() > 128
                    || !id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
                {
                    return Err("[invalid_request] 上传标识无效".into());
                }
                if let Self::UploadAppend { bytes, .. } = self {
                    if bytes.len() > 8 * 1024 * 1024 {
                        return Err("[too_large] 上传分块超过 8 MiB".into());
                    }
                }
                Ok(())
            }
            Self::Rename { path, destination } | Self::Copy { path, destination } => {
                validate_path(path)?;
                validate_path(destination)
            }
            Self::List {
                path,
                limit,
                offset,
                ..
            } => {
                validate_path(path)?;
                if *limit == 0 || *limit > 2000 || *offset > 1_000_000 {
                    Err("[invalid_request] 分页超出上限".into())
                } else {
                    Ok(())
                }
            }
            Self::Content { path, range } | Self::ContentChecked { path, range, .. } => {
                validate_path(path)?;
                if let Self::ContentChecked { revision, .. } = self {
                    if revision.is_empty() || revision.len() > 256 || !revision.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
                        return Err("[invalid_request] 文件版本无效".into());
                    }
                }
                if let Some(range) = range {
                    let valid = range.len() <= 100
                        && range
                            .strip_prefix("bytes=")
                            .and_then(|v| v.split_once('-'))
                            .is_some_and(|(start, end)| {
                                !(start.is_empty() && end.is_empty())
                                    && start.len() <= 20
                                    && end.len() <= 20
                                    && start.bytes().chain(end.bytes()).all(|b| b.is_ascii_digit())
                            });
                    if !valid {
                        return Err("[invalid_request] Range 格式无效".into());
                    }
                }
                Ok(())
            }
            Self::UploadCreate { path, length, revision } => {
                validate_path(path)?;
                if revision.as_ref().is_some_and(|value| value.is_empty() || value.len()>256 || !value.bytes().all(|b|b.is_ascii_alphanumeric()||b==b'-')) {
                    return Err("[invalid_request] 编辑版本无效".into());
                }
                if *length > 1_099_511_627_776 {
                    Err("[too_large] 上传超过 1 TiB".into())
                } else {
                    Ok(())
                }
            }
            Self::Stat { path }
            | Self::Thumbnail { path }
            | Self::Mkdir { path }
            | Self::Delete { path } => validate_path(path),
        }
    }
    fn label(&self) -> &'static str {
        match self {
            Self::Capabilities => "capabilities",
            Self::WindowsAccessCredential=>"windows.compatibility.grant",
            Self::List { .. } => "list",
            Self::Stat { .. } => "stat",
            Self::Content { .. } => "content",
            Self::ContentChecked { .. } => "content.range",
            Self::Thumbnail { .. } => "thumbnail",
            Self::Mkdir { .. } => "mkdir",
            Self::Rename { .. } => "rename",
            Self::Copy { .. } => "copy",
            Self::Delete { .. } => "delete",
            Self::Recycle { .. } => "recycle",
            Self::RecycleBatch { .. } => "recycle.batch",
            Self::RestoreRecycle { .. } => "recycle.restore",
            Self::RecycleBinList => "recycle.bin.list",
            Self::RecycleBinRestore { .. } => "recycle.bin.restore",
            Self::RecycleBinPrepareDelete { .. } => "recycle.bin.prepare_delete",
            Self::RecycleBinDelete { .. } => "recycle.bin.delete",
            Self::RecycleBinDiscardPlan { .. } => "recycle.bin.discard_plan",
            Self::CheckedMutation {destination,..} => if destination.is_some(){"rename.checked"}else{"delete.checked"},
            Self::UploadCreate { .. } => "upload.create",
            Self::UploadStatus { .. } => "upload.status",
            Self::UploadAppend { .. } => "upload.append",
            Self::UploadCancel { .. } => "upload.cancel",
        }
    }
    fn read_only(&self) -> bool {
        matches!(
            self,
            Self::Capabilities
                | Self::List { .. }
                | Self::Stat { .. }
                | Self::Content { .. }
                | Self::ContentChecked { .. }
                | Self::Thumbnail { .. }
                | Self::UploadStatus { .. }
                | Self::RecycleBinList
        )
    }
    fn tracked_mutation(&self) -> bool {
        matches!(self,Self::Recycle{..}|Self::RecycleBatch{..}|Self::RestoreRecycle{..}|Self::RecycleBinRestore{..}|Self::RecycleBinDelete{..}|Self::CheckedMutation{..}|Self::Delete{..}|Self::Copy{..}|Self::Rename{..}|Self::Mkdir{..})
    }
    fn build(&self, route: &Route) -> Result<RequestBuilder, String> {
        let (method, endpoint) = match self {
            Self::Capabilities => (Method::GET, "capabilities".into()),
            Self::WindowsAccessCredential=>(Method::POST,"webdav/client-grant".into()),
            Self::List { .. } => (Method::GET, "list".into()),
            Self::Stat { .. } => (Method::GET, "stat".into()),
            Self::Content { .. } | Self::ContentChecked { .. } => (Method::GET, "content".into()),
            Self::Thumbnail { .. } => (Method::GET, "thumbnail".into()),
            Self::Mkdir { .. } => (Method::POST, "mkdir".into()),
            Self::Rename { .. } => (Method::POST, "rename".into()),
            Self::Copy { .. } => (Method::POST, "copy".into()),
            Self::Delete { .. } => (Method::POST, "delete".into()),
            Self::Recycle { .. } => (Method::POST, "recycle-checked".into()),
            Self::RecycleBatch { .. } => (Method::POST, "recycle-batch-checked".into()),
            Self::RestoreRecycle { .. } => (Method::POST, "recycle-restore".into()),
            Self::RecycleBinList => (Method::GET, "recycle-bin/list".into()),
            Self::RecycleBinRestore { .. } => (Method::POST, "recycle-bin/restore".into()),
            Self::RecycleBinPrepareDelete { .. } => (Method::POST, "recycle-bin/prepare-delete".into()),
            Self::RecycleBinDelete { .. } => (Method::POST, "recycle-bin/delete".into()),
            Self::RecycleBinDiscardPlan { .. } => (Method::POST, "recycle-bin/discard-plan".into()),
            Self::CheckedMutation {destination,..} => (Method::POST,if destination.is_some(){"rename-checked"}else{"delete-checked"}.into()),
            Self::UploadCreate { .. } => (Method::POST, "uploads".into()),
            Self::UploadStatus { id }
            | Self::UploadAppend { id, .. }
            | Self::UploadCancel { id } => {
                if id.len() > 128
                    || id.is_empty()
                    || !id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
                {
                    return Err("[invalid_request] 上传标识无效".into());
                }
                (
                    match self {
                        Self::UploadStatus { .. } => Method::HEAD,
                        Self::UploadCancel { .. } => Method::DELETE,
                        _ => Method::PATCH,
                    },
                    format!("uploads/{id}"),
                )
            }
        };
        let mut request = route
            .client
            .request(method, format!("{}/api/v1/{endpoint}", route.endpoint))
            .basic_auth(&route.username, Some(&route.password))
            .header("X-RHFiles-Link-Operations", "1");
        // Large streaming reads are bounded per-chunk by the reader and HTTP/2 keepalives,
        // not a fixed multi-gigabyte wall-clock deadline.
        if !matches!(self, Self::Content { .. } | Self::ContentChecked { .. }) {
            let secs = if self.tracked_mutation() {
                // Old hosts execute synchronously. New hosts acknowledge
                // immediately and expose a receipt instead of a long POST.
                600
            } else if matches!(self, Self::UploadAppend { .. }) {
                120
            } else {
                30
            };
            request = request.timeout(Duration::from_secs(secs));
        }
        match self {
            Self::RecycleBatch { entries } => {request=request.json(&json!({"entries":entries.iter().map(|(path,revision)|json!({"path":path,"revision":revision})).collect::<Vec<_>>()}));}
            Self::RestoreRecycle { receipt } => { request = request.json(&json!({"receipt":receipt})); }
            Self::Recycle { path, revision } => {
                request = request.json(&json!({"path":path,"revision":revision}));
            }
            Self::List {
                path,
                offset,
                limit,
                revision,
                fresh,
            } => {
                validate_path(path)?;
                if *limit == 0 || *limit > 2000 || *offset > 1_000_000 {
                    return Err("[invalid_request] 分页超出上限".into());
                }
                request = request.query(&[
                    ("path", path.clone()),
                    ("offset", offset.to_string()),
                    ("limit", limit.to_string()),
                ]);
                if *fresh {request=request.header(reqwest::header::CACHE_CONTROL,"no-cache");}
                if let Some(revision) = revision {
                    request = request.query(&[("revision", revision)]);
                }
            }
            Self::Stat { path } | Self::Content { path, .. } | Self::ContentChecked { path, .. } | Self::Thumbnail { path } => {
                validate_path(path)?;
                request = request.query(&[("path", path)]);
                if let Self::Content {
                    range: Some(range), ..
                } | Self::ContentChecked { range: Some(range), .. } = self
                {
                    if range.len() > 100
                        || !range.starts_with("bytes=")
                        || !range
                            .bytes()
                            .all(|b| b.is_ascii_digit() || b"bytes=-".contains(&b))
                    {
                        return Err("[invalid_request] Range 格式无效".into());
                    }
                    request = request.header("Range", range);
                }
                if let Self::ContentChecked { revision, .. } = self {
                    request = request.query(&[("revision", revision)])
                        .header("If-Match", format!("\"{revision}\""));
                }
                if matches!(self, Self::Content { .. } | Self::ContentChecked { .. }) {
                    request = request.header("Accept-Encoding", "identity");
                }
            }
            Self::Mkdir { path } | Self::Delete { path } => {
                validate_path(path)?;
                request = request.json(&json!({"path":path}));
            }
            Self::Rename { path, destination } | Self::Copy { path, destination } => {
                validate_path(path)?;
                validate_path(destination)?;
                request = request.json(&json!({"path":path,"destination":destination}));
            }
            Self::UploadCreate { path, length, revision } => {
                validate_path(path)?;
                if *length > 1_099_511_627_776 {
                    return Err("[too_large] 上传超过 1 TiB".into());
                }
                request = request
                    .header("Tus-Resumable", "1.0.0")
                    .header("Upload-Length", length.to_string())
                    .header("Upload-Metadata", format!("path {}", B64.encode(path)))
                    .body("");
                if let Some(revision) = revision {
                    request = request.header("If-Match", format!("\"{revision}\""));
                }
            }
            Self::UploadStatus { .. } | Self::UploadCancel { .. } => {
                request = request.header("Tus-Resumable", "1.0.0");
            }
            Self::UploadAppend { offset, bytes, .. } => {
                if bytes.len() > 8 * 1024 * 1024 {
                    return Err("[too_large] 上传分块超过 8 MiB".into());
                }
                request = request
                    .header("Tus-Resumable", "1.0.0")
                    .header("Upload-Offset", offset.to_string())
                    .header("Content-Type", "application/offset+octet-stream")
                    .body(bytes.clone());
            }
            Self::Capabilities | Self::WindowsAccessCredential | Self::RecycleBinList => {}
            Self::RecycleBinRestore { ids, policy } => {
                request = request.json(&json!({"ids":ids,"policy":policy}));
            }
            Self::RecycleBinPrepareDelete { ids } => {
                request = request.json(&json!({"ids":ids}));
            }
            Self::RecycleBinDelete { plan_id, confirmed } => {
                request = request.json(&json!({"planId":plan_id,"confirmed":confirmed}));
            }
            Self::RecycleBinDiscardPlan { plan_id } => {
                request = request.json(&json!({"planId":plan_id}));
            }
            Self::CheckedMutation {path,destination,revision,target_revision} => {
                request=request.json(&json!({"path":path,"destination":destination,"revision":revision,"targetRevision":target_revision}));
            }
        }
        Ok(request)
    }
}

/// Strong local identity uses handle metadata, not a path/size-only snapshot.
pub fn file_revision(file:&std::fs::File)->Result<String,String>{
    cap_std::fs::Metadata::from_file(file).map(|m|crate::storage::metadata_revision(&m)).map_err(|e|e.to_string())
}
fn validate_path(path: &str) -> Result<(), String> {
    crate::storage::components(path)
        .map(|_| ())
        .map_err(|e| format!("[{}] {}", e.code, e.message))
}

#[derive(Clone)]
pub struct FileLease {
    groups: Arc<Groups>,
    group: String,
    peer: String,
    session: Arc<()>,
    epoch: Arc<AtomicU64>,
    stamp: u64,
}
impl FileLease {
    pub fn check(&self) -> Result<(), String> {
        if self.epoch.load(Ordering::SeqCst) != self.stamp {
            return Err("[authorization_revoked] 本机设备组授权已改变".into());
        }
        self.groups
            .session_access(&self.group, &self.peer, false, Some(&self.session))
            .map(|_| ())
            .map_err(|_| "[authorization_revoked] 本机设备组授权已撤销".into())
    }
}
pub struct FileResponse {
    pub response: Response,
    pub lease: FileLease,
}
impl FileResponse {
    pub async fn chunk(&mut self) -> Result<Option<bytes::Bytes>, String> {
        self.lease.check()?;
        let chunk = self
            .response
            .chunk()
            .await
            .map_err(|_| "[response_interrupted] 远端读取中断，未自动重放")?;
        self.lease.check()?;
        Ok(chunk)
    }
    pub async fn json(mut self, limit: usize) -> Result<Value, String> {
        let mut bytes = Vec::new();
        while let Some(chunk) = tokio::time::timeout(Duration::from_secs(30), self.chunk())
            .await
            .map_err(|_| "[response_slow] 远端响应超时，读取已停止".to_string())??
        {
            if bytes.len().saturating_add(chunk.len()) > limit {
                return Err("[response_too_large] 远端响应超过上限".into());
            }
            bytes.extend_from_slice(&chunk);
        }
        serde_json::from_slice(&bytes).map_err(|_| "[invalid_response] 远端返回了无效 JSON".into())
    }
}
impl Connector {
    async fn mutation_result(route:&Route,id:&str,lease:&FileLease)->Result<Response,String>{
        let deadline=Instant::now()+Duration::from_secs(15*60);
        let unknown="[operation_outcome_unknown] 远端操作结果尚未确认，请查看目标及回收站；没有重复发送操作";
        let mut failures=0;
        for attempt in 0..200 {
            lease.check()?;
            if Instant::now()>=deadline{return Err(unknown.into());}
            let response=route.client.get(format!("{}{}/{id}",route.endpoint,crate::operations::PREFIX.trim_end_matches('/')))
                .basic_auth(&route.username,Some(&route.password)).timeout(Duration::from_secs(10)).send().await;
            lease.check()?;
            match response {
                Ok(r)=>{
                    if r.status()==reqwest::StatusCode::NOT_FOUND{return Err("[operation_outcome_unknown] 远端任务回执不可用（服务可能已重启），不能据此判断操作失败；没有重复发送操作".into());}
                    if r.status().is_success()&&r.headers().get(crate::operations::HEADER).and_then(|v|v.to_str().ok())!=Some(id){return Err("[invalid_response] 远端任务标识不匹配，未重复操作".into());}
                    if r.status()!=reqwest::StatusCode::ACCEPTED{return Ok(r);}
                    if r.headers().get(crate::operations::HEADER).and_then(|v|v.to_str().ok())!=Some(id){return Err("[invalid_response] 远端任务标识不匹配，未重复操作".into());}
                    failures=0;
                }
                Err(_)=>{failures+=1;if failures>=3{return Err(unknown.into());}}
            }
            tokio::time::sleep(Duration::from_millis(if attempt<2{250}else if attempt<10{1000}else{5000})).await;
        }
        Err(unknown.into())
    }
    pub fn file_lease(&self, group: &str, peer: &str) -> Result<FileLease, String> {
        let stamp = self.file_epoch.load(Ordering::SeqCst);
        let session = self
            .groups
            .session_access(group, peer, false, None)
            .map_err(|_| "[authorization_revoked] 本机设备组授权已撤销")?
            .1;
        let lease = FileLease {
            groups: self.groups.clone(),
            group: group.into(),
            peer: peer.into(),
            session,
            epoch: self.file_epoch.clone(),
            stamp,
        };
        lease.check()?;
        Ok(lease)
    }
    fn usable_file_route(&self, group: &str, peer: &str) -> Option<Route> {
        let server = member(&self.groups, group, peer).ok()?;
        let mut routes = self.routes.lock().ok()?;
        let route = routes.get_mut(&format!("{group}:{peer}"))?;
        if !route.usable
            || route.verified.elapsed() >= Duration::from_secs(25 * 60)
            || route.fingerprint != server.fingerprint
            || !server.endpoints.contains(&route.endpoint)
        {
            return None;
        }
        if route.network_checked.elapsed() >= Duration::from_secs(3) {
            if route.network != network(&route.endpoint) {
                route.usable = false;
                return None;
            }
            route.network_checked = Instant::now();
        }
        Some(route.clone())
    }
    pub fn cached_capabilities(&self, group: &str, peer: &str) -> Option<Value> {
        self.usable_file_route(group, peer)
            .and_then(|route| route.capabilities)
    }
    fn discard_file_route(&self, group: &str, peer: &str, route: &Route) {
        if let Some(active) = self
            .routes
            .lock()
            .unwrap()
            .get_mut(&format!("{group}:{peer}"))
        {
            if active.verified == route.verified {
                active.usable = false;
            }
        }
    }
    fn file_report(
        &self,
        group: &str,
        peer: &str,
        operation: &FileRequest,
        route: &Route,
        start: Instant,
        success: bool,
        code: String,
    ) {
        // Cover/content successes do not drown the connection proof in a
        // thumbnail-heavy folder. Failures always remain diagnostic evidence.
        if success
            && matches!(
                operation,
                FileRequest::Content { .. }
                    | FileRequest::ContentChecked { .. }
                    | FileRequest::Thumbnail { .. }
                    | FileRequest::Stat { .. }
            )
        {
            return;
        }
        let elapsed = start.elapsed().as_millis() as u64;
        let mut report = Report {
            group: group.into(),
            peer: peer.into(),
            trigger: format!("file.{}", operation.label()),
            started_at: now_ms().saturating_sub(elapsed),
            duration_ms: elapsed,
            outcome: if success {
                "connected"
            } else {
                "request_failed"
            }
            .into(),
            certainty: if code.starts_with("http_") || success || code == "identity_mismatch" {
                "confirmed"
            } else {
                "unknown"
            }
            .into(),
            endpoint: Some(route.endpoint.clone()),
            steps: vec![],
            attempts: 0,
            remaining_ms: 0,
            retry_after_ms: 0,
            route_type: Some(route_type(&route.endpoint).into()),
        };
        report.step(
            &format!("file.{}", operation.label()),
            Some(&route.endpoint),
            if success { "succeeded" } else { "failed" },
            &code,
            start,
        );
        self.record(report);
    }
    async fn resolve_route(
        &self,
        group: &str,
        peer: &str,
        lease: &FileLease,
    ) -> Result<Route, String> {
        lease.check()?;
        if let Some(route) = self.usable_file_route(group, peer) {
            return Ok(route);
        }
        let report = self.connect(group, peer, None, "file_read").await;
        if report.outcome != "connected" {
            if report.outcome == "authorization_rejected" {
                return Err("[unauthorized] 远端拒绝设备组授权，请查看连接诊断；不会继续尝试其他地址".into());
            }
            return Err(format!("[{}] 无法连接设备，请查看连接诊断", report.outcome));
        }
        self.usable_file_route(group, peer)
            .ok_or_else(|| "[authorization_revoked] 连接状态已失效".into())
    }
    async fn send_stream_upload(
        &self,
        group: &str,
        peer: &str,
        label: &str,
        request: RequestBuilder,
        route: &Route,
        lease: &FileLease,
    ) -> Result<FileResponse, String> {
        let start = Instant::now();
        let response = request.send().await;
        lease.check()?;
        let (success, code) = match &response {
            Ok(r) => (
                r.status().is_success(),
                if r.status().is_success() {
                    "response_received".into()
                } else {
                    format!("http_{}", r.status().as_u16())
                },
            ),
            Err(error) => (
                false,
                if format!("{error:?}").contains("identity_mismatch") {
                    "identity_mismatch"
                } else if error.is_timeout() {
                    "response_slow"
                } else {
                    "transport_error"
                }
                .into(),
            ),
        };
        let elapsed = start.elapsed().as_millis() as u64;
        let mut report = Report {
            group: group.into(),
            peer: peer.into(),
            trigger: format!("file.{label}"),
            started_at: now_ms().saturating_sub(elapsed),
            duration_ms: elapsed,
            outcome: if success { "connected" } else { "request_failed" }.into(),
            certainty: if code.starts_with("http_") || success || code == "identity_mismatch" {
                "confirmed"
            } else {
                "unknown"
            }
            .into(),
            endpoint: Some(route.endpoint.clone()),
            steps: vec![],
            attempts: 0,
            remaining_ms: 0,
            retry_after_ms: 0,
            route_type: Some(route_type(&route.endpoint).into()),
        };
        report.step(
            &format!("file.{label}"),
            Some(&route.endpoint),
            if success { "succeeded" } else { "failed" },
            &code,
            start,
        );
        self.record(report);
        let response = response.map_err(|_| {
            format!(
                "[{code}] {}；写入结果可能不明，请核对目标，不会自动重放",
                if code == "identity_mismatch" {
                    "TLS 或设备身份不符，未发送文件凭据"
                } else if code == "response_slow" {
                    "远端响应超时，不能据此判断设备离线"
                } else {
                    "网络请求失败"
                }
            )
        })?;
        let status = response.status();
        if !status.is_success() {
            if status.as_u16() == 401 {
                self.discard_file_route(group, peer, route);
            }
            let mapped = match status.as_u16() {
                401 => "unauthorized",
                403 => "forbidden",
                404 => "not_found",
                409 | 412 => "conflict",
                423 => "locked",
                413 => "too_large",
                416 => "range_not_satisfiable",
                429 => "busy",
                _ => "remote_error",
            };
            return Err(format!(
                "[{mapped}] 设备返回 HTTP {}，未自动重放操作",
                status.as_u16()
            ));
        }
        Ok(FileResponse {
            response,
            lease: lease.clone(),
        })
    }
    /// Single-request streaming upload (no tus ID or PATCH round-trips).
    /// Never retried automatically on transport errors.
    pub async fn upload_direct_stream<S, E>(
        &self,
        group: &str,
        peer: &str,
        path: &str,
        length: u64,
        edit_revision: Option<&str>,
        body_stream: S,
    ) -> Result<FileResponse, String>
    where
        S: futures_util::Stream<Item = std::result::Result<bytes::Bytes, E>> + Send + 'static,
        E: Into<Box<dyn std::error::Error + Send + Sync>>,
    {
        validate_path(path)?;
        if edit_revision.is_some_and(|v| {
            v.is_empty() || v.len() > 256 || !v.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        }) {
            return Err("[invalid_request] 编辑版本无效".into());
        }
        if length > 1_099_511_627_776 {
            return Err("[too_large] 上传超过 1 TiB".into());
        }
        let lease = self.file_lease(group, peer)?;
        let route = self.resolve_route(group, peer, &lease).await?;
        let mut request = route
            .client
            .post(format!("{}/api/v1/uploads", route.endpoint))
            .basic_auth(&route.username, Some(&route.password))
            .header("X-RHFiles-Link-Operations", "1")
            .header("X-RHFiles-Finalize", "1")
            .header("Tus-Resumable", "1.0.0")
            .header("Upload-Length", length.to_string())
            .header("Upload-Metadata", format!("path {}", B64.encode(path)))
            .header("Content-Type", "application/offset+octet-stream")
            .header("Content-Length", length.to_string())
            .body(reqwest::Body::wrap_stream(body_stream));
        if let Some(revision) = edit_revision {
            request = request.header("If-Match", format!("\"{revision}\""));
        }
        self.send_stream_upload(group, peer, "upload.direct", request, &route, &lease)
            .await
    }
    /// Streaming tus PATCH for compatibility with servers lacking direct-stream-upload.
    /// Never retried automatically on transport errors.
    pub async fn upload_append_stream<S, E>(
        &self,
        group: &str,
        peer: &str,
        id: &str,
        offset: u64,
        length: u64,
        body_stream: S,
    ) -> Result<FileResponse, String>
    where
        S: futures_util::Stream<Item = std::result::Result<bytes::Bytes, E>> + Send + 'static,
        E: Into<Box<dyn std::error::Error + Send + Sync>>,
    {
        if id.is_empty()
            || id.len() > 128
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
        {
            return Err("[invalid_request] 上传标识无效".into());
        }
        if length > 1_099_511_627_776 {
            return Err("[too_large] 上传超过 1 TiB".into());
        }
        let lease = self.file_lease(group, peer)?;
        let route = self.resolve_route(group, peer, &lease).await?;
        let request = route
            .client
            .patch(format!("{}/api/v1/uploads/{id}", route.endpoint))
            .basic_auth(&route.username, Some(&route.password))
            .header("X-RHFiles-Link-Operations", "1")
            .header("Tus-Resumable", "1.0.0")
            .header("Upload-Offset", offset.to_string())
            .header("Content-Type", "application/offset+octet-stream")
            .header("Content-Length", length.to_string())
            .body(reqwest::Body::wrap_stream(body_stream));
        self.send_stream_upload(group, peer, "upload.append", request, &route, &lease)
            .await
    }
    /// Reads may reacquire a stale connection once before receiving a body.
    /// A submitted mutation is never automatically replayed, even after 401.
    pub async fn file_request(
        &self,
        group: &str,
        peer: &str,
        operation: FileRequest,
    ) -> Result<FileResponse, String> {
        operation.validate()?;
        let stamp = self.file_epoch.load(Ordering::SeqCst);
        let session = self
            .groups
            .session_access(group, peer, false, None)
            .map_err(|_| "[authorization_revoked] 设备组不存在或设备已移除")?
            .1;
        let lease = FileLease {
            groups: self.groups.clone(),
            group: group.into(),
            peer: peer.into(),
            session,
            epoch: self.file_epoch.clone(),
            stamp,
        };
        let operation_id=if operation.tracked_mutation(){Some(format!("{}.{}",crate::model::now_ms(),crate::model::random().map_err(|e|e.to_string())?))}else{None};
        for attempt in 0..2 {
            lease.check()?;
            let route = if let Some(route) = self.usable_file_route(group, peer) {
                route
            } else {
                let report = self.connect(group, peer, None, "file_read").await;
                if report.outcome != "connected" {
                    if report.outcome == "authorization_rejected" {
                        return Err("[unauthorized] 远端拒绝设备组授权，请查看连接诊断；不会继续尝试其他地址".into());
                    }
                    return Err(format!("[{}] 无法连接设备，请查看连接诊断", report.outcome));
                }
                self.usable_file_route(group, peer)
                    .ok_or("[authorization_revoked] 连接状态已失效")?
            };
            lease.check()?;
            let start = Instant::now();
            let mut request=operation.build(&route)?;
            if let Some(id)=&operation_id{request=request.header(crate::operations::HEADER,id);}
            let response = request.send().await;
            lease.check()?;
            let response=if let Some(id)=&operation_id {
                let pending=match &response {
                    Ok(r)=>{
                        if r.status()==reqwest::StatusCode::ACCEPTED&&r.headers().get(crate::operations::HEADER).and_then(|v|v.to_str().ok())!=Some(id.as_str()){
                            return Err("[invalid_response] 远端任务标识不匹配，未重复操作".into());
                        }
                        r.status()==reqwest::StatusCode::ACCEPTED
                    },
                    Err(e)=>!format!("{e:?}").contains("identity_mismatch"),
                };
                if pending {
                    match Self::mutation_result(&route,id,&lease).await {
                        Ok(r)=>Ok(r),
                        Err(error)=>{self.file_report(group,peer,&operation,&route,start,false,"operation_outcome_unknown".into());return Err(error);}
                    }
                }else{response}
            }else{response};
            let (success, code) = match &response {
                Ok(response) => (
                    response.status().is_success(),
                    if response.status().is_success() {
                        "response_received".into()
                    } else {
                        format!("http_{}", response.status().as_u16())
                    },
                ),
                Err(error) => (
                    false,
                    if format!("{error:?}").contains("identity_mismatch") {
                        "identity_mismatch"
                    } else if error.is_timeout() {
                        "response_slow"
                    } else {
                        "transport_error"
                    }
                    .into(),
                ),
            };
            self.file_report(
                group,
                peer,
                &operation,
                &route,
                start,
                success,
                code.clone(),
            );
            let retry = attempt == 0
                && operation.read_only()
                && match &response {
                    Ok(response) => response.status() == reqwest::StatusCode::UNAUTHORIZED,
                    Err(error) => {
                        error.is_connect() && !format!("{error:?}").contains("identity_mismatch")
                    }
                };
            if retry {
                self.discard_file_route(group, peer, &route);
                continue;
            }
            let response = response.map_err(|_| {
                format!(
                    "[{code}] {}；{}",
                    if code == "identity_mismatch" {
                        "TLS 或设备身份不符，未发送文件凭据"
                    } else if code == "response_slow" {
                        "远端响应超时，不能据此判断设备离线"
                    } else {
                        "网络请求失败"
                    },
                    if operation.read_only() {
                        "读取已停止，不会无限探测"
                    } else {
                        "写入结果可能不明，请核对目标，不会自动重放"
                    }
                )
            })?;
            let status = response.status();
            if !status.is_success() {
                if status.as_u16() == 401 {
                    self.discard_file_route(group, peer, &route);
                }
                let code = match status.as_u16() {
                    401 => "unauthorized",
                    403 => "forbidden",
                    404 => "not_found",
                    409 | 412 => "conflict",
                    423 => "locked",
                    413 => "too_large",
                    416 => "range_not_satisfiable",
                    429 => "busy",
                    _ => "remote_error",
                };
                if matches!(operation,FileRequest::WindowsAccessCredential){
                    // Preserve only known public reason codes, never arbitrary
                    // server text which could echo a credential into the UI.
                    if let Ok(body)=(FileResponse{response,lease:lease.clone()}).json(8192).await {
                        match body["error"]["code"].as_str(){
                            Some("compatibility_permission_required")=>return Err("[compatibility_permission_required] 请先由服务器在 WebDAV 兼容设置中为此成员生成一次凭据，授权 Windows 程序接入；无需手工复制密码".into()),
                            Some("compatibility_disabled")=>return Err("[compatibility_unavailable] 对方已关闭 Windows HTTPS 兼容入口".into()),
                            _=>{}
                        }
                    }
                } else if matches!(
                    operation,
                    FileRequest::RecycleBinList
                        | FileRequest::RecycleBinRestore { .. }
                        | FileRequest::RecycleBinPrepareDelete { .. }
                        | FileRequest::RecycleBinDelete { .. }
                        | FileRequest::RecycleBinDiscardPlan { .. }
                ) {
                    if let Ok(body) = (FileResponse {
                        response,
                        lease: lease.clone(),
                    })
                    .json(8192)
                    .await
                    {
                        match body["error"]["code"].as_str() {
                            Some("recycle_bin_disabled") => {
                                return Err("[recycle_bin_disabled] 对方未开放远程回收站访问".into());
                            }
                            Some("forbidden") => {
                                return Err("[forbidden] 设备组未授予此回收站操作权限".into());
                            }
                            Some("conflict") => {
                                return Err(format!(
                                    "[conflict] {}",
                                    body["error"]["message"]
                                        .as_str()
                                        .unwrap_or("回收站项目已变化，请刷新后重试")
                                ));
                            }
                            Some("expired") => {
                                return Err("[expired] 清理计划已过期，请刷新回收站并重新确认".into());
                            }
                            _ => {}
                        }
                    }
                    if status.as_u16() == 404 && matches!(operation, FileRequest::RecycleBinList) {
                        return Err(
                            "[server_upgrade_required] 对方文件服务版本较旧，请更新对方 RHFiles 后再访问回收站"
                                .into(),
                        );
                    }
                }
                return Err(format!(
                    "[{code}] 设备返回 HTTP {}，未自动重放操作",
                    status.as_u16()
                ));
            }
        return Ok(FileResponse { response, lease });
        }
        Err("[unreachable] 设备连接未恢复".into())
    }
}

#[cfg(test)]
mod timeout_tests {
    use super::*;

    #[test]
    fn large_streaming_requests_omit_wall_clock_timeouts() {
        let client = crate::connection::client(&"0".repeat(64)).unwrap();
        let route = Route {
            endpoint: "https://127.0.0.1:4443".into(),
            fingerprint: "0".repeat(64),
            client,
            username: "u".into(),
            password: "p".into(),
            network: vec![],
            network_checked: Instant::now(),
            verified: Instant::now(),
            usable: true,
            capabilities: None,
        };
        let stat = FileRequest::Stat { path: "/a.7z".into() }.build(&route).unwrap().build().unwrap();
        assert_eq!(stat.timeout(), Some(&Duration::from_secs(30)));
        let append = FileRequest::UploadAppend {
            id: "abc".into(),
            offset: 0,
            bytes: vec![1, 2, 3],
        }
        .build(&route)
        .unwrap()
        .build()
        .unwrap();
        assert_eq!(append.timeout(), Some(&Duration::from_secs(120)));
        let content = FileRequest::Content {
            path: "/a.7z".into(),
            range: None,
        }
        .build(&route)
        .unwrap()
        .build()
        .unwrap();
        assert_eq!(content.timeout(), None);
    }
}
