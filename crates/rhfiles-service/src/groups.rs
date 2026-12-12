//! Decentralized introductions. Local refusals are deliberately NOT part of
//! exchanged packets, and remote messages can never clear them or change grants.
use crate::model::{Error, Permissions, Result, now_ms, random};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use ring::{
    rand::SystemRandom,
    signature::{self, KeyPair},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
};

const DOMAIN: &[u8] = b"RHFiles-Group-v1\0";
#[cfg(test)]
thread_local! { static SIGNATURE_READS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) }; }
#[cfg(test)]
mod tests;
pub mod authority;
// Base64 public proofs must also fit the local automation API's 256 KiB
// request budget, including JSON framing. Leave space for parameters.
pub const MAX_PACKET: usize = 160000;
fn bad(message: &str) -> Error {
    Error::new("invalid_group", message)
}
pub fn key_id(key: &str) -> String {
    format!("{:x}", Sha256::digest(key.as_bytes()))
}
fn text(value: &str) -> Result<()> {
    if value.trim().is_empty() || value.len() > 120 || value.chars().any(char::is_control) {
        Err(bad("设备或组名称无效"))
    } else {
        Ok(())
    }
}
pub fn decode(value: &str) -> Result<Vec<u8>> {
    B64.decode(value).map_err(|_| bad("设备组编码无效"))
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Server {
    pub endpoints: Vec<String>,
    pub fingerprint: String,
}
impl Server {
    pub fn validate(&self) -> Result<()> {
        if self.endpoints.is_empty()
            || self.endpoints.len() > 16
            || self.fingerprint.len() != 64
            || !self
                .fingerprint
                .bytes()
                .all(|v| v.is_ascii_hexdigit() && !v.is_ascii_uppercase())
        {
            return Err(bad("电脑地址或证书指纹无效"));
        }
        for endpoint in &self.endpoints {
            let rest = endpoint
                .strip_prefix("https://")
                .ok_or_else(|| bad("电脑地址必须使用 HTTPS"))?;
            let address = rest
                .parse::<std::net::SocketAddr>()
                .map_err(|_| bad("电脑地址必须为明确的 IP 和端口"))?;
            if address.port() == 0 || !crate::network_scope::allowed(address.ip()) {
                return Err(bad("设备组不接受公网地址"));
            }
        }
        Ok(())
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Claims {
    pub v: u32,
    pub kind: String,
    pub group: String,
    pub key: String,
    pub issuer: String,
    pub name: String,
    pub label: String,
    pub invite: bool,
    pub nonce: String,
    pub seq: u64,
    pub server: Option<Server>,
}
impl Claims {
    fn new(kind: &str, key: String, name: String) -> Self {
        Self {
            v: 1,
            kind: kind.into(),
            group: String::new(),
            issuer: key.clone(),
            key,
            name,
            label: String::new(),
            invite: false,
            nonce: String::new(),
            seq: 0,
            server: None,
        }
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Signed {
    pub payload: String,
    pub signature: String,
}
impl Signed {
    pub fn read(&self) -> Result<Claims> {
        #[cfg(test)]
        SIGNATURE_READS.with(|calls| calls.set(calls.get() + 1));
        if self.payload.len() > 8192 || self.signature.len() > 128 {
            return Err(bad("设备组证明过大"));
        }
        let bytes = decode(&self.payload)?;
        let claims: Claims =
            serde_json::from_slice(&bytes).map_err(|_| bad("设备组证明结构无效"))?;
        if claims.v != 1 || claims.seq > i64::MAX as u64 || decode(&claims.key)?.len() != 65 || decode(&claims.issuer)?.len() != 65
        {
            return Err(bad("设备组版本或公钥无效"));
        }
        let mut message = DOMAIN.to_vec();
        message.extend_from_slice(&bytes);
        signature::UnparsedPublicKey::new(
            &signature::ECDSA_P256_SHA256_ASN1,
            decode(&claims.issuer)?,
        )
        .verify(&message, &decode(&self.signature)?)
        .map_err(|_| bad("设备组签名校验失败"))?;
        Ok(claims)
    }
    pub fn id(&self) -> Result<String> {
        Ok(format!("{:x}", Sha256::digest(decode(&self.payload)?)))
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Packet {
    pub root: Signed,
    pub members: Vec<Signed>,
    pub servers: Vec<Signed>,
}
impl Packet {
    pub fn group_id(&self) -> Result<String> {
        let root = self.root.read()?;
        if root.kind != "root"
            || !root.group.is_empty()
            || root.key != root.issuer
            || !root.invite
            || root.server.is_some()
            || root.nonce.len() != 43
            || decode(&root.nonce)?.len() != 32
            || root.seq != 0
        {
            return Err(bad("设备组根证明无效"));
        }
        text(&root.name)?;
        text(&root.label)?;
        if self.members.len() > 128
            || self.servers.len() > 128
            || serde_json::to_vec(self)
                .map_err(|_| bad("设备组结构无效"))?
                .len()
                > MAX_PACKET
        {
            return Err(bad("设备组超过大小或成员上限"));
        }
        self.root.id()
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Refusal {
    removed_at: u64,
    version: u64,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Group {
    packet: Packet,
    // Only immutable, signature-verified membership is cached. Local refusals,
    // permissions and the session incarnation are still read on EVERY check.
    #[serde(skip)]
    verified_members: OnceLock<BTreeMap<String, Claims>>,
    #[serde(skip)]
    verified_servers: OnceLock<BTreeMap<String, Server>>,
    blocked: BTreeMap<String, Refusal>,
    permissions: Permissions,
    enabled: bool,
    left: bool,
    // In-memory incarnation, not exported or persisted. Rejoining a forgotten
    // group must never reactivate credentials/streams from its old incarnation.
    #[serde(skip)]
    session: std::sync::Arc<()>,
    // Local-only authorization generations: never put these in signed packets
    // or configuration sync. Removing/rejoining cannot revive an old DAV grant.
    #[serde(default)]
    auth_epoch: String,
    #[serde(default)]
    peer_epochs: BTreeMap<String, String>,
}
impl Group {
    fn members(&self) -> Result<&BTreeMap<String, Claims>> {
        if let Some(members) = self.verified_members.get() {
            return Ok(members);
        }
        let mut members = BTreeMap::new();
        let root = self.packet.root.read()?;
        members.insert(key_id(&root.key), root);
        for member in &self.packet.members {
            let claim = member.read()?;
            members.insert(key_id(&claim.key), claim);
        }
        let _ = self.verified_members.set(members);
        Ok(self.verified_members.get().expect("verified membership initialized"))
    }
    fn servers(&self) -> Result<&BTreeMap<String, Server>> {
        if let Some(servers) = self.verified_servers.get() {
            return Ok(servers);
        }
        let mut servers = BTreeMap::<String, (u64, Server)>::new();
        for advertisement in &self.packet.servers {
            let c = advertisement.read()?;
            if let Some(server) = c.server {
                let id = key_id(&c.key);
                if servers.get(&id).is_none_or(|(seq, _)| *seq <= c.seq) {
                    servers.insert(id, (c.seq, server));
                }
            }
        }
        let servers = servers
            .into_iter()
            .map(|(k, (_, s))| (k, s))
            .collect::<BTreeMap<_, _>>();
        let _ = self.verified_servers.set(servers);
        Ok(self.verified_servers.get().expect("verified servers initialized"))
    }
    fn merge(&mut self, incoming: &Packet) -> Result<bool> {
        let group_id = self.packet.group_id()?;
        if incoming.group_id()? != group_id {
            return Err(bad("不是同一个设备组"));
        }
        let mut accepted = self.members()?.clone();
        let mut changed = false;
        // Existing accepted keys are independent local trust anchors. Removing
        // an introducer stops its NEW introductions, not previously accepted peers.
        let mut pending = Vec::new();
        for certificate in &incoming.members {
            let c = certificate.read()?;
            if c.kind != "member"
                || c.group != group_id
                || c.server.is_some()
                || c.nonce.len() != 43
                || !c.label.is_empty()
                || c.seq != 0
            {
                return Err(bad("成员证明无效"));
            }
            text(&c.name)?;
            if !accepted.contains_key(&key_id(&c.key)) {
                pending.push((certificate.clone(), c));
            }
        }
        for _ in 0..128 {
            let mut progress = false;
            pending.retain(|(certificate, c)| {
                let subject = key_id(&c.key);
                let issuer = key_id(&c.issuer);
                if self.blocked.contains_key(&subject) || self.blocked.contains_key(&issuer) {
                    return false;
                }
                if accepted.get(&issuer).is_some_and(|v| v.invite) {
                    if !accepted.contains_key(&subject) {
                        self.packet.members.push(certificate.clone());
                        accepted.insert(subject, c.clone());
                        changed = true;
                    }
                    progress = true;
                    false
                } else {
                    true
                }
            });
            if !progress {
                break;
            }
        }
        // Unresolvable records are not imported. A valid peer can carry a stale
        // certificate from a locally removed introducer; this is not restoration.
        for advertisement in &incoming.servers {
            let c = advertisement.read()?;
            if c.kind != "server"
                || c.group != group_id
                || c.key != c.issuer
                || c.invite
                || !c.label.is_empty()
                || !c.nonce.is_empty()
                || c.seq == 0
            {
                return Err(bad("电脑服务证明无效"));
            }
            c.server
                .as_ref()
                .ok_or_else(|| bad("缺少电脑服务地址"))?
                .validate()?;
            let id = key_id(&c.key);
            if !accepted.contains_key(&id) || self.blocked.contains_key(&id) {
                continue;
            }
            if self
                .packet
                .servers
                .iter()
                .any(|v| v.payload == advertisement.payload && v.signature == advertisement.signature)
            {
                continue;
            }
            let old = self
                .packet
                .servers
                .iter()
                .position(|v| v.read().is_ok_and(|v| v.key == c.key));
            if let Some(index) = old {
                if self.packet.servers[index].read()?.seq < c.seq {
                    self.packet.servers[index] = advertisement.clone();
                    changed = true;
                }
            } else {
                self.packet.servers.push(advertisement.clone());
                changed = true;
            }
        }
        if changed {
            // A cloned document may carry the previous cache. Never reuse it after
            // accepting new certificates, including another approval of a peer.
            self.verified_members.take();
            self.verified_servers.take();
            self.packet.group_id()?;
        }
        Ok(changed)
    }
    fn member(&self, key: &str) -> Result<Claims> {
        if self.left || self.blocked.contains_key(key) {
            return Err(Error::new(
                "forbidden",
                "本机已移除此设备或已退出设备组，必须在本机手动确认恢复",
            ));
        }
        self.members()?
            .get(key).cloned()
            .ok_or_else(|| Error::new("unauthorized", "设备没有有效的组成员证明"))
    }
}
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Document {
    version: u64,
    groups: BTreeMap<String, Group>,
    #[serde(default)]
    pending: Option<String>,
    #[serde(default)]
    refusals: BTreeMap<String, Refusal>,
}
/// Server-only adapter for an OS-owned identity/membership store (Android
/// Keystore, for example). It never exports a private key or creates another
/// membership database. Local admin stays with the owning application's UI.
pub trait ServerGroupBackend: Send + Sync {
    fn public_key(&self) -> String;
    fn packet(&self, group: &str) -> Result<Packet>;
    fn advertise(&self, server: Server) -> Result<()>;
    fn accept(&self, group: &str, packet: &Packet, peer: &str) -> Result<String>;
    /// Opaque process-local incarnation. Forget/rejoin must return a NEW value.
    /// Check current membership, local refusals and the enabled flag every call.
    fn access(&self, group: &str, peer: &str, files: bool) -> Result<(Permissions, String)>;
    fn sign(&self, message: &[u8]) -> Result<Vec<u8>>;
    fn approve(&self, group: &str, request: &Signed, invite: bool) -> Result<Packet>;
    fn require_inviter(&self, group: &str) -> Result<()>;
    fn state(&self) -> Result<serde_json::Value>;
    /// Platforms with durable group incarnations can keep previously issued
    /// WebDAV grants and transfer leases valid across a service code update.
    fn durable_binding(&self, _group: &str, _peer: &str) -> Result<Option<String>> { Ok(None) }
}
pub struct Groups {
    data: PathBuf,
    key: Option<signature::EcdsaKeyPair>,
    backend: Option<std::sync::Arc<dyn ServerGroupBackend>>,
    backend_public: String,
    backend_sessions: Mutex<BTreeMap<String,(String,std::sync::Arc<()>)>>,
    doc: Mutex<Document>,
}
impl std::fmt::Debug for Groups {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Groups").finish_non_exhaustive()
    }
}
fn save(path: &Path, bytes: &[u8]) -> Result<()> {
    use std::io::Write;
    let temporary = path.with_file_name(format!(".rhfiles-service-group-{}.tmp", random()?));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let result = (|| {
        let mut file = options.open(&temporary)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&temporary, path)
    })()
    .map_err(Error::from);
    if result.is_err() {
        let _ = std::fs::remove_file(temporary);
    }
    result
}
impl Groups {
    pub fn with_server_backend(data: &Path, backend: std::sync::Arc<dyn ServerGroupBackend>) -> Result<Self> {
        let backend_public=backend.public_key();let public=decode(&backend_public)?;
        if public.len()!=65 || public.first()!=Some(&4) { return Err(bad("外部设备身份无效")); }
        std::fs::create_dir_all(data)?;
        Ok(Self {data:data.into(),key:None,backend:Some(backend),backend_public,backend_sessions:Mutex::new(BTreeMap::new()),doc:Mutex::new(Document::default())})
    }
    // Local address hints only. They never enter signed packets, configuration
    // synchronization or exported membership. No session credentials stored.
    pub(crate) fn connection_history(&self) -> serde_json::Value {
        let path = self.data.join("connection-history.json");
        if std::fs::metadata(&path).is_ok_and(|m| m.len() <= 65536) {
            std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
        } else { serde_json::Value::Null }
    }
    pub(crate) fn save_connection_history(&self, value: &serde_json::Value) -> Result<()> {
        save(&self.data.join("connection-history.json"), &serde_json::to_vec(value).map_err(|_| bad("无法保存连接地址历史"))?)
    }
    pub fn open(data: &Path) -> Result<Self> {
        std::fs::create_dir_all(data)?;
        let key_path = data.join(".rhfiles-service-group-key.pkcs8");
        let key = if key_path.exists() {
            std::fs::read(&key_path)?
        } else {
            if data.join("groups.json").exists() {
                return Err(bad("设备组私钥缺失；不会生成新身份覆盖原记录"));
            }
            let key = signature::EcdsaKeyPair::generate_pkcs8(
                &signature::ECDSA_P256_SHA256_ASN1_SIGNING,
                &SystemRandom::new(),
            )
            .map_err(|_| bad("无法创建设备身份"))?;
            let bytes = key.as_ref().to_vec();
            use std::io::Write;
            let mut options=std::fs::OpenOptions::new();options.write(true).create_new(true);
            #[cfg(unix)] { use std::os::unix::fs::OpenOptionsExt; options.mode(0o600); }
            match options.open(&key_path) {
                Ok(mut file)=>{file.write_all(&bytes)?;file.sync_all()?;bytes},
                Err(e) if e.kind()==std::io::ErrorKind::AlreadyExists=>std::fs::read(&key_path)?,
                Err(e)=>return Err(e.into()),
            }
        };
        if key.len() > 4096 {
            return Err(bad("设备组私钥文件无效"));
        }
        let key = signature::EcdsaKeyPair::from_pkcs8(
            &signature::ECDSA_P256_SHA256_ASN1_SIGNING,
            &key,
            &SystemRandom::new(),
        )
        .map_err(|_| bad("设备组私钥损坏"))?;
        let mut doc = match std::fs::read(data.join("groups.json")) {
            Ok(bytes) if bytes.len() <= 4 * 1024 * 1024 => {
                serde_json::from_slice::<Document>(&bytes)
                    .map_err(|_| bad("设备组记录损坏；拒绝忽略本机移除记录"))?
            }
            Ok(_) => return Err(bad("设备组记录过大")),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Document::default(),
            Err(e) => return Err(e.into()),
        };
        if doc.groups.len() > 16 {
            return Err(bad("设备组数量超过上限"));
        }
        for (id, g) in &doc.groups {
            if g.packet.group_id()? != *id {
                return Err(bad("设备组记录不匹配"));
            }
            g.members()?;
        }
        let mut migrated = false;
        for g in doc.groups.values_mut() {
            if g.auth_epoch.is_empty() { g.auth_epoch = random()?; migrated = true; }
        }
        if migrated { save(&data.join("groups.json"), &serde_json::to_vec(&doc).map_err(|_| bad("无法保存设备组授权代次"))?)?; }
        Ok(Self {
            data: data.into(),
            key:Some(key),
            backend:None,
            backend_public:String::new(),
            backend_sessions:Mutex::new(BTreeMap::new()),
            doc: Mutex::new(doc),
        })
    }
    pub fn public_key(&self) -> String {
        if self.backend.is_some(){self.backend_public.clone()}else{B64.encode(self.key.as_ref().expect("local identity").public_key().as_ref())}
    }
    pub fn device_id(&self) -> String {
        key_id(&self.public_key())
    }
    fn sign(&self, claims: &Claims) -> Result<Signed> {
        let bytes = serde_json::to_vec(claims).map_err(|_| bad("无法创建设备组证明"))?;
        let mut message = DOMAIN.to_vec();
        message.extend_from_slice(&bytes);
        let signature = if let Some(backend)=&self.backend { backend.sign(&message)? } else { self
            .key.as_ref().ok_or_else(||bad("设备身份不可用"))?
            .sign(&SystemRandom::new(), &message)
            .map_err(|_| bad("设备组签名失败"))?.as_ref().to_vec() };
        Ok(Signed {
            payload: B64.encode(bytes),
            signature: B64.encode(&signature),
        })
    }
    fn change_if<T>(&self, mutate: impl FnOnce(&mut Document) -> Result<(bool, T)>) -> Result<T> {
        if self.backend.is_some() { return Err(bad("外部设备组必须由本机设备组管理界面修改")); }
        let mut doc = self.doc.lock().map_err(|_| bad("设备组状态不可用"))?;
        let mut next = doc.clone();
        let (changed, result) = mutate(&mut next)?;
        if !changed {
            return Ok(result);
        }
        next.version = next
            .version
            .checked_add(1)
            .ok_or_else(|| bad("设备组操作序号溢出"))?;
        let bytes = serde_json::to_vec(&next).map_err(|_| bad("无法保存设备组"))?;
        if bytes.len() > 4 * 1024 * 1024 {
            return Err(bad("设备组记录过大"));
        }
        save(&self.data.join("groups.json"), &bytes)?;
        *doc = next;
        Ok(result)
    }
    fn change<T>(&self, mutate: impl FnOnce(&mut Document) -> Result<T>) -> Result<T> {
        self.change_if(|doc| mutate(doc).map(|value| (true, value)))
    }
    pub fn request(&self, name: &str) -> Result<Signed> {
        text(name)?;
        let mut c = Claims::new("request", self.public_key(), name.into());
        c.nonce = random()?;
        let proof = self.sign(&c)?;
        self.change(|doc| {
            doc.pending = Some(c.nonce);
            Ok(proof)
        })
    }
    pub fn create(&self, label: &str, name: &str, permissions: Permissions) -> Result<String> {
        text(label)?;
        text(name)?;
        let mut root = Claims::new("root", self.public_key(), name.into());
        root.label = label.into();
        root.invite = true;
        root.nonce = random()?;
        let root = self.sign(&root)?;
        let packet = Packet {
            root,
            members: vec![],
            servers: vec![],
        };
        let id = packet.group_id()?;
        self.change(|doc| {
            if doc.groups.len() >= 16 {
                return Err(bad("最多加入 16 个设备组"));
            }
            doc.groups.insert(
                id.clone(),
                Group {
                    packet,
                    verified_members: Default::default(),
                    verified_servers: Default::default(),
                    blocked: doc.refusals.clone(),
                    permissions,
                    enabled: true,
                    left: false,
                    session: Default::default(),
                    auth_epoch: random()?,
                    peer_epochs: BTreeMap::new(),
                },
            );
            Ok(id)
        })
    }
    pub fn approve(&self, id: &str, request: &Signed, invite: bool) -> Result<Packet> {
        if let Some(backend)=&self.backend { return backend.approve(id,request,invite); }
        let request = request.read()?;
        if request.kind != "request"
            || request.key != request.issuer
            || !request.group.is_empty()
            || request.nonce.len() != 43
            || decode(&request.nonce)?.len() != 32
            || request.invite
            || request.server.is_some()
            || !request.label.is_empty()
            || request.seq != 0
        {
            return Err(bad("入组请求无效"));
        }
        text(&request.name)?;
        self.change(|doc| {
            let g = doc.groups.get_mut(id).ok_or_else(|| bad("设备组不存在"))?;
            if !g.member(&self.device_id())?.invite {
                return Err(Error::new("forbidden", "本机没有邀请权限"));
            }
            if g.blocked.contains_key(&key_id(&request.key)) {
                return Err(Error::new(
                    "forbidden",
                    "本机曾移除此设备，请先在成员列表手动确认恢复",
                ));
            }
            let subject = key_id(&request.key);
            let can_invite = g
                .members()?
                .get(&subject)
                .map(|c| c.invite)
                .unwrap_or(invite);
            let mut c = Claims::new("member", request.key, request.name);
            c.group = id.into();
            c.issuer = self.public_key();
            c.invite = can_invite;
            c.nonce = request.nonce;
            let certificate = self.sign(&c)?;
            let mut packet = g.packet.clone();
            packet
                .members
                .retain(|v| !v.read().is_ok_and(|c| key_id(&c.key) == subject));
            packet.members.push(certificate);
            let _ = g.merge(&packet)?;
            // Rebind approval to this request without remotely rewriting any
            // already pinned member's role in existing local trust stores.
            Ok(packet)
        })
    }
    pub fn join(&self, packet: Packet, permissions: Permissions) -> Result<String> {
        let id = packet.group_id()?;
        self.change(|doc| {
            if let Some(existing) = doc.groups.get_mut(&id) {
                existing.member(&self.device_id())?;
                let _ = existing.merge(&packet)?;
                return Ok(id);
            }
            if doc.groups.len() >= 16 {
                return Err(bad("最多加入 16 个设备组"));
            }
            let own = packet
                .members
                .iter()
                .map(Signed::read)
                .collect::<Result<Vec<_>>>()?
                .into_iter()
                .find(|c| c.key == self.public_key())
                .ok_or_else(|| bad("证明中没有本机身份"))?;
            if doc.pending.as_deref() != Some(&own.nonce) {
                return Err(bad("不是本机当前入组请求的批准，请重新生成请求"));
            }
            let mut group = Group {
                verified_members: Default::default(),
                verified_servers: Default::default(),
                packet: Packet {
                    root: packet.root.clone(),
                    members: vec![],
                    servers: vec![],
                },
                blocked: doc.refusals.clone(),
                permissions,
                enabled: true,
                left: false,
                session: Default::default(),
                auth_epoch: random()?,
                peer_epochs: BTreeMap::new(),
            };
            // A fresh, locally confirmed join restores only our membership in
            // this absent group. Other devices' refusals and existing groups'
            // blocked entries stay intact, including a previous self-removal.
            group.blocked.remove(&self.device_id());
            let _ = group.merge(&packet)?;
            group.member(&self.device_id())?;
            doc.groups.insert(id.clone(), group);
            doc.refusals.remove(&self.device_id());
            doc.pending = None;
            Ok(id)
        })
    }
    pub fn packet(&self, id: &str) -> Result<Packet> {
        if let Some(backend)=&self.backend { let packet=backend.packet(id)?;if packet.group_id()?!=id{return Err(bad("外部设备组记录不匹配"));}return Ok(packet); }
        let doc = self.doc.lock().unwrap();
        let g = doc.groups.get(id).ok_or_else(|| bad("设备组不存在"))?;
        g.member(&self.device_id())?;
        Ok(g.packet.clone())
    }
    pub fn merge(&self, id: &str, packet: &Packet) -> Result<()> {
        self.change_if(|doc| {
            let g = doc.groups.get_mut(id).ok_or_else(|| bad("设备组不存在"))?;
            if g.left {
                return Err(Error::new("forbidden", "本机已退出此组，不能自动重新加入"));
            }
            Ok((g.merge(packet)?, ()))
        })
    }
    pub fn access(&self, id: &str, peer: &str, files: bool) -> Result<Permissions> {
        self.session_access(id, peer, files, None).map(|v| v.0)
    }
    /// Fast, cache-backed lookup for a peer's signed file-service endpoints,
    /// checking live membership and local refusals without re-verifying signatures.
    pub fn peer_server(&self, id: &str, peer: &str) -> Result<Server> {
        if let Some(backend) = &self.backend {
            self.access(id, peer, false)?;
            self.access(id, &self.device_id(), false)?;
            let state = backend.state()?;
            let g = state["groups"]
                .as_array()
                .and_then(|a| a.iter().find(|g| g["id"] == id))
                .ok_or_else(|| bad("Group unavailable"))?;
            let m = g["members"]
                .as_array()
                .and_then(|a| a.iter().find(|m| m["id"] == peer && m["blocked"] == false))
                .ok_or_else(|| bad("Peer unavailable"))?;
            return serde_json::from_value(m["server"].clone())
                .map_err(|_| bad("Peer has not advertised a file service"));
        }
        let doc = self.doc.lock().map_err(|_| bad("设备组状态不可用"))?;
        let g = doc.groups.get(id).ok_or_else(|| bad("设备组不存在"))?;
        g.member(peer)?;
        g.member(&self.device_id())?;
        g.servers()?
            .get(peer)
            .cloned()
            .ok_or_else(|| bad("Peer has not advertised a file service"))
    }
    pub(crate) fn compatibility_binding(&self, id: &str, peer: &str) -> Result<String> {
        if let Some(backend)=&self.backend {
            return backend.durable_binding(id,peer)?.ok_or_else(||Error::new("unsupported", "此平台暂不支持持久 WebDAV 兼容凭据"));
        }
        let doc = self.doc.lock().map_err(|_| bad("设备组状态不可用"))?;
        let g = doc.groups.get(id).ok_or_else(|| bad("设备组不存在"))?;
        g.member(peer)?; g.member(&self.device_id())?;
        if !g.enabled || g.auth_epoch.is_empty() { return Err(Error::new("forbidden", "本机未向此设备组开放文件服务")); }
        Ok(format!("{:x}", Sha256::digest(format!("{}:{}:{}",g.auth_epoch,peer,g.peer_epochs.get(peer).map(String::as_str).unwrap_or("")).as_bytes())))
    }
    /// Opaque local read-grant generation, never an exported group key.
    pub(crate) fn transfer_binding(&self, id: &str, peer: &str) -> Result<String> {
        if let Some(backend) = &self.backend {
            if let Some(binding)=backend.durable_binding(id,peer)? {return Ok(binding);}
            let (_, epoch) = backend.access(id, peer, true)?;
            if epoch.is_empty() || epoch.len() > 256 { return Err(bad("外部设备组会话标识无效")); }
            return Ok(format!("{:x}", Sha256::digest(format!("RHFiles-read-grant:{id}:{peer}:{epoch}").as_bytes())));
        }
        self.compatibility_binding(id, peer)
    }
    pub(crate) fn session_access(
        &self,
        id: &str,
        peer: &str,
        files: bool,
        session: Option<&std::sync::Arc<()>>,
    ) -> Result<(Permissions, std::sync::Arc<()>)> {
        if let Some(backend)=&self.backend {
            let (permissions,epoch)=backend.access(id,peer,files)?;
            if epoch.is_empty()||epoch.len()>256{return Err(bad("外部设备组会话标识无效"));}
            let mut sessions=self.backend_sessions.lock().map_err(|_|bad("设备组会话不可用"))?;
            if !sessions.contains_key(id)&&sessions.len()>=16{
                let state=backend.state()?;let groups=state["groups"].as_array().ok_or_else(||bad("外部设备组清单无效"))?;
                sessions.retain(|key,_|groups.iter().any(|g|g["id"].as_str()==Some(key)));
                if sessions.len()>=16{return Err(bad("设备组会话超过上限"));}
            }
            let entry=sessions.entry(id.into()).or_insert_with(||(epoch.clone(),std::sync::Arc::new(())));
            if entry.0!=epoch{*entry=(epoch,std::sync::Arc::new(()));}
            if session.is_some_and(|old|!std::sync::Arc::ptr_eq(old,&entry.1)){return Err(Error::new("unauthorized","设备组已删除并重新加入，请重新认证"));}
            return Ok((permissions,entry.1.clone()));
        }
        let doc = self.doc.lock().unwrap();
        let g = doc.groups.get(id).ok_or_else(|| bad("设备组不存在"))?;
        if session.is_some_and(|old| !std::sync::Arc::ptr_eq(old, &g.session)) {
            return Err(Error::new("unauthorized", "设备组已删除并重新加入，请重新认证"));
        }
        g.member(peer)?;
        g.member(&self.device_id())?;
        if files && !g.enabled {
            return Err(Error::new("forbidden", "本机未向此设备组开放文件服务"));
        }
        Ok((g.permissions.clone(), g.session.clone()))
    }
    /// Forget membership on this device only. Never remove identity, other
    /// groups, files or per-device refusals; network packets cannot call this.
    pub fn forget(&self, id: &str, confirmed: bool) -> Result<()> {
        if !confirmed {
            return Err(Error::new("confirmation_required", "删除本机设备组必须明确确认"));
        }
        self.change(|doc| {
            doc.groups.remove(id).ok_or_else(|| bad("设备组不存在"))?;
            Ok(())
        })
    }
    pub fn remove(&self, id: &str, peer: &str) -> Result<()> {
        self.change(|doc| {
            let version = doc
                .version
                .checked_add(1)
                .ok_or_else(|| bad("操作序号溢出"))?;
            let g = doc.groups.get(id).ok_or_else(|| bad("设备组不存在"))?;
            g.members()?.get(peer).ok_or_else(|| bad("成员不存在"))?;
            let refusal = Refusal {
                removed_at: now_ms(),
                version,
            };
            doc.refusals.insert(peer.into(), refusal.clone());
            for g in doc.groups.values_mut() {
                g.blocked.insert(peer.into(), refusal.clone());
                g.peer_epochs.insert(peer.into(), random()?);
                g.session = Default::default();
            }
            Ok(())
        })
    }
    pub fn restore(&self, id: &str, peer: &str, confirmed: bool) -> Result<()> {
        if !confirmed {
            return Err(Error::new(
                "confirmation_required",
                "恢复访问必须在本机手动确认",
            ));
        }
        self.change(|doc| {
            let g = doc.groups.get(id).ok_or_else(|| bad("设备组不存在"))?;
            if !g.blocked.contains_key(peer) {
                return Err(bad("此设备不在本机移除列表中"));
            }
            doc.refusals.remove(peer);
            for g in doc.groups.values_mut() {
                g.blocked.remove(peer);
                g.peer_epochs.insert(peer.into(), random()?);
                g.session = Default::default();
            }
            Ok(())
        })
    }
    pub fn configure(&self, id: &str, enabled: bool, permissions: Permissions) -> Result<()> {
        self.change(|doc| {
            let g = doc.groups.get_mut(id).ok_or_else(|| bad("设备组不存在"))?;
            g.enabled = enabled;
            g.permissions = permissions;
            Ok(())
        })
    }
    pub(crate) fn require_inviter(&self,id:&str)->Result<()> {
        if let Some(backend)=&self.backend { return backend.require_inviter(id); }
        let doc=self.doc.lock().unwrap();let group=doc.groups.get(id).ok_or_else(||bad("设备组不存在"))?;
        if !group.member(&self.device_id())?.invite { return Err(Error::new("forbidden","本机没有邀请权限")); }
        Ok(())
    }
    pub fn advertise(&self, server: Server) -> Result<()> {
        server.validate()?;
        if let Some(backend)=&self.backend { return backend.advertise(server); }
        self.change(|doc| {
            for (id, g) in &mut doc.groups {
                if g.member(&self.device_id()).is_err() {
                    continue;
                }
                let seq = g
                    .packet
                    .servers
                    .iter()
                    .filter_map(|v| v.read().ok())
                    .filter(|v| v.key == self.public_key())
                    .map(|v| v.seq)
                    .max()
                    .unwrap_or(0)
                    .checked_add(1)
                    .ok_or_else(|| bad("服务序号溢出"))?;
                let mut c = Claims::new(
                    "server",
                    self.public_key(),
                    g.member(&self.device_id())?.name,
                );
                c.group = id.clone();
                c.seq = seq;
                c.server = Some(server.clone());
                let mut packet = g.packet.clone();
                packet
                    .servers
                    .retain(|v| !v.read().is_ok_and(|v| v.key == c.key));
                packet.servers.push(self.sign(&c)?);
                let _ = g.merge(&packet)?;
            }
            Ok(())
        })
    }
    pub fn proof(&self, id: &str, nonce: &str, server_fingerprint: &str) -> Result<Signed> {
        if nonce.len() != 43 || decode(nonce)?.len() != 32 || server_fingerprint.len() != 64 {
            return Err(bad("身份挑战无效"));
        }
        self.access(id, &self.device_id(), false)?;
        let mut c = Claims::new("auth", self.public_key(), String::new());
        c.group = id.into();
        c.nonce = nonce.into();
        c.label = server_fingerprint.into();
        self.sign(&c)
    }
    pub fn authenticate(
        &self,
        id: &str,
        packet: &Packet,
        proof: &Signed,
        nonce: &str,
        fingerprint: &str,
    ) -> Result<(String, String)> {
        let c = proof.read()?;
        if c.kind != "auth"
            || c.group != id
            || c.nonce != nonce
            || c.label != fingerprint
            || c.key != c.issuer
            || c.server.is_some()
            || !c.name.is_empty()
            || c.invite
            || c.seq != 0
        {
            return Err(bad("设备组身份挑战校验失败"));
        }
        let key = key_id(&c.key);
        if let Some(backend)=&self.backend { return Ok((key.clone(),backend.accept(id,packet,&key)?)); }
        let name = self.accept_verified(id, packet, &key)?;
        Ok((key, name))
    }
    fn accept_verified(&self, id: &str, packet: &Packet, key: &str) -> Result<String> {
        self.change_if(|doc| {
            let g = doc
                .groups
                .get_mut(id)
                .ok_or_else(|| bad("本机没有加入此设备组"))?;
            let changed = g.merge(packet)?;
            let member = g.member(key)?;
            g.member(&self.device_id())?;
            Ok((changed, member.name))
        })
    }
    /// Bind the TLS endpoint back to its group public key; another member
    /// cannot alias a locally removed server's certificate fingerprint.
    pub fn server_proof(&self,id:&str,nonce:&str,fingerprint:&str)->Result<Signed>{
        self.access(id,&self.device_id(),false)?;
        let mut c=Claims::new("server-auth",self.public_key(),String::new());
        c.group=id.into();c.nonce=nonce.into();c.label=fingerprint.into();self.sign(&c)
    }
    pub fn state(&self) -> Result<serde_json::Value> {
        if let Some(backend)=&self.backend { return backend.state(); }
        let doc = self.doc.lock().unwrap();
        let mut out = Vec::new();
        for (id, g) in &doc.groups {
            let mut members = Vec::new();
            let servers = g.servers()?;
            for (key, c) in g.members()? {
                let server = servers.get(key).cloned();
                members.push(serde_json::json!({"id":key,"name":c.name,"canInvite":c.invite,"blocked":g.blocked.contains_key(key),"removedAt":g.blocked.get(key).map(|v|v.removed_at),"server":server,"self":*key==self.device_id()}));
            }
            out.push(serde_json::json!({"id":id,"name":g.packet.root.read()?.label,"permissions":g.permissions,"enabled":g.enabled,"members":members,"left":g.left}));
        }
        Ok(serde_json::json!({"deviceId":self.device_id(),"groups":out,"version":doc.version}))
    }
}
