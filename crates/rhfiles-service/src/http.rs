use crate::locks::Locks;
use crate::{
    auth::{Access, Auth},
    dav::DavFs,
    model::*,
    storage::{Node, Storage},
    uploads::{MAX_UPLOAD, Uploads},
};
use axum::{
    Json,
    body::{Body, HttpBody, to_bytes},
    extract::{Request, State as AxumState},
    http::{HeaderValue, Method, StatusCode},
    response::{IntoResponse, Response},
};
use base64::Engine;
use dav_server::{DavHandler, davpath::DavPath, ls::DavLockSystem};
use futures_util::StreamExt;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    path::Path,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

type Cached = HashMap<String, (Instant, String, Arc<Vec<Entry>>)>;
#[cfg(test)]
mod network_tests {
    use super::*;
    #[tokio::test]
    async fn peer_address_not_forwarded_headers_controls_network_scope() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let data = root.join("state");
        let share = root.join("files");
        std::fs::create_dir(&data).unwrap();
        std::fs::create_dir(&share).unwrap();
        let storage = Arc::new(
            Storage::protected(
                &[ShareConfig {
                    name: "Files".into(),
                    path: share,
                }],
                &data,
                &[],
            )
            .unwrap(),
        );
        let state = Arc::new(State::new(&data, storage).unwrap());
        for (peer, expected) in [
            ("127.0.0.1:1", 401),
            ("192.168.1.2:1", 401),
            ("100.64.1.2:1", 401),
            ("8.8.8.8:1", 403),
            ("100.128.0.1:1", 403),
        ] {
            let mut request = Request::builder()
                .uri("/api/v1/capabilities")
                .header("X-Forwarded-For", "127.0.0.1")
                .body(Body::empty())
                .unwrap();
            request.extensions_mut().insert(axum::extract::ConnectInfo(
                peer.parse::<std::net::SocketAddr>().unwrap(),
            ));
            assert_eq!(
                dispatch(AxumState(state.clone()), request).await.status(),
                expected,
                "{peer}"
            );
        }
    }
}
pub struct State {
    operations: crate::operations::Operations,
    pub invitations: crate::invitations::Invitations,
    pub groups: Arc<crate::groups::Groups>,
    pub host: Mutex<Option<crate::groups::Server>>,
    pub compatibility:Mutex<Option<serde_json::Value>>,
    pub failures:Mutex<std::collections::VecDeque<serde_json::Value>>,
    challenges: Mutex<HashMap<String, (Instant, String, String)>>,
    pub auth: Auth,
    pub uploads: Uploads,
    pub storage: Arc<Storage>,
    dav: DavHandler<Access>,
    locks: Box<Locks>,
    mutations: tokio::sync::RwLock<()>,
    pub(crate) activity: crate::activity::Activity,
    thumbnails: Arc<tokio::sync::Semaphore>,
    cache: Mutex<Cached>,
    pub recycle_bin_access: std::sync::atomic::AtomicBool,
    recycle_plans: crate::recycle::RecyclePlans,
}
impl State {
    #[cfg(test)]
    pub fn new(data: &Path, storage: Arc<Storage>) -> Result<Self> {
        Self::with_groups(data, storage, Arc::new(crate::groups::Groups::open(data)?))
    }
    pub fn with_groups(
        data: &Path,
        storage: Arc<Storage>,
        groups: Arc<crate::groups::Groups>,
    ) -> Result<Self> {
        let uploads = Uploads::new(data)?;
        uploads.reap(&storage);
        let locks = Locks::new();
        let dav = DavHandler::builder()
            .strip_prefix("/dav")
            .filesystem(Box::new(DavFs {
                storage: storage.clone(),
            }))
            .locksystem(locks.clone())
            .build_handler();
        Ok(Self {
            operations: Default::default(),
            invitations: Default::default(),
            groups,
            host: Mutex::new(None),
            compatibility:Mutex::new(None),
            failures:Mutex::new(Default::default()),
            challenges: Mutex::new(HashMap::new()),
            auth: Auth::new(data)?,
            uploads,
            storage,
            dav,
            locks,
            mutations: tokio::sync::RwLock::new(()),
            activity: Default::default(),
            thumbnails: Arc::new(tokio::sync::Semaphore::new(3)),
            cache: Mutex::new(HashMap::new()),
            recycle_bin_access: std::sync::atomic::AtomicBool::new(true),
            recycle_plans: Default::default(),
        })
    }
    async fn unlocked(&self, path: &str, a: &Access) -> Result<()> {
        let encoded = encode_path(path);
        let path = DavPath::new(&encoded).map_err(|_| Error::new("invalid_path", "无效路径"))?;
        self.locks
            .check(&path, Some(&a.id), false, true, &[])
            .await
            .map_err(|_| Error::new("locked", "文件被 WebDAV 客户端锁定，请先解锁"))
    }
    async fn mutation_node(&self, path: &str, a: &Access, follow_final: bool, legacy: bool) -> Result<Node> {
        let node = self.storage.mutation_node(path, follow_final, legacy)?;
        self.unlocked(&node.canonical_path(), a).await?;
        Ok(node)
    }
    fn invalidate(&self) {
        self.cache.lock().unwrap().clear();
    }
}
impl IntoResponse for Error {
    fn into_response(self) -> Response {
        let status = match self.code {
            "unauthorized" => 401,
            "forbidden"
            | "invalid_path"
            | "compatibility_permission_required"
            | "compatibility_disabled"
            | "recycle_bin_disabled" => 403,
            "not_found" => 404,
            "conflict" | "offset_mismatch" => 409,
            "precondition_failed"=>412,
            "precondition_required"=>428,
            "locked" => 423,
            "too_large" => 413,
            "expired" => 410,
            "busy" => 429,
            "timeout" => 408,
            "invalid_request" | "invalid_group" | "confirmation_required" => 400,
            "unsupported" => 501,
            _ => 500,
        };
        let mut response = (
            StatusCode::from_u16(status).unwrap(),
            Json(serde_json::json!({"error":{"code":self.code,"message":self.message}})),
        )
            .into_response();
        if status == 401 {
            response.headers_mut().insert(
                "WWW-Authenticate",
                HeaderValue::from_static("Basic realm=\"RHFiles\", charset=\"UTF-8\""),
            );
        }
        response
    }
}
fn encode_path(path: &str) -> String {
    path.split('/')
        .map(|s| {
            percent_encoding::utf8_percent_encode(s, percent_encoding::NON_ALPHANUMERIC).to_string()
        })
        .collect::<Vec<_>>()
        .join("/")
}
fn bad(message: &str) -> Error {
    Error::new("invalid_request", message)
}
fn query<T: serde::de::DeserializeOwned>(request: &Request) -> Result<T> {
    axum::extract::Query::<T>::try_from_uri(request.uri())
        .map(|q| q.0)
        .map_err(|_| bad("参数无效"))
}
async fn json<T: serde::de::DeserializeOwned>(request: Request) -> Result<T> {
    json_limit(request, 16384).await
}
async fn json_limit<T: serde::de::DeserializeOwned>(request: Request, limit: usize) -> Result<T> {
    let bytes = tokio::time::timeout(
        Duration::from_secs(15),
        to_bytes(request.into_body(), limit),
    )
    .await
    .map_err(|_| Error::new("timeout", "请求正文超时"))?
    .map_err(|_| bad("请求过大或不完整"))?;
    serde_json::from_slice(&bytes).map_err(|_| bad("JSON 参数无效"))
}
fn header<'a>(request: &'a Request, name: &str) -> Option<&'a str> {
    request.headers().get(name).and_then(|v| v.to_str().ok())
}
fn request_authority(request:&Request)->Option<axum::http::uri::Authority>{
    // HTTP/2 carries :authority in the URI, and need not send a Host header.
    request.uri().authority().cloned().or_else(||header(request,"Host").and_then(|v|v.parse().ok()))
}
fn same_destination(request:&Request,destination:&axum::http::Uri)->bool{
    destination.scheme_str().is_none_or(|scheme|scheme=="https")&&destination.authority().is_none_or(|to|request_authority(request).is_some_and(|from|from.host().eq_ignore_ascii_case(to.host())&&from.port_u16().unwrap_or(443)==to.port_u16().unwrap_or(443)))
}
#[cfg(test)]mod destination_tests{
    use super::*;
    #[test]fn http2_authority_and_http1_host_identify_the_same_tls_destination(){
        for request in [Request::builder().uri("https://host.ts.net:39129/dav/Files/a").body(Body::empty()).unwrap(),Request::builder().uri("/dav/Files/a").header("Host","host.ts.net:39129").body(Body::empty()).unwrap()]{
            assert!(same_destination(&request,&"https://HOST.ts.net:39129/dav/Files/b".parse().unwrap()));
            assert!(same_destination(&request,&"/dav/Files/b".parse().unwrap()));
            for target in ["https://other.ts.net:39129/dav/Files/b","https://host.ts.net:443/dav/Files/b","http://host.ts.net:39129/dav/Files/b"]{assert!(!same_destination(&request,&target.parse().unwrap()),"{target}");}
        }
    }
}
fn number(request: &Request, name: &str) -> Result<u64> {
    header(request, name)
        .ok_or_else(|| bad("缺少上传长度或偏移"))?
        .parse()
        .map_err(|_| bad("无效上传长度或偏移"))
}
fn tus(mut response: Response) -> Response {
    response
        .headers_mut()
        .insert("Tus-Resumable", HeaderValue::from_static("1.0.0"));
    response
        .headers_mut()
        .insert("Cache-Control", HeaderValue::from_static("no-store"));
    response
}
fn idle_limited(body: Body, http2: bool) -> Body {
    Body::from_stream(futures_util::stream::unfold(
        Some(body.into_data_stream()),
        move |state| async move {
            let mut stream = state?;
            match tokio::time::timeout(Duration::from_secs(120), stream.next()).await {
                Ok(Some(Ok(bytes))) => Some((Ok(bytes), Some(stream))),
                Ok(Some(Err(error))) => Some((Err(std::io::Error::other(error)), None)),
                Ok(None) => {
                    // hyper maps an HTTP/2 RST_STREAM(CANCEL) to Poll::Ready(None)
                    // before END_STREAM arrives. Never commit a truncated upload.
                    if http2 && !stream.is_end_stream() {
                        Some((
                            Err(std::io::Error::new(
                                std::io::ErrorKind::UnexpectedEof,
                                "http2 upload stream reset before END_STREAM",
                            )),
                            None,
                        ))
                    } else {
                        None
                    }
                }
                Err(_) => Some((
                    Err(std::io::Error::new(
                        std::io::ErrorKind::TimedOut,
                        "upload idle timeout",
                    )),
                    None,
                )),
            }
        },
    ))
}

pub async fn dispatch(AxumState(state): AxumState<Arc<State>>, mut request: Request) -> Response {
    if let Some(peer) = request
        .extensions()
        .get::<axum::extract::ConnectInfo<std::net::SocketAddr>>()
    {
        let local = crate::network_scope::allowed(peer.0.ip());
        if !local {
            return Error::new("forbidden", "仅接受本机、局域网或 Tailscale 地址连接")
                .into_response();
        }
    } else {
        return Error::new("forbidden", "缺少连接来源").into_response();
    }
    // Metadata polling must not indefinitely postpone an idle update. Actual
    // content reads, uploads and filesystem mutations restart the quiet period.
    let path=request.uri().path();
    let transfer=if path=="/dav"||path.starts_with("/dav/") { !matches!(request.method().as_str(),"OPTIONS"|"PROPFIND"|"HEAD") }
        else { matches!(path,"/api/v1/content"|"/api/v1/thumbnail")&&request.method()==Method::GET
            || path.starts_with("/api/v1/uploads")&&!matches!(request.method().as_str(),"HEAD"|"OPTIONS")
            || crate::operations::supported(path) };
    let permit = match state.activity.begin(transfer) {
        Ok(p) => p,
        Err(error) => return error.into_response(),
    };
    request.extensions_mut().insert(permit.clone());
    let upload = request.uri().path().starts_with("/api/v1/uploads");
    let failure_path=request.uri().path().to_string();let failure_method=request.method().as_str().to_string();
    let destination=header(&request,"Destination").and_then(|v|v.parse::<axum::http::Uri>().ok());
    let host=request_authority(&request);
    // Record only structural header information, never credentials or lock tokens.
    let conditionals=serde_json::json!({"ifMatch":request.headers().contains_key("If-Match"),"if":request.headers().contains_key("If"),"overwrite":request.headers().contains_key("Overwrite"),"destinationScheme":destination.as_ref().and_then(|v|v.scheme_str()),"destinationPort":destination.as_ref().and_then(|v|v.port_u16()),"hostPort":host.as_ref().and_then(|v|v.port_u16()),"sameHost":destination.as_ref().and_then(|v|v.host()).zip(host.as_ref().map(|v|v.host())).map(|(a,b)|a.eq_ignore_ascii_case(b))});
    let failure_state=state.clone();let mut failure_code="webdav_response";
    // A disconnected client must not release update admission while its write
    // or spawn_blocking filesystem operation is still finishing.
    let work_permit=permit.clone();
    let work=tokio::spawn(async move {let _permit=work_permit;handle(state,request).await});
    let mut response = match work.await {
        Ok(Ok(r)) => r,
        Ok(Err(e)) => {failure_code=e.code;e.into_response()},
        Err(_) => Error::new("internal","文件请求异常结束").into_response(),
    };
    if (failure_path=="/dav"||failure_path.starts_with("/dav/"))&&response.status().is_client_error()||failure_path.starts_with("/dav/")&&response.status().is_server_error(){
        let mut failures=failure_state.failures.lock().unwrap();if failures.len()>=64{failures.pop_front();}failures.push_back(serde_json::json!({"timeMs":now_ms(),"method":failure_method,"path":failure_path.chars().take(512).collect::<String>(),"status":response.status().as_u16(),"code":failure_code,"conditionals":conditionals}));
    }
    if upload {
        response = tus(response);
    }
    response.headers_mut().insert(
        "X-Content-Type-Options",
        HeaderValue::from_static("nosniff"),
    );
    response
        .headers_mut()
        .insert("Referrer-Policy", HeaderValue::from_static("no-referrer"));
    response
        .headers_mut()
        .insert("Cache-Control", HeaderValue::from_static("no-store"));
    // Hold the request permit until a streamed download finishes, not merely
    // until its headers are emitted. Credentials are never accepted in URLs.
    let (parts, body) = response.into_parts();
    let mut stream = body.into_data_stream();
    let guarded = async_stream_body(permit, &mut stream);
    Response::from_parts(parts, guarded)
}
fn async_stream_body(
    permit: Arc<crate::activity::RequestActivity>,
    stream: &mut axum::body::BodyDataStream,
) -> Body {
    // Move the stream out so the response owns both stream and permit.
    let stream = std::mem::replace(stream, Body::empty().into_data_stream());
    Body::from_stream(futures_util::stream::unfold(
        (stream, permit),
        |(mut stream, permit)| async move { stream.next().await.map(|item| (item, (stream, permit))) },
    ))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PathQuery {
    path: String,
    #[serde(default)]
    revision: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ListQuery {
    #[serde(default = "root")]
    path: String,
    #[serde(default)]
    offset: usize,
    #[serde(default = "limit")]
    limit: usize,
    revision: Option<String>,
}
fn root() -> String {
    "/".into()
}
fn limit() -> usize {
    200
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Mutation {
    path: String,
    destination: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct CheckedMutation { path:String, destination:Option<String>, revision:String, target_revision:Option<String> }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct GroupChallenge {
    group_id: String,
    device_id: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct GroupSession {
    group_id: String,
    nonce: String,
    packet: crate::groups::Packet,
    proof: crate::groups::Signed,
}

async fn handle(s: Arc<State>, r: Request) -> Result<Response> {
    let path=r.uri().path();
    let submit=r.method()==Method::POST&&crate::operations::supported(path)&&r.headers().contains_key(crate::operations::HEADER);
    let lookup=r.method()==Method::GET&&path.starts_with(crate::operations::PREFIX);
    if !submit&&!lookup{return handle_direct(s,r).await;}
    if r.headers().contains_key("Origin"){return Err(Error::new("forbidden","不接受跨站请求"));}
    let a=s.auth.authenticate_grouped(header(&r,"Authorization"),r.method().as_str(),Some(&s.groups))?;
    a.check(false,false)?;
    if a.compatibility_binding.is_some(){return Err(Error::new("forbidden","兼容凭据仅能用于 WebDAV"));}
    if lookup{return Ok(s.operations.lookup(path.strip_prefix(crate::operations::PREFIX).unwrap(),&a.id)?.wait_response(Duration::from_secs(5)).await);}
    let id=header(&r,crate::operations::HEADER).ok_or_else(||bad("操作标识无效"))?.to_owned();
    let endpoint=path.to_owned();
    let (parts,body)=r.into_parts();
    let body_limit = if endpoint == "/api/v1/recycle-bin/restore" {
        2 * 1024 * 1024
    } else {
        65536
    };
    let bytes=axum::body::to_bytes(body,body_limit).await.map_err(|_|bad("操作参数过大"))?;
    let digest=format!("{:x}",Sha256::digest([endpoint.as_bytes(),b"\0",bytes.as_ref()].concat()));
    let (receipt,fresh)=s.operations.submit(&id,&a.id,&digest)?;
    if fresh {
        let receipt=receipt.clone();
        let activity=parts.extensions.get::<Arc<crate::activity::RequestActivity>>().cloned();
        // Own the execution independently of the HTTP request/connection.
        tokio::spawn(async move {
            let _activity=activity;
            let work=tokio::spawn(async move {handle_direct(s,Request::from_parts(parts,Body::from(bytes))).await});
            let response=match work.await {Ok(Ok(r))=>r,Ok(Err(e))=>e.into_response(),Err(_)=>Error::new("internal","远端任务异常结束，请核对结果；未重放操作").into_response()};
            let status=response.status();
            match axum::body::to_bytes(response.into_body(),8*1024*1024).await {
                Ok(bytes)=>receipt.finish(status,bytes),
                Err(_)=>receipt.finish(StatusCode::INTERNAL_SERVER_ERROR,bytes::Bytes::from_static(b"{\"error\":{\"code\":\"receipt_unavailable\"}}")),
            }
        });
    }
    Ok(receipt.wait_response(Duration::from_millis(150)).await)
}

fn capabilities_json(s: &State, permissions: Permissions) -> serde_json::Value {
    let recycle_bin_access = s
        .recycle_bin_access
        .load(std::sync::atomic::Ordering::Acquire);
    serde_json::json!({
        "protocol": 1,
        "name": "RHFiles",
        "permissions": permissions,
        "features": ["list","stat","range","versioned-ranges-sha256","mkdir","rename","delete","tus","direct-stream-upload","webdav","image-thumbnails","checked-mutations","async-mutation-receipts","batch-recycle","remote-recycle-bin","webdav-client-grant","symlink-mutations","conditional-uploads"],
        "recycleBin": true,
        "recycleBinAccess": recycle_bin_access,
        "windowsCompatibility": s.compatibility.lock().unwrap().clone(),
        "overwrite": false,
        "webdav": "/dav/",
        "uploads": "/api/v1/uploads",
        "maxUpload": MAX_UPLOAD
    })
}

fn hash_listing(entries: &[Entry]) -> String {
    let mut hasher = ring::digest::Context::new(&ring::digest::SHA256);
    hasher.update(&(entries.len() as u64).to_le_bytes());
    for entry in entries {
        hasher.update(&(entry.path.len() as u32).to_le_bytes());
        hasher.update(entry.path.as_bytes());
        hasher.update(&(entry.revision.len() as u32).to_le_bytes());
        hasher.update(entry.revision.as_bytes());
        let flags = (entry.is_dir as u8)
            | ((entry.readonly as u8) << 1)
            | ((entry.is_hidden as u8) << 2)
            | ((entry.is_system as u8) << 3);
        hasher.update(&[flags]);
        hasher.update(&entry.size.to_le_bytes());
        hasher.update(&entry.modified_ms.to_le_bytes());
        hasher.update(&entry.created_ms.to_le_bytes());
        match &entry.link_revision {
            Some(rev) => {
                hasher.update(&[1]);
                hasher.update(&(rev.len() as u32).to_le_bytes());
                hasher.update(rev.as_bytes());
            }
            None => hasher.update(&[0]),
        }
        hasher.update(&[match entry.link_target_available {
            Some(true) => 2,
            Some(false) => 1,
            None => 0,
        }]);
        if let Some(is_volume) = entry.is_volume_root {
            let name = entry.volume_name.as_deref().unwrap_or_default();
            hasher.update(&[is_volume as u8]);
            hasher.update(&(name.len() as u32).to_le_bytes());
            hasher.update(name.as_bytes());
        }
        for space in [entry.total_bytes, entry.free_bytes] {
            match space {
                Some(v) => {
                    hasher.update(&[1]);
                    hasher.update(&v.to_le_bytes());
                }
                None => hasher.update(&[0]),
            }
        }
    }
    crate::content::hex_digest(hasher.finish())
}

async fn handle_direct(s: Arc<State>, mut r: Request) -> Result<Response> {
    let path = r.uri().path().to_owned();
    let method = r.method().clone();
    // Refuse browser cross-origin writes, including Basic-authenticated ones.
    // Native clients and normal WebDAV clients omit Origin. There is no CORS.
    if r.headers().contains_key("Origin") {
        return Err(Error::new("forbidden", "不接受跨站请求"));
    }
    if path == "/api/v1/pair" {
        return Err(Error::new("not_found", "独立配对已移除，请使用设备组"));
    }
    if path == "/api/v1/groups/invitations/redeem" && method == Method::POST {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Redeem {
            token: String,
            request: crate::groups::Signed,
        }
        let p: Redeem = json(r).await?;
        return Ok(Json(s.invitations.redeem(&s.groups, &p.token, &p.request)?).into_response());
    }
    if path == "/api/v1/groups/challenge" && method == Method::POST {
        let p: GroupChallenge = json(r).await?;
        if p.device_id.len() != 64 || !p.device_id.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(bad("设备身份无效"));
        }
        s.groups.packet(&p.group_id)?;
        let mut challenges = s.challenges.lock().unwrap();
        challenges.retain(|_, v| v.0 > Instant::now());
        if challenges.len() >= 256 {
            return Err(Error::new("busy", "身份挑战过多，请稍后重试"));
        }
        let nonce = random()?;
        challenges.insert(
            nonce.clone(),
            (
                Instant::now() + Duration::from_secs(60),
                p.group_id,
                p.device_id,
            ),
        );
        return Ok(Json(serde_json::json!({"nonce":nonce})).into_response());
    }
    if path == "/api/v1/groups/session" && method == Method::POST {
        let p: GroupSession = json_limit(r, crate::groups::MAX_PACKET + 16384).await?;
        let challenge = s
            .challenges
            .lock()
            .unwrap()
            .remove(&p.nonce)
            .ok_or_else(|| Error::new("unauthorized", "身份挑战已失效，请重试"))?;
        if challenge.0 <= Instant::now()
            || challenge.1 != p.group_id
            || crate::groups::key_id(&p.proof.read()?.key) != challenge.2
        {
            return Err(Error::new("unauthorized", "身份挑战不匹配"));
        }
        let fingerprint = s
            .host
            .lock()
            .unwrap()
            .as_ref()
            .ok_or_else(|| bad("电脑服务未启动"))?
            .fingerprint
            .clone();
        let (peer, _) =
            s.groups
                .authenticate(&p.group_id, &p.packet, &p.proof, &p.nonce, &fingerprint)?;
        let credential = s.auth.group_session(s.groups.clone(), &p.group_id, &peer)?;
        let capabilities = s
            .groups
            .access(&p.group_id, &peer, true)
            .ok()
            .map(|permissions| capabilities_json(&s, permissions));
        let mut body = serde_json::json!({
            "credential": credential,
            "packet": s.groups.packet(&p.group_id)?,
            "serverProof": s.groups.server_proof(&p.group_id, &p.nonce, &fingerprint)?
        });
        if let Some(caps) = capabilities {
            body["capabilities"] = caps;
        }
        return Ok(Json(body).into_response());
    }
    let mut a = s
        .auth
        .authenticate_grouped(header(&r, "Authorization"), method.as_str(), Some(&s.groups))?;
    a.edit_revision=None;a.committed_entry=Arc::new(Mutex::new(None));
    if a.compatibility_binding.is_some() && path!="/dav" && !path.starts_with("/dav/") { return Err(Error::new("forbidden","兼容凭据仅能用于 WebDAV")); }
    if path == "/api/v1/groups/state" && method == Method::GET {
        let (_, group, _, _, _) = a
            .group
            .as_ref()
            .ok_or_else(|| Error::new("forbidden", "需要设备组身份"))?;
        return Ok(Json(s.groups.packet(group)?).into_response());
    }
    a.check(false, false)?;
    if path=="/api/v1/webdav/client-grant"&&method==Method::POST {
        // The authenticated group identity may request access only for itself.
        // It cannot choose another group/member or enable the owner's gateway.
        let (_,group,peer,_,_)=a.group.as_ref().ok_or_else(||Error::new("forbidden","需要设备组身份"))?;
        let gateway=s.compatibility.lock().unwrap().clone().ok_or_else(||Error::new("compatibility_disabled","对方尚未启用 Windows HTTPS 兼容入口"))?;
        let mut credentials=s.auth.compatibility_client_grant(s.groups.clone(),group,peer)?;
        credentials["gateway"]=gateway;return Ok(Json(credentials).into_response());
    }
    let writing = !matches!(method, Method::GET | Method::HEAD | Method::OPTIONS)
        && method.as_str() != "PROPFIND";
    let locking = matches!(method.as_str(), "LOCK" | "UNLOCK");
    let _exclusive = if locking {
        Some(s.mutations.write().await)
    } else {
        None
    };
    let _mutation = if writing && !locking {
        Some(s.mutations.read().await)
    } else {
        None
    };
    if writing {
        s.invalidate();
    }
    if path == "/dav" || path.starts_with("/dav/") {
        let raw = path.strip_prefix("/dav").unwrap();
        let raw = if raw.is_empty() { "/" } else { raw };
        let decoded = percent_encoding::percent_decode_str(raw)
            .decode_utf8()
            .map_err(|_| Error::new("invalid_path", "路径不是 UTF-8"))?;
        crate::storage::components(&decoded)?;
        if decoded.contains("//")
            || raw.to_ascii_lowercase().contains("%2f")
            || raw.to_ascii_lowercase().contains("%5c")
        {
            return Err(Error::new("invalid_path", "不接受路径分隔符别名"));
        }
        if method == Method::DELETE {
            a.check(false, true)?;
            s.storage.node(&decoded)?.require_child()?;
        } else if writing {
            a.check(true, false)?;
        }
        if method.as_str() == "MOVE" {
            s.storage.node(&decoded)?.require_child()?;
        }
        // Infinity PROPFIND is unbounded; clients can enumerate one level at a
        // time. PUT is streamed by dav-server and staged atomically by DavFs.
        if method.as_str() == "PROPFIND"
            && header(&r, "Depth").unwrap_or("infinity") != "0"
            && header(&r, "Depth") != Some("1")
        {
            return Err(bad("PROPFIND 仅支持 Depth 0 或 1"));
        }
        if matches!(method.as_str(), "PROPFIND" | "PROPPATCH" | "LOCK") {
            let (parts, body) = r.into_parts();
            let bytes = tokio::time::timeout(Duration::from_secs(15), to_bytes(body, 65536))
                .await
                .map_err(|_| Error::new("timeout", "WebDAV 请求正文超时"))?
                .map_err(|_| bad("WebDAV XML 请求过大"))?;
            r = Request::from_parts(parts, Body::from(bytes));
        }
        if matches!(method.as_str(), "COPY" | "MOVE") {
            let destination = header(&r, "Destination")
                .ok_or_else(|| bad("缺少目标路径"))?
                .parse::<axum::http::Uri>()
                .map_err(|_| bad("目标地址无效"))?;
            if !same_destination(&r,&destination) {
                return Err(Error::new("forbidden", "不允许跨服务器目标地址"));
            }
            let target = destination
                .path()
                .strip_prefix("/dav/")
                .map(|v| format!("/{v}"))
                .ok_or_else(|| Error::new("invalid_path", "目标必须位于 WebDAV 共享内"))?;
            let target = percent_encoding::percent_decode_str(&target)
                .decode_utf8()
                .map_err(|_| Error::new("invalid_path", "目标路径不是 UTF-8"))?;
            if destination.path().to_ascii_lowercase().contains("%2f")
                || destination.path().to_ascii_lowercase().contains("%5c")
            {
                return Err(Error::new("invalid_path", "不接受目标路径分隔符别名"));
            }
            s.storage.node(&target)?.require_child()?;
            let source_key = crate::locks::resource_key(&decoded);
            let target_key = crate::locks::resource_key(&target);
            if s.storage.stat(&decoded)?.is_dir
                && (target_key == source_key || target_key.starts_with(&format!("{source_key}/")))
            {
                return Err(Error::new(
                    "forbidden",
                    "不能把文件夹复制或移动到自身或其子目录",
                ));
            }
            // Overwrite:F is unconditional in v1, even if a third-party client
            // sends Overwrite:T. The filesystem additionally enforces it.
            r.headers_mut()
                .insert("Overwrite", HeaderValue::from_static("F"));
        }
        let mut edit_lock=None;
        if method == Method::PUT {
            if let Ok(entry)=s.storage.stat(&decoded){
                if entry.is_dir{return Err(Error::new("conflict","不能用文件覆盖文件夹"));}
                if let Some(condition)=header(&r,"If"){let target=DavPath::new(&encode_path(&decoded)).map_err(|_|bad("无效路径"))?;edit_lock=s.locks.edit_version(&target,&a.id,condition).await;}
                let if_match=header(&r,"If-Match").map(str::trim);
                let matched=if_match.filter(|value|*value==format!("\"{}\"",entry.revision));
                if matched.is_some(){a.edit_revision=Some(entry.revision);}
                else if header(&r,"If").is_some(){
                    a.edit_revision=edit_lock.as_ref().map(|(_,revision)|revision.clone());
                    if a.edit_revision.as_deref()!=Some(&entry.revision){return Err(Error::new("precondition_failed","文件锁创建后原文件已变化，未覆盖"));}
                }else if matches!(if_match,None|Some("*")) && a.compatibility_binding.is_some()
                    && r.extensions().get::<crate::webdav_compat::TrustedGateway>().is_some() {
                    // Windows WebClient can send a PUT without an ETag (or with
                    // If-Match: *) and without a lock. Capture the live revision
                    // now so the staged write still fails if the file changes
                    // before commit.
                    a.edit_revision=Some(entry.revision);
                }else{return Err(Error::new(if if_match.is_some(){"precondition_failed"}else{"precondition_required"},"修改已有文件需要匹配的强 ETag 或本成员的独占文件锁，未覆盖"));}
            }
            if header(&r, "Content-Length")
                .and_then(|v| v.parse::<u64>().ok())
                .is_some_and(|n| n > MAX_UPLOAD)
            {
                return Err(Error::new("too_large", "文件超过上传上限"));
            }
            let http2 = r.version() == axum::http::Version::HTTP_2;
            let (parts, body) = r.into_parts();
            r = Request::from_parts(parts, idle_limited(body, http2));
        }
        let principal = a.id.clone();
        let lock_revision=if method.as_str()=="LOCK"{s.storage.stat(&decoded).ok().map(|e|e.revision)}else{None};
        let committed=a.committed_entry.clone();
        let response = s.dav.handle_guarded(r, principal, a).await;
        let decoded_key = crate::locks::resource_key(&decoded);
        if method==Method::PUT&&response.status().is_success(){if let Some((token,previous))=edit_lock{if let Some((target,revision))=committed.lock().unwrap().as_ref(){if crate::locks::resource_key(target)==decoded_key{s.locks.advance_version(&token,&previous,revision);}}}}
        if method.as_str()=="LOCK"&&response.status().is_success(){
            if let Some(token)=response.headers().get("Lock-Token").and_then(|v|v.to_str().ok()).and_then(|v|v.strip_prefix('<')).and_then(|v|v.strip_suffix('>')){
                if let Some(revision)=lock_revision.or_else(||committed.lock().unwrap().as_ref().filter(|(path,_)|crate::locks::resource_key(path)==decoded_key).map(|(_,revision)|revision.clone())){s.locks.remember_version(token,&revision);}
            }
        }
        return Ok(response.map(Body::new));
    }
    // An older client may recursively delete the children of a selected
    // directory link. Only link-aware clients can mutate paths through links.
    let legacy = header(&r, "X-RHFiles-Link-Operations") != Some("1");
    match (method.as_str(),path.as_str()) {
        ("GET","/api/v1/capabilities")=>Ok(Json(capabilities_json(&s, a.permissions)).into_response()),
        ("GET","/api/v1/list")=>{
            let q:ListQuery=query(&r)?;if q.limit==0||q.limit>2000{return Err(bad("limit 必须在 1–2000 之间"));}
            let cached=s.cache.lock().unwrap().get(&q.path).filter(|c|header(&r,"Cache-Control")!=Some("no-cache")&&c.0.elapsed()<Duration::from_secs(2)).cloned();
            let (_,revision,entries)=if let Some(c)=cached{c}else{
                let storage=s.storage.clone();let path=q.path.clone();let entries=tokio::task::spawn_blocking(move||storage.device_list(&path)).await.map_err(|_|Error::new("internal","读取目录失败"))??;
                a.check(false,false)?;
                let revision=hash_listing(&entries);let c=(Instant::now(),revision,Arc::new(entries));
                let mut cache=s.cache.lock().unwrap();let bytes=|entries:&Vec<Entry>|entries.iter().map(|e|e.path.len()+e.name.len()+e.revision.len()+128).sum::<usize>();
                if cache.len()>=64||cache.values().map(|v|bytes(&v.2)).sum::<usize>()+bytes(&c.2)>64*1024*1024{cache.clear();}cache.insert(q.path.clone(),c.clone());c
            };
            if q.revision.is_some_and(|v|v!=revision){return Err(Error::new("conflict","目录已变化，请从第一页重新读取"));}
            let total=entries.len();let entries=entries.iter().skip(q.offset).take(q.limit).cloned().collect();a.check(false,false)?;Ok(Json(Listing{path:q.path,offset:q.offset,total,revision,entries}).into_response())
        },
        ("GET","/api/v1/stat")=>{
            let q:PathQuery=query(&r)?;let storage=s.storage.clone();let reader=a.clone();
            let value=tokio::task::spawn_blocking(move||->Result<serde_json::Value>{
                let entry=storage.device_stat(&q.path)?;
                let read=if entry.is_dir||entry.link_target_available==Some(false){None}else{
                    let file=storage.device_open_read(&q.path)?;
                    if crate::connection::file_revision(&file).map_err(|_|Error::new("io_error","无法读取文件身份"))?!=entry.revision{return Err(Error::new("conflict","读取文件信息时源文件发生变化"));}
                    match crate::content::authorized_revision(&reader,&file){Ok(revision)=>Some(revision),Err(error)if error.code=="unsupported"=>None,Err(error)=>return Err(error)}
                };
                let mut value=serde_json::to_value(entry).map_err(|_|Error::new("internal","文件信息无效"))?;
                if let Some(read)=read{value["readRevision"]=read.into();}Ok(value)
            }).await.map_err(|_|Error::new("internal","无法读取文件信息"))??;
            a.check(false,false)?;Ok(Json(value).into_response())
        },
        ("GET"|"HEAD","/api/v1/content")=>{
            let q:PathQuery=query(&r)?;
            if let Some(revision)=q.revision{return crate::content::response(s.storage.clone(),a,r,q.path,revision).await;}
            let storage=s.storage.clone();let source=q.path.clone();
            tokio::task::spawn_blocking(move||storage.device_open_read(&source)).await.map_err(|_|Error::new("internal","无法打开源文件"))??;
            *r.uri_mut()=format!("/dav{}",encode_path(&q.path)).parse().map_err(|_|bad("路径无效"))?;
            let mut access=a;access.device_read=true;
            let principal=access.id.clone();Ok(s.dav.handle_guarded(r,principal,access).await.map(Body::new))
        },
        ("GET","/api/v1/thumbnail")=>{
            let _permit=tokio::time::timeout(Duration::from_secs(10),s.thumbnails.clone().acquire_owned()).await.map_err(|_|Error::new("busy","缩略图队列繁忙，请稍后重试"))?.map_err(|_|Error::new("busy","服务正在停止"))?;
            let q:PathQuery=query(&r)?;let storage=s.storage.clone();
            let bytes=tokio::task::spawn_blocking(move||->Result<Vec<u8>>{
                let file=storage.device_open_read(&q.path)?;if file.metadata()?.len()>32*1024*1024{return Err(Error::new("too_large","图片过大，请直接预览"));}
                let mut reader=image::ImageReader::new(std::io::BufReader::new(file)).with_guessed_format()?;
                let mut limits=image::Limits::default();limits.max_alloc=Some(64*1024*1024);limits.max_image_width=Some(32768);limits.max_image_height=Some(32768);reader.limits(limits);
                let image=reader.decode().map_err(|_|Error::new("unsupported","暂不支持此图片缩略图"))?.thumbnail(320,320);
                let mut output=std::io::Cursor::new(Vec::new());image.write_to(&mut output,image::ImageFormat::Png).map_err(|_|Error::new("internal","缩略图生成失败"))?;Ok(output.into_inner())
            }).await.map_err(|_|Error::new("internal","缩略图生成失败"))??;
            a.check(false,false)?;Ok(([("Content-Type","image/png")],bytes).into_response())
        },
        ("POST","/api/v1/recycle-batch-checked")=>{
            #[derive(Deserialize)] #[serde(deny_unknown_fields)] struct Item {path:String,revision:Option<String>}
            #[derive(Deserialize)] #[serde(deny_unknown_fields)] struct Batch {entries:Vec<Item>}
            let m:Batch=json(r).await?;
            if m.entries.is_empty()||m.entries.len()>64{return Err(bad("回收站每批须为 1–64 项"));}
            a.check(false,true)?;
            let mut names=Vec::new();
            let mut nodes=Vec::new();
            for item in m.entries {
                if item.revision.as_ref().is_some_and(|v|v.is_empty()||v.len()>256){return Err(bad("文件版本无效"));}
                let node=s.mutation_node(&item.path,&a,false,legacy).await?;node.require_child()?;
                let key=node.canonical_path();
                let key=if cfg!(windows){key.to_lowercase()}else{key};
                if names.iter().any(|p:&String|p==&key||p.starts_with(&(key.clone()+"/"))||key.starts_with(&(p.clone()+"/"))){return Err(bad("批次不能包含重复或嵌套的来源"));}
                names.push(key);nodes.push((item,node));
            }
            let storage=s.storage.clone();let owner=a.id.clone();
            let result=tokio::task::spawn_blocking(move||{
                // Capture all revisions before touching any source. A selected
                // revision, when supplied, is never replaced by a fresh one.
                let plan=nodes.into_iter().map(|(item,node)|{
                    let stamp=node.stat().and_then(|e|{
                        if item.revision.as_ref().is_some_and(|r|r!=&e.revision){Err(Error::new("conflict","源文件已变化，文件已保留"))}else{Ok(e.revision)}
                    });(item.path,node,stamp)
                }).collect::<Vec<_>>();
                let mut recycled=Vec::new();let mut errors=Vec::new();
                for (path,node,stamp) in plan {
                    let access=a.clone();
                    match stamp.and_then(|revision|storage.recycle_node(node,&revision,&owner,move||access.check(false,true))) {
                        Ok(receipt)=>recycled.push(serde_json::json!({"path":path,"receipt":receipt})),
                        Err(error)=>errors.push(serde_json::json!({"path":path,"code":error.code,"message":error.message})),
                    }
                }
                serde_json::json!({"recycled":recycled,"errors":errors})
            }).await.map_err(|_|Error::new("internal","批量回收操作异常结束，请核对目标；未重复执行"))?;
            s.invalidate();Ok(Json(result).into_response())
        },
        ("POST","/api/v1/recycle-checked")=>{
            let m:CheckedMutation=json(r).await?;
            if m.revision.is_empty() || m.revision.len()>256 || m.destination.is_some() || m.target_revision.is_some() {return Err(bad("回收站操作参数无效"));}
            a.check(false,true)?;let node=s.mutation_node(&m.path,&a,false,legacy).await?;
            let storage=s.storage.clone();
            let owner=a.id.clone();
            let result=tokio::task::spawn_blocking(move||storage.recycle_node(node,&m.revision,&owner,move||a.check(false,true))).await.map_err(|_|Error::new("internal","移入回收站失败"))?;
            s.invalidate();Ok(Json(serde_json::json!({"receipt":result?})).into_response())
        },
        ("POST","/api/v1/recycle-restore")=>{
            #[derive(Deserialize)] #[serde(deny_unknown_fields)] struct Restore {receipt:String}
            let m:Restore=json(r).await?;
            if m.receipt.len()!=43||!m.receipt.bytes().all(|c|c.is_ascii_alphanumeric()||b"_-".contains(&c)){return Err(bad("回收站撤销标识无效"));}
            a.check(true,false)?;
            let path=s.storage.recycled_path(&m.receipt,&a.id)?;
            s.unlocked(&path,&a).await?;
            let storage=s.storage.clone();let owner=a.id.clone();
            let result=tokio::task::spawn_blocking(move||storage.restore_recycled(&m.receipt,&owner,move||a.check(true,false))).await.map_err(|_|Error::new("internal","回收站还原失败"))?;
            s.invalidate();Ok(Json(result?).into_response())
        },
        ("GET","/api/v1/recycle-bin/list")=>{
            if !s.recycle_bin_access.load(std::sync::atomic::Ordering::Acquire) {
                return Err(Error::new("recycle_bin_disabled", "对方未开放远程回收站访问"));
            }
            a.check(false,false)?;
            let storage=s.storage.clone();
            let snapshot=tokio::task::spawn_blocking(move||crate::recycle::list(&storage))
                .await
                .map_err(|_|Error::new("internal","读取回收站失败"))??;
            a.check(false,false)?;
            Ok(Json(snapshot).into_response())
        },
        ("POST","/api/v1/recycle-bin/restore")=>{
            if !s.recycle_bin_access.load(std::sync::atomic::Ordering::Acquire) {
                return Err(Error::new("recycle_bin_disabled", "对方未开放远程回收站访问"));
            }
            #[derive(Deserialize)]
            #[serde(rename_all="camelCase",deny_unknown_fields)]
            struct RestoreBin {
                ids: Vec<String>,
                policy: crate::recycle::RestorePolicy,
            }
            let m:RestoreBin=json_limit(r,2*1024*1024).await?;
            crate::recycle::validate_ids(&m.ids)?;
            a.check(true,false)?;
            let storage=s.storage.clone();
            let outcome=tokio::task::spawn_blocking(move||{
                crate::recycle::restore_items(&storage,m.ids,m.policy,move||a.check(true,false))
            }).await.map_err(|_|Error::new("internal","回收站恢复失败"))??;
            s.invalidate();
            Ok(Json(outcome).into_response())
        },
        ("POST","/api/v1/recycle-bin/prepare-delete")=>{
            if !s.recycle_bin_access.load(std::sync::atomic::Ordering::Acquire) {
                return Err(Error::new("recycle_bin_disabled", "对方未开放远程回收站访问"));
            }
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Prepare { ids: Vec<String> }
            let m:Prepare=json_limit(r,2*1024*1024).await?;
            crate::recycle::validate_ids(&m.ids)?;
            a.check(false,true)?;
            let storage=s.storage.clone();
            let snapshot=tokio::task::spawn_blocking(move||crate::recycle::list(&storage))
                .await
                .map_err(|_|Error::new("internal","读取回收站失败"))??;
            a.check(false,true)?;
            let plan=s.recycle_plans.prepare(&a.id,m.ids,&snapshot)?;
            Ok(Json(plan).into_response())
        },
        ("POST","/api/v1/recycle-bin/delete")=>{
            if !s.recycle_bin_access.load(std::sync::atomic::Ordering::Acquire) {
                return Err(Error::new("recycle_bin_disabled", "对方未开放远程回收站访问"));
            }
            #[derive(Deserialize)]
            #[serde(rename_all="camelCase",deny_unknown_fields)]
            struct DeleteBin { plan_id: String, confirmed: bool }
            let m:DeleteBin=json(r).await?;
            a.check(false,true)?;
            let ids=s.recycle_plans.take(&a.id,&m.plan_id,m.confirmed)?;
            let storage=s.storage.clone();
            let outcome=tokio::task::spawn_blocking(move||{
                crate::recycle::delete_items(&storage,ids,move||a.check(false,true))
            }).await.map_err(|_|Error::new("internal","永久删除回收站项目失败"))??;
            s.invalidate();
            Ok(Json(outcome).into_response())
        },
        ("POST","/api/v1/recycle-bin/discard-plan")=>{
            if !s.recycle_bin_access.load(std::sync::atomic::Ordering::Acquire) {
                return Err(Error::new("recycle_bin_disabled", "对方未开放远程回收站访问"));
            }
            #[derive(Deserialize)]
            #[serde(rename_all="camelCase",deny_unknown_fields)]
            struct Discard { plan_id: String }
            let m:Discard=json(r).await?;
            a.check(false,false)?;
            s.recycle_plans.discard(&a.id,&m.plan_id);
            Ok(StatusCode::NO_CONTENT.into_response())
        },
        ("POST","/api/v1/rename-checked"|"/api/v1/delete-checked")=>{
            let m:CheckedMutation=json(r).await?;
            let deleting=path.ends_with("/delete-checked");
            if m.revision.is_empty() || m.revision.len()>256 || m.target_revision.as_ref().is_some_and(|v|v.is_empty()||v.len()>256) || deleting&&m.destination.is_some() || !deleting&&m.destination.is_none() {return Err(bad("条件操作参数无效"));}
            a.check(!deleting,deleting||m.target_revision.is_some())?;
            let source=s.mutation_node(&m.path,&a,false,legacy).await?;
            let destination=if let Some(to)=&m.destination{Some(s.mutation_node(to,&a,false,legacy).await?)}else{None};
            let storage=s.storage.clone();tokio::task::spawn_blocking(move||storage.checked_mutation(source,destination,&m.revision,m.target_revision.as_deref(),||a.check(!deleting,deleting||m.target_revision.is_some()))).await.map_err(|_|Error::new("internal","条件操作失败"))??;
            s.invalidate();Ok(StatusCode::NO_CONTENT.into_response())
        },
        ("POST","/api/v1/mkdir"|"/api/v1/rename"|"/api/v1/copy"|"/api/v1/delete")=>{
            let m:Mutation=json(r).await?;let deleting=path.ends_with("/delete");a.check(!deleting,deleting)?;
            let destination=if let Some(to)=&m.destination{Some(s.mutation_node(to,&a,false,legacy).await?)}else{None};
            let source=if path.ends_with("/copy"){None}else{Some(s.mutation_node(&m.path,&a,false,legacy).await?)};
            let storage=s.storage.clone();tokio::task::spawn_blocking(move||->Result<()>{
                a.check(!deleting,deleting)?;
                let dest=||destination.ok_or_else(||bad("缺少目标路径"));
                match path.as_str(){
                    "/api/v1/mkdir"=>storage.mkdir_node(source.unwrap()),
                    "/api/v1/rename"=>{
                        let from=source.unwrap();let to=dest()?;
                        if !legacy&&!Arc::ptr_eq(&from.root,&to.root){return Err(bad("重命名必须在同一共享中"));}
                        storage.rename_nodes(from,to)
                    },
                    "/api/v1/copy"=>storage.copy_device_file(&m.path,dest()?,||a.check(true,false)),
                    _=>storage.remove_node(source.unwrap()),
                }
            }).await.map_err(|_|Error::new("internal","文件操作失败"))??;
            s.invalidate();Ok(StatusCode::NO_CONTENT.into_response())
        },
        ("OPTIONS","/api/v1/uploads")=>Ok((StatusCode::NO_CONTENT,[("Tus-Version","1.0.0"),("Tus-Extension","creation,creation-with-upload,termination"),("Tus-Max-Size","1099511627776")]).into_response()),
        ("POST","/api/v1/uploads")=>{
            if header(&r,"Tus-Resumable")!=Some("1.0.0"){return Ok(StatusCode::PRECONDITION_FAILED.into_response());}
            let length=number(&r,"Upload-Length")?;
            let metadata=header(&r,"Upload-Metadata").ok_or_else(||bad("缺少 path 上传元数据"))?;
            let encoded=metadata.split(',').find_map(|v|v.trim().strip_prefix("path ")).ok_or_else(||bad("缺少 path 上传元数据"))?;
            let target=String::from_utf8(base64::engine::general_purpose::STANDARD.decode(encoded).map_err(|_|bad("无效 path 编码"))?).map_err(|_|bad("path 必须是 UTF-8"))?;
            a.check(true,false)?;
            let edit_revision=header(&r,"If-Match").map(|value|{
                if legacy{return Err(bad("条件写入需要支持链接操作的客户端"));}
                value.strip_prefix('"').and_then(|v|v.strip_suffix('"')).filter(|v|!v.is_empty()&&v.len()<=256&&v.bytes().all(|b|b.is_ascii_alphanumeric()||b==b'-')).map(str::to_owned).ok_or_else(||bad("编辑版本无效"))
            }).transpose()?;
            let direct=header(&r,"X-RHFiles-Finalize")==Some("1");
            if direct && header(&r,"Content-Type")!=Some("application/offset+octet-stream"){
                return Ok(StatusCode::UNSUPPORTED_MEDIA_TYPE.into_response());
            }
            if direct && header(&r,"Content-Length").and_then(|v|v.parse::<u64>().ok()).is_some_and(|n|n!=length){
                return Err(bad("上传长度与 Content-Length 不一致"));
            }
            let node=s.mutation_node(&target,&a,edit_revision.is_some(),legacy).await?;
            if direct {
                let http2=r.version()==axum::http::Version::HTTP_2;
                let revision=s.uploads.upload_direct(&s.storage,&a,target,length,node,edit_revision,legacy,idle_limited(r.into_body(),http2)).await?;
                s.invalidate();
                return Ok((StatusCode::CREATED,[("Upload-Offset",length.to_string()),("Upload-Revision",revision)]).into_response());
            }
            let u=s.uploads.create(&s.storage,&a,target,length,node,edit_revision,legacy)?;s.invalidate();
            let mut response=(StatusCode::CREATED,[("Location",format!("/api/v1/uploads/{}",u.id)),("Upload-Offset","0".into())]).into_response();if let Some(revision)=u.revision{response.headers_mut().insert("Upload-Revision",revision.parse().map_err(|_|Error::new("internal","上传身份无效"))?);}Ok(response)
        },
        ("HEAD"|"PATCH"|"DELETE",_)if path.starts_with("/api/v1/uploads/")=>{
            if header(&r,"Tus-Resumable")!=Some("1.0.0"){return Ok(StatusCode::PRECONDITION_FAILED.into_response());}
            let id=path.strip_prefix("/api/v1/uploads/").unwrap();let upload=s.uploads.get(id)?;let mut u=upload.lock().await;
            if method==Method::DELETE{s.uploads.cancel(&s.storage,&a,&u)?;return Ok(StatusCode::NO_CONTENT.into_response());}
            s.uploads.authorize(&u,&a)?;
            if method==Method::HEAD{let offset=s.uploads.offset(&s.storage,&u)?;return Ok((StatusCode::OK,[("Upload-Length",u.length.to_string()),("Upload-Offset",offset.to_string())]).into_response());}
            if !u.completed { s.unlocked(&u.destination(&s.storage)?.canonical_path(),&a).await?; }
            if header(&r,"Content-Type")!=Some("application/offset+octet-stream"){return Ok(StatusCode::UNSUPPORTED_MEDIA_TYPE.into_response());}
            let offset=number(&r,"Upload-Offset")?;let actual=s.uploads.offset(&s.storage,&u)?;
            if actual!=offset{return Ok((StatusCode::CONFLICT,[("Upload-Offset",actual.to_string())]).into_response());}
            let http2=r.version()==axum::http::Version::HTTP_2;
            let offset=s.uploads.append(&s.storage,&a,&mut u,offset,idle_limited(r.into_body(),http2)).await?;s.invalidate();let mut response=(StatusCode::NO_CONTENT,[("Upload-Offset",offset.to_string())]).into_response();if let Some(revision)=&u.revision{response.headers_mut().insert("Upload-Revision",revision.parse().map_err(|_|Error::new("internal","上传身份无效"))?);}Ok(response)
        },
        _=>Err(Error::new("not_found","接口不存在")),
    }
}
