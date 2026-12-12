//! Lazy, identity-bound group connections. No background probing, public relay,
//! recursive peer search, unbounded retries or replay of file mutations.
use crate::{
    groups::{Groups, Packet, Server, Signed, key_id},
    model::now_ms,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
mod file_client;
mod download;
pub use download::{Download, DownloadBlock, DownloadOptions, SEGMENT_BYTES};
mod join;
pub use file_client::{DevicePath, FileLease, FileRequest, FileResponse, file_revision};
pub use join::{INVITATION_PREFIX, join_invitation};

const PROBE_STAGGER: Duration = Duration::from_millis(250);
const MAX_CONCURRENT_PROBES: usize = 3;
pub const TOTAL: Duration = Duration::from_secs(15);
pub const MAX_ATTEMPTS: usize = 6;
fn cooldown(count: u32) -> Duration {
    Duration::from_secs(match count {
        0 => 0,
        1 => 2,
        2 => 5,
        3 => 15,
        _ => 30,
    })
}
fn retryable(code: &str) -> bool {
    matches!(
        code,
        "timeout"
            | "transport_error"
            | "response_interrupted"
            | "connection_rejected_or_unreachable"
    )
}
fn address(url: &str) -> Option<std::net::SocketAddr> {
    url.strip_prefix("https://")?.parse().ok()
}
fn loopback(url: &str) -> bool {
    address(url).is_some_and(|a| a.ip().is_loopback())
}
fn route_type(url: &str) -> &'static str {
    match address(url).map(|a| a.ip()) {
        Some(ip) if ip.is_loopback() => "loopback",
        Some(std::net::IpAddr::V4(ip))
            if ip.octets()[0] == 100 && (64..=127).contains(&ip.octets()[1]) =>
        {
            "tailscale_address"
        }
        _ => "lan_address",
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Step {
    pub method: String,
    pub endpoint: Option<String>,
    pub outcome: String,
    pub code: String,
    pub duration_ms: u64,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub group: String,
    pub peer: String,
    pub trigger: String,
    pub started_at: u64,
    pub duration_ms: u64,
    pub outcome: String,
    pub certainty: String,
    pub endpoint: Option<String>,
    pub steps: Vec<Step>,
    #[serde(default)]
    pub attempts: usize,
    #[serde(default)]
    pub remaining_ms: u64,
    #[serde(default)]
    pub retry_after_ms: u64,
    #[serde(default)]
    pub route_type: Option<String>,
}
fn push_step(
    steps: &mut Vec<Step>,
    method: &str,
    endpoint: Option<&str>,
    outcome: &str,
    code: &str,
    start: Instant,
) {
    if steps.len() < 40 {
        steps.push(Step {
            method: method.into(),
            endpoint: endpoint.map(str::to_owned),
            outcome: outcome.into(),
            code: code.into(),
            duration_ms: start.elapsed().as_millis() as u64,
        });
    }
}
impl Report {
    fn step(
        &mut self,
        method: &str,
        endpoint: Option<&str>,
        outcome: &str,
        code: &str,
        start: Instant,
    ) {
        push_step(&mut self.steps, method, endpoint, outcome, code, start);
    }
}
/// A monotonically bounded budget. A network change never renews it.
pub struct Budget {
    start: Instant,
    seen: HashSet<String>,
    attempts: usize,
    retried: HashSet<String>,
}
impl Default for Budget {
    fn default() -> Self {
        Self {
            start: Instant::now(),
            seen: HashSet::new(),
            attempts: 0,
            retried: HashSet::new(),
        }
    }
}
impl Budget {
    pub fn remaining(&self) -> Duration {
        TOTAL.saturating_sub(self.start.elapsed())
    }
    pub fn admit(&mut self, endpoint: &str) -> bool {
        if self.remaining().is_zero()
            || self.attempts >= MAX_ATTEMPTS
            || !self.seen.insert(endpoint.trim_end_matches('/').into())
        {
            return false;
        }
        self.attempts += 1;
        true
    }
    pub fn retry(&mut self, endpoint: &str) -> bool {
        let key = endpoint.trim_end_matches('/');
        if !self.seen.contains(key)
            || self.remaining().is_zero()
            || self.attempts >= MAX_ATTEMPTS
            || !self.retried.insert(key.into())
        {
            return false;
        }
        self.attempts += 1;
        true
    }
}
#[derive(Clone, Serialize, Deserialize)]
struct Remembered {
    endpoint: String,
    at: u64,
}
#[derive(Clone)]
struct Failure {
    at: Instant,
    network: Vec<String>,
    count: u32,
    manual_at: Option<Instant>,
}
fn manual_wait(f: &Failure) -> Duration {
    f.manual_at
        .map(|t| Duration::from_secs(3).saturating_sub(t.elapsed()))
        .unwrap_or_default()
}
#[derive(Clone)]
struct Route {
    endpoint: String,
    fingerprint: String,
    client: reqwest::Client,
    username: String,
    password: String,
    network: Vec<String>,
    network_checked: Instant,
    verified: Instant,
    usable: bool,
    capabilities: Option<Value>,
}
pub struct Connector {
    groups: Arc<Groups>,
    routes: Mutex<HashMap<String, Route>>,
    reports: Mutex<VecDeque<Report>>,
    failures: Mutex<HashMap<String, Failure>>,
    remembered: Mutex<HashMap<String, Remembered>>,
    locks: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    active: Mutex<HashMap<String, Arc<tokio::sync::Notify>>>,
    file_epoch: Arc<std::sync::atomic::AtomicU64>,
}
// Dropping a timed-out/cancelled read must not leave a live-looking connection
// entry behind. A later request must never be cancelled through an old handle.
struct ActiveConnection<'a> {
    owner: &'a Connector,
    key: String,
    signal: Arc<tokio::sync::Notify>,
}
impl Drop for ActiveConnection<'_> {
    fn drop(&mut self) {
        let mut active = self.owner.active.lock().unwrap();
        if active
            .get(&self.key)
            .is_some_and(|v| Arc::ptr_eq(v, &self.signal))
        {
            active.remove(&self.key);
        }
    }
}
fn network_with_ifaces(endpoint: &str, ifaces: &[if_addrs::Interface]) -> Vec<String> {
    // UDP connect only asks the OS to select a route: no datagram is sent.
    // Unrelated Hyper-V/IMS/virtual adapters must not invalidate this route.
    let selected = address(endpoint).and_then(|target| {
        let socket = std::net::UdpSocket::bind(if target.is_ipv4() {
            "0.0.0.0:0"
        } else {
            "[::]:0"
        })
        .ok()?;
        socket.connect(target).ok()?;
        Some(socket.local_addr().ok()?.ip())
    });
    let mut values = ifaces
        .iter()
        .filter(|a| Some(a.ip()) == selected)
        .map(|a| format!("{}:{:?}", a.name, a.addr))
        .collect::<Vec<_>>();
    values.sort();
    values
}
fn network(endpoint: &str) -> Vec<String> {
    network_with_ifaces(endpoint, &if_addrs::get_if_addrs().unwrap_or_default())
}
fn member(groups: &Groups, group: &str, peer: &str) -> Result<Server, String> {
    groups.peer_server(group, peer).map_err(|e| e.to_string())
}
#[derive(Debug)]
struct Pin(String);
impl rustls::client::danger::ServerCertVerifier for Pin {
    fn verify_server_cert(
        &self,
        cert: &rustls::pki_types::CertificateDer<'_>,
        _: &[rustls::pki_types::CertificateDer<'_>],
        _: &rustls::pki_types::ServerName<'_>,
        _: &[u8],
        _: rustls::pki_types::UnixTime,
    ) -> Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
        if format!("{:x}", Sha256::digest(cert.as_ref())) != self.0 {
            return Err(rustls::Error::General("identity_mismatch".into()));
        }
        Ok(rustls::client::danger::ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        d: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(
            message,
            cert,
            d,
            &rustls::crypto::ring::default_provider().signature_verification_algorithms,
        )
    }
    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        d: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(
            message,
            cert,
            d,
            &rustls::crypto::ring::default_provider().signature_verification_algorithms,
        )
    }
    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        rustls::crypto::ring::default_provider()
            .signature_verification_algorithms
            .supported_schemes()
    }
}
fn client(pin: &str) -> Result<reqwest::Client, String> {
    let mut tls = rustls::ClientConfig::builder_with_provider(Arc::new(
        rustls::crypto::ring::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .map_err(|_| "tls_unavailable")?
    .dangerous()
    .with_custom_certificate_verifier(Arc::new(Pin(pin.into())))
    .with_no_client_auth();
    tls.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];
    reqwest::Client::builder()
        .use_preconfigured_tls(tls)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .tcp_nodelay(true)
        .tcp_keepalive(Some(Duration::from_secs(30)))
        .pool_max_idle_per_host(16)
        .http2_initial_stream_window_size(Some(8 * 1024 * 1024))
        .http2_initial_connection_window_size(Some(32 * 1024 * 1024))
        .http2_max_frame_size(Some(256 * 1024))
        .http2_keep_alive_interval(Some(Duration::from_secs(15)))
        .http2_keep_alive_timeout(Duration::from_secs(30))
        .http2_keep_alive_while_idle(true)
        .connect_timeout(Duration::from_millis(4500))
        .build()
        .map_err(|_| "tls_unavailable".into())
}
async fn reply(request: reqwest::RequestBuilder) -> Result<Value, String> {
    let mut response = request
        .timeout(Duration::from_secs(6))
        .send()
        .await
        .map_err(|e| {
        if e.is_timeout() {
            "timeout"
        } else if format!("{e:?}").contains("identity_mismatch") {
            "identity_mismatch"
        } else {
            "transport_error"
        }
        .to_string()
    })?;
    if !response.status().is_success() {
        return Err(format!("http_{}", response.status().as_u16()));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = tokio::time::timeout(Duration::from_secs(6), response.chunk())
        .await
        .map_err(|_| "timeout")?
        .map_err(|_| "response_interrupted")?
    {
        if bytes.len() + chunk.len() > 280000 {
            return Err("response_too_large".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| "invalid_response".into())
}
async fn phase_steps(
    request: reqwest::RequestBuilder,
    steps: &mut Vec<Step>,
    method: &str,
    endpoint: &str,
) -> Result<Value, String> {
    let start = Instant::now();
    let result = reply(request).await;
    push_step(
        steps,
        method,
        Some(endpoint),
        if result.is_ok() {
            "succeeded"
        } else {
            "failed"
        },
        result
            .as_ref()
            .err()
            .map(String::as_str)
            .unwrap_or("response_received"),
        start,
    );
    result
}
fn verify(proof: Signed, group: &str, nonce: &str, fp: &str, peer: &str) -> Result<(), String> {
    let c = proof.read().map_err(|_| "invalid_identity_proof")?;
    if c.kind != "server-auth"
        || c.group != group
        || c.nonce != nonce
        || c.label != fp
        || key_id(&c.key) != peer
        || c.key != c.issuer
        || c.server.is_some()
        || !c.name.is_empty()
        || c.invite
        || c.seq != 0
    {
        return Err("identity_mismatch".into());
    }
    Ok(())
}
pub fn terminal(code: &str) -> bool {
    matches!(
        code,
        "http_401"
            | "http_403"
            | "invalid_identity_proof"
            | "authorization_revoked"
            | "identity_mismatch"
    )
}
struct ProbeResult {
    method: &'static str,
    url: String,
    attempt_no: usize,
    start: Instant,
    attempt_network: Vec<String>,
    steps: Vec<Step>,
    outcome: Result<Route, String>,
}

async fn handshake_static(
    groups: Arc<Groups>,
    group: String,
    peer: String,
    server: Server,
    endpoint: String,
    attempt_network: Vec<String>,
    steps: &mut Vec<Step>,
) -> Result<Route, String> {
    Server {
        fingerprint: server.fingerprint.clone(),
        endpoints: vec![endpoint.clone()],
    }
    .validate()
    .map_err(|_| "invalid_endpoint")?;
    member(&groups, &group, &peer)?;
    let client = client(&server.fingerprint)?;
    let challenge = phase_steps(
        client
            .post(format!("{endpoint}/api/v1/groups/challenge"))
            .json(&json!({"groupId":group,"deviceId":groups.device_id()})),
        steps,
        "challenge",
        &endpoint,
    )
    .await?;
    let nonce = challenge["nonce"].as_str().ok_or("invalid_challenge")?;
    let result = phase_steps(
        client.post(format!("{endpoint}/api/v1/groups/session")).json(&json!({
            "groupId": group,
            "nonce": nonce,
            "packet": groups.packet(&group).map_err(|_| "authorization_revoked")?,
            "proof": groups.proof(&group, nonce, &server.fingerprint).map_err(|_| "authorization_revoked")?
        })),
        steps,
        "session",
        &endpoint,
    )
    .await?;
    verify(
        serde_json::from_value(result["serverProof"].clone())
            .map_err(|_| "invalid_identity_proof")?,
        &group,
        nonce,
        &server.fingerprint,
        &peer,
    )?;
    let packet: Packet =
        serde_json::from_value(result["packet"].clone()).map_err(|_| "invalid_response")?;
    groups
        .merge(&group, &packet)
        .map_err(|_| "invalid_identity_proof")?;
    let advertised = member(&groups, &group, &peer)?;
    if !advertised.endpoints.contains(&endpoint) || advertised.fingerprint != server.fingerprint {
        return Err("endpoint_not_signed".into());
    }
    let username = result["credential"]["username"]
        .as_str()
        .ok_or("invalid_response")?
        .to_string();
    let password = result["credential"]["password"]
        .as_str()
        .ok_or("invalid_response")?
        .to_string();
    let capabilities = if let Some(caps) = result.get("capabilities").filter(|v| v.is_object()) {
        caps.clone()
    } else {
        phase_steps(
            client
                .get(format!("{endpoint}/api/v1/capabilities"))
                .basic_auth(&username, Some(&password)),
            steps,
            "capabilities",
            &endpoint,
        )
        .await?
    };
    let now = Instant::now();
    Ok(Route {
        endpoint,
        fingerprint: server.fingerprint,
        client,
        username,
        password,
        network: attempt_network,
        network_checked: now,
        verified: now,
        usable: true,
        capabilities: Some(capabilities),
    })
}

fn order_candidates(
    manual: Option<&str>,
    cached: Option<&Route>,
    mut remembered: Vec<Remembered>,
    signed_endpoints: &[String],
    ifaces: &[if_addrs::Interface],
) -> VecDeque<(&'static str, String)> {
    let mut raw: Vec<(&'static str, String)> = Vec::new();
    if let Some(url) = manual {
        raw.push(("manual", url.trim_end_matches('/').into()));
    }
    if let Some(route) = cached {
        raw.push(("last_success", route.endpoint.trim_end_matches('/').into()));
    }
    remembered.sort_by_key(|v| std::cmp::Reverse(v.at));
    for v in remembered {
        raw.push(("last_success", v.endpoint.trim_end_matches('/').into()));
    }
    let mut signed: Vec<(u8, usize, String)> = signed_endpoints
        .iter()
        .enumerate()
        .map(|(i, url)| (endpoint_rank(url, ifaces), i, url.trim_end_matches('/').into()))
        .collect();
    signed.sort_by_key(|(rank, i, _)| (*rank, *i));
    for (_, _, url) in signed {
        raw.push(("known_address", url));
    }
    let mut seen = HashSet::new();
    let mut ordered = VecDeque::new();
    for (method, url) in raw {
        if seen.insert(url.clone()) {
            ordered.push_back((method, url));
        }
    }
    ordered
}

#[allow(clippy::too_many_arguments)]
fn launch_next_candidate(
    groups: &Arc<Groups>,
    group: &str,
    peer: &str,
    server: &Server,
    remote_addresses: bool,
    ifaces: &[if_addrs::Interface],
    candidates: &mut VecDeque<(&'static str, String)>,
    budget: &mut Budget,
    r: &mut Report,
    in_flight: &mut tokio::task::JoinSet<ProbeResult>,
    manual_in_flight: &mut bool,
) -> bool {
    while let Some((method, url)) = candidates.pop_front() {
        if remote_addresses
            && loopback(&url)
            && !matches!(method, "manual" | "last_success" | "warm_retry")
        {
            r.step(method, Some(&url), "skipped", "remote_loopback_ignored", Instant::now());
            continue;
        }
        if !matches!(method, "manual" | "last_success" | "warm_retry")
            && address(&url).is_some_and(|target| {
                !target.ip().is_loopback() && ifaces.iter().any(|a| a.ip() == target.ip())
            })
        {
            r.step(method, Some(&url), "skipped", "remote_self_address_ignored", Instant::now());
            continue;
        }
        let admitted = if method == "warm_retry" {
            budget.retry(&url)
        } else {
            budget.admit(&url)
        };
        if !admitted {
            r.step(
                method,
                Some(&url),
                "skipped",
                if budget.seen.contains(&url) {
                    "duplicate"
                } else {
                    "budget_exhausted"
                },
                Instant::now(),
            );
            if budget.remaining().is_zero() || budget.attempts >= MAX_ATTEMPTS {
                return false;
            }
            continue;
        }
        let attempt_no = budget.attempts;
        let timeout = budget.remaining().min(Duration::from_secs(
            if attempt_no == 1 || method == "last_success" {
                6
            } else {
                3
            },
        ));
        let attempt_network = network_with_ifaces(&url, ifaces);
        let groups_cloned = groups.clone();
        let group_owned = group.to_string();
        let peer_owned = peer.to_string();
        let server_cloned = server.clone();
        let network_cloned = attempt_network.clone();
        if method == "manual" {
            *manual_in_flight = true;
        }
        in_flight.spawn(async move {
            let start = Instant::now();
            let mut steps = Vec::new();
            let outcome = tokio::time::timeout(
                timeout,
                handshake_static(
                    groups_cloned,
                    group_owned,
                    peer_owned,
                    server_cloned,
                    url.clone(),
                    network_cloned,
                    &mut steps,
                ),
            )
            .await
            .unwrap_or_else(|_| Err("timeout".into()));
            ProbeResult {
                method,
                url,
                attempt_no,
                start,
                attempt_network,
                steps,
                outcome,
            }
        });
        return true;
    }
    false
}

impl Connector {
    pub fn new(groups: Arc<Groups>) -> Self {
        let remembered =
            serde_json::from_value::<HashMap<String, Remembered>>(groups.connection_history())
                .unwrap_or_default()
                .into_iter()
                .filter(|(_, v)| {
                    now_ms().saturating_sub(v.at) < 604800000
                        && now_ms() >= v.at
                        && address(&v.endpoint)
                            .is_some_and(|a| a.port() > 0 && crate::network_scope::allowed(a.ip()))
                })
                .take(128)
                .collect();
        Self {
            groups,
            routes: Mutex::new(HashMap::new()),
            reports: Mutex::new(VecDeque::new()),
            failures: Mutex::new(HashMap::new()),
            remembered: Mutex::new(remembered),
            locks: Mutex::new(HashMap::new()),
            active: Mutex::new(HashMap::new()),
            file_epoch: Arc::new(std::sync::atomic::AtomicU64::new(0)),
        }
    }
    pub fn diagnostics(&self) -> Vec<Report> {
        self.reports.lock().unwrap().iter().rev().cloned().collect()
    }
    pub fn invalidate(&self) {
        self.file_epoch
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        self.routes.lock().unwrap().clear();
        self.failures.lock().unwrap().clear();
        for n in self.active.lock().unwrap().values() {
            n.notify_one();
        }
    }
    pub fn cancel(&self, group: &str, peer: &str) -> bool {
        if let Some(n) = self.active.lock().unwrap().get(&format!("{group}:{peer}")) {
            n.notify_one();
            true
        } else {
            false
        }
    }
    pub fn record_external(&self,report:Report){self.record(report);}
    fn record(&self, report: Report) {
        let mut h = self.reports.lock().unwrap();
        if h.len() >= 20 {
            h.pop_front();
        }
        h.push_back(report);
    }
    /// Manual connect and file-read callers use the same bounded resolver. An
    /// optional manual private address is a hint, never new trust.
    pub async fn connect(
        &self,
        group: &str,
        peer: &str,
        manual: Option<String>,
        trigger: &str,
    ) -> Report {
        let key = format!("{group}:{peer}");
        let lock = {
            let mut locks = self.locks.lock().unwrap();
            if locks.len() >= 128 {
                locks.retain(|_, v| Arc::strong_count(v) > 1);
            }
            locks
                .entry(key.clone())
                .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
                .clone()
        };
        let started = Instant::now();
        let mut report = Report {
            group: group.into(),
            peer: peer.into(),
            trigger: trigger.chars().take(40).collect(),
            started_at: now_ms(),
            duration_ms: 0,
            outcome: "unreachable".into(),
            certainty: "unknown".into(),
            endpoint: None,
            steps: vec![],
            attempts: 0,
            remaining_ms: 15000,
            retry_after_ms: 0,
            route_type: None,
        };
        let (guard, waited) = match lock.try_lock() {
            Ok(v) => (v, false),
            Err(_) => match tokio::time::timeout(TOTAL, lock.lock()).await {
                Ok(v) => (v, true),
                Err(_) => {
                    report.step("coalesce", None, "failed", "busy", started);
                    self.record(report.clone());
                    return report;
                }
            },
        };
        let mut budget = Budget::default();
        // Waiting for a coalesced request counts against the same whole run.
        budget.start = started;
        let initial_endpoint = manual
            .clone()
            .or_else(|| {
                self.routes
                    .lock()
                    .unwrap()
                    .get(&key)
                    .map(|r| r.endpoint.clone())
            })
            .or_else(|| {
                member(&self.groups, group, peer)
                    .ok()
                    .and_then(|s| s.endpoints.first().cloned())
            })
            .unwrap_or_default();
        let initial_network = network(&initial_endpoint);
        if waited && manual.is_none() {
            let cached = self.routes.lock().unwrap().get(&key).cloned();
            if let Some(route) = cached.filter(|v| {
                v.usable
                    && v.network == network(&v.endpoint)
                    && v.verified.elapsed() < Duration::from_secs(5)
            }) {
                if member(&self.groups, group, peer).is_ok_and(|s| {
                    s.fingerprint == route.fingerprint && s.endpoints.contains(&route.endpoint)
                }) {
                    report.outcome = "connected".into();
                    report.certainty = "confirmed".into();
                    report.endpoint = Some(route.endpoint.clone());
                    report.duration_ms = started.elapsed().as_millis() as u64;
                    report.step(
                        "coalesce",
                        Some(&route.endpoint),
                        "succeeded",
                        "reused_verified_route",
                        started,
                    );
                    self.record(report.clone());
                    drop(guard);
                    return report;
                }
            }
        }
        let cancel = Arc::new(tokio::sync::Notify::new());
        self.active
            .lock()
            .unwrap()
            .insert(key.clone(), cancel.clone());
        let _active_connection = ActiveConnection {
            owner: self,
            key: key.clone(),
            signal: cancel.clone(),
        };
        let remaining = budget.remaining();
        let result = tokio::select! {
            result=self.resolve(group,peer,&key,manual,&initial_network,&mut budget,&mut report)=>result,
            _=cancel.notified()=>{report.outcome="cancelled".into();report.certainty="confirmed".into();report.step("budget",None,"cancelled","cancelled",Instant::now());None},
            _=tokio::time::sleep(remaining)=>{report.step("budget",None,"failed","budget_exhausted",Instant::now());None},
        };
        self.active.lock().unwrap().remove(&key);
        if result.is_none() {
            if let Some(route) = self.routes.lock().unwrap().get_mut(&key) {
                route.usable = false;
            }
        }
        if let Some(route) = result {
            report.outcome = "connected".into();
            report.certainty = "confirmed".into();
            report.endpoint = Some(route.endpoint.clone());
            report.route_type = Some(route_type(&route.endpoint).into());
            let hist_key = format!(
                "{key}:{}:{}",
                route.fingerprint,
                route_type(&route.endpoint)
            );
            let now = now_ms();
            let mut remembered = self.remembered.lock().unwrap();
            let persist_history = remembered.get(&hist_key).is_none_or(|prev| {
                prev.endpoint != route.endpoint || now.saturating_sub(prev.at) >= 3_600_000
            });
            if persist_history {
                if remembered.len() >= 128 && !remembered.contains_key(&hist_key) {
                    let oldest = remembered
                        .iter()
                        .min_by_key(|(_, v)| v.at)
                        .map(|(k, _)| k.clone());
                    if let Some(oldest) = oldest {
                        remembered.remove(&oldest);
                    }
                }
                remembered.insert(
                    hist_key,
                    Remembered {
                        endpoint: route.endpoint.clone(),
                        at: now,
                    },
                );
                if self
                    .groups
                    .save_connection_history(&serde_json::to_value(&*remembered).unwrap_or_default())
                    .is_err()
                {
                    report.step(
                        "history",
                        None,
                        "failed",
                        "history_not_saved",
                        Instant::now(),
                    );
                }
            }
            let mut routes = self.routes.lock().unwrap();
            if routes.len() >= 128 {
                routes.clear();
            }
            routes.insert(key.clone(), route);
            self.failures.lock().unwrap().remove(&key);
        } else if report.outcome == "unreachable" {
            let mut failures = self.failures.lock().unwrap();
            if failures.len() >= 128 {
                failures.clear();
            }
            let previous = failures.get(&key).filter(|f| f.network == initial_network);
            let count = previous.map_or(1, |f| f.count.saturating_add(1));
            let manual_at = if trigger == "manual" {
                Some(Instant::now())
            } else {
                previous.and_then(|f| f.manual_at)
            };
            report.retry_after_ms = cooldown(count).as_millis() as u64;
            failures.insert(
                key,
                Failure {
                    at: Instant::now(),
                    network: initial_network,
                    count,
                    manual_at,
                },
            );
        }
        report.duration_ms = started.elapsed().as_millis() as u64;
        report.attempts = budget.attempts;
        report.remaining_ms = budget.remaining().as_millis() as u64;
        drop(guard);
        self.record(report.clone());
        report
    }
    async fn resolve(
        &self,
        group: &str,
        peer: &str,
        key: &str,
        manual: Option<String>,
        initial: &[String],
        budget: &mut Budget,
        r: &mut Report,
    ) -> Option<Route> {
        let server = match member(&self.groups, group, peer) {
            Ok(v) => v,
            Err(_) => {
                r.outcome = "authorization_revoked".into();
                r.certainty = "confirmed".into();
                r.step(
                    "authorization",
                    None,
                    "failed",
                    "authorization_revoked",
                    Instant::now(),
                );
                return None;
            }
        };
        let failure = self
            .failures
            .lock()
            .unwrap()
            .get(key)
            .filter(|f| f.network == initial)
            .cloned();
        if let Some(f) = failure.filter(|f| {
            f.at.elapsed() < cooldown(f.count) || r.trigger == "manual" && !manual_wait(f).is_zero()
        }) {
            let manual_wait = manual_wait(&f);
            if r.trigger != "manual" || !manual_wait.is_zero() {
                r.outcome = "cooldown".into();
                r.retry_after_ms = if r.trigger == "manual" {
                    manual_wait
                } else {
                    cooldown(f.count).saturating_sub(f.at.elapsed())
                }
                .as_millis() as u64;
                r.step(
                    "budget",
                    None,
                    "skipped",
                    if r.trigger == "manual" {
                        "manual_rate_limited"
                    } else {
                        "cooldown"
                    },
                    Instant::now(),
                );
                return None;
            }
            r.step(
                "budget",
                None,
                "allowed",
                "manual_retry_allowed",
                Instant::now(),
            );
        }
        let cached = self.routes.lock().unwrap().get(key).cloned();
        if let Some(url) = manual.as_ref() {
            if (Server {
                fingerprint: server.fingerprint.clone(),
                endpoints: vec![url.clone()],
            })
            .validate()
            .is_err()
            {
                r.outcome = "invalid_endpoint".into();
                r.certainty = "confirmed".into();
                r.step("manual", None, "failed", "invalid_endpoint", Instant::now());
                return None;
            }
        }
        let prefix = format!("{key}:{}:", server.fingerprint);
        let remembered = self
            .remembered
            .lock()
            .unwrap()
            .iter()
            .filter(|(k, _)| k.starts_with(&prefix))
            .map(|(_, v)| v.clone())
            .collect::<Vec<_>>();
        let ifaces = if_addrs::get_if_addrs().unwrap_or_default();
        let mut candidates = order_candidates(
            manual.as_deref(),
            cached.as_ref(),
            remembered,
            &server.endpoints,
            &ifaces,
        );
        let mut discovered = false;
        let mut peers_queried = false;
        let mut network_waited = false;
        let mut warm_retried = false;
        let remote_addresses = server.endpoints.iter().any(|s| !loopback(s));
        let mut in_flight = tokio::task::JoinSet::new();
        let mut manual_in_flight = false;
        let mut next_stagger = tokio::time::Instant::now() + PROBE_STAGGER;
        loop {
            if in_flight.is_empty() {
                // Reserve space/time for discovery instead of spending the entire
                // budget knocking on up to sixteen obsolete addresses.
                if !peers_queried && (budget.attempts >= 3 || candidates.is_empty()) {
                    peers_queried = true;
                    let online = self
                        .routes
                        .lock()
                        .unwrap()
                        .iter()
                        .filter(|(k, v)| {
                            k.starts_with(&format!("{group}:"))
                                && k.as_str() != key
                                && v.usable
                                && v.verified.elapsed() < Duration::from_secs(300)
                                && v.network == network(&v.endpoint)
                        })
                        .take(2)
                        .map(|(k, v)| (k.clone(), v.clone()))
                        .collect::<Vec<_>>();
                    if online.is_empty() {
                        r.step(
                            "trusted_peers",
                            None,
                            "skipped",
                            "no_online_peer",
                            Instant::now(),
                        );
                    }
                    for (other_key, route) in online {
                        if budget.remaining().is_zero() || budget.attempts >= MAX_ATTEMPTS {
                            break;
                        }
                        let start = Instant::now();
                        let other = other_key.split(':').nth(1).unwrap_or("");
                        if member(&self.groups, group, other).is_err() {
                            continue;
                        }
                        budget.attempts += 1;
                        match tokio::time::timeout(
                            budget.remaining().min(Duration::from_secs(1)),
                            reply(
                                route
                                    .client
                                    .get(format!("{}/api/v1/groups/state", route.endpoint))
                                    .basic_auth(&route.username, Some(&route.password)),
                            ),
                        )
                        .await
                        {
                            Ok(Ok(v)) => {
                                let merged = serde_json::from_value::<Packet>(v)
                                    .ok()
                                    .is_some_and(|p| self.groups.merge(group, &p).is_ok());
                                r.step(
                                    "trusted_peers",
                                    Some(&route.endpoint),
                                    if merged { "succeeded" } else { "failed" },
                                    if merged {
                                        "signed_packet_received"
                                    } else {
                                        "invalid_identity_proof"
                                    },
                                    start,
                                );
                                if let Ok(s) = member(&self.groups, group, peer) {
                                    for url in s.endpoints {
                                        let url = url.trim_end_matches('/').to_string();
                                        if !budget.seen.contains(&url) {
                                            candidates.push_front(("trusted_peers", url));
                                        }
                                    }
                                }
                            }
                            _ => r.step(
                                "trusted_peers",
                                Some(&route.endpoint),
                                "failed",
                                "peer_unresponsive",
                                start,
                            ),
                        }
                    }
                }
                if !discovered && (budget.attempts >= 3 || candidates.is_empty()) {
                    discovered = true;
                    let start = Instant::now();
                    if budget.remaining() > Duration::from_millis(100)
                        && budget.attempts < MAX_ATTEMPTS
                    {
                        let fp = server.fingerprint.clone();
                        let duration = budget.remaining().min(Duration::from_secs(2));
                        match tokio::task::spawn_blocking(move || crate::discovery::find(&fp, duration))
                            .await
                        {
                            Ok(Ok(found)) => {
                                r.step(
                                    "mdns",
                                    None,
                                    if found.is_empty() {
                                        "inconclusive"
                                    } else {
                                        "succeeded"
                                    },
                                    if found.is_empty() {
                                        "no_matching_announcement"
                                    } else {
                                        "untrusted_hints_received"
                                    },
                                    start,
                                );
                                for url in found.into_iter().rev() {
                                    candidates.push_front(("mdns", url));
                                }
                            }
                            _ => r.step("mdns", None, "failed", "discovery_unavailable", start),
                        }
                    } else {
                        r.step("mdns", None, "skipped", "budget_exhausted", start);
                    }
                }
                if !candidates.is_empty() {
                    if matches!(candidates.front(), Some(("warm_retry", _))) && candidates.len() == 1
                    {
                        tokio::time::sleep(Duration::from_millis(120 + now_ms() % 101)).await;
                    }
                    if launch_next_candidate(
                        &self.groups,
                        group,
                        peer,
                        &server,
                        remote_addresses,
                        &ifaces,
                        &mut candidates,
                        budget,
                        r,
                        &mut in_flight,
                        &mut manual_in_flight,
                    ) {
                        next_stagger = tokio::time::Instant::now() + PROBE_STAGGER;
                        continue;
                    }
                }
                if in_flight.is_empty() {
                    break;
                }
            }

            let can_stagger = !manual_in_flight
                && !candidates.is_empty()
                && in_flight.len() < MAX_CONCURRENT_PROBES
                && budget.attempts < MAX_ATTEMPTS
                && !budget.remaining().is_zero()
                && candidates.front().is_some_and(|(m, _)| *m != "warm_retry");

            tokio::select! {
                joined = in_flight.join_next(), if !in_flight.is_empty() => {
                    let Some(Ok(probe)) = joined else {
                        continue;
                    };
                    if probe.method == "manual" {
                        manual_in_flight = false;
                    }
                    for step in probe.steps {
                        if r.steps.len() < 40 {
                            r.steps.push(step);
                        }
                    }
                    if probe.outcome.is_err() && network(&probe.url) != probe.attempt_network {
                        r.step(
                            probe.method,
                            Some(&probe.url),
                            "cancelled",
                            "local_network_changed",
                            probe.start,
                        );
                        if !network_waited && budget.remaining() > Duration::from_millis(300) {
                            network_waited = true;
                            in_flight.abort_all();
                            r.step("network", None, "waiting", "waiting_network", Instant::now());
                            tokio::time::sleep(Duration::from_millis(250)).await;
                            // Same URL on a new link is a different route attempt; the
                            // attempt counter and total deadline are NOT reset.
                            budget.seen.clear();
                            candidates.push_front((probe.method, probe.url));
                            continue;
                        }
                        r.outcome = "network_changed".into();
                        r.certainty = "confirmed".into();
                        in_flight.abort_all();
                        break;
                    }
                    match probe.outcome {
                        Ok(route) => {
                            in_flight.abort_all();
                            let changed = cached.as_ref().is_some_and(|c| c.endpoint != probe.url)
                                || !server.endpoints.contains(&probe.url);
                            r.step(
                                probe.method,
                                Some(&probe.url),
                                "succeeded",
                                if changed {
                                    "address_changed_verified"
                                } else {
                                    "identity_verified"
                                },
                                probe.start,
                            );
                            for skipped in ["trusted_peers", "mdns", "udp", "manual_help"] {
                                if !r.steps.iter().any(|s| s.method == skipped) {
                                    r.step(
                                        skipped,
                                        None,
                                        "skipped",
                                        "already_connected",
                                        Instant::now(),
                                    );
                                }
                            }
                            return Some(route);
                        }
                        Err(code) => {
                            r.step(probe.method, Some(&probe.url), "failed", &code, probe.start);
                            if terminal(&code) {
                                in_flight.abort_all();
                                r.outcome = "authorization_rejected".into();
                                r.certainty = "confirmed".into();
                                return None;
                            }
                            if !warm_retried
                                && retryable(&code)
                                && code != "timeout"
                                && (probe.attempt_no == 1 || probe.method == "last_success")
                                && budget.remaining() > Duration::from_millis(500)
                                && budget.attempts < MAX_ATTEMPTS
                            {
                                warm_retried = true;
                                r.step(
                                    "warm_retry",
                                    Some(&probe.url),
                                    "waiting",
                                    "bounded_transport_retry",
                                    Instant::now(),
                                );
                                candidates.push_back(("warm_retry", probe.url));
                            }
                            if !manual_in_flight
                                && in_flight.len() < MAX_CONCURRENT_PROBES
                                && candidates.front().is_some_and(|(m, _)| *m != "warm_retry")
                                && launch_next_candidate(
                                    &self.groups,
                                    group,
                                    peer,
                                    &server,
                                    remote_addresses,
                                    &ifaces,
                                    &mut candidates,
                                    budget,
                                    r,
                                    &mut in_flight,
                                    &mut manual_in_flight,
                                )
                            {
                                next_stagger = tokio::time::Instant::now() + PROBE_STAGGER;
                            }
                        }
                    }
                }
                () = tokio::time::sleep_until(next_stagger), if can_stagger => {
                    let _ = launch_next_candidate(
                        &self.groups,
                        group,
                        peer,
                        &server,
                        remote_addresses,
                        &ifaces,
                        &mut candidates,
                        budget,
                        r,
                        &mut in_flight,
                        &mut manual_in_flight,
                    );
                    next_stagger = tokio::time::Instant::now() + PROBE_STAGGER;
                }
            }
        }
        r.step("udp", None, "skipped", "not_enabled", Instant::now());
        r.step(
            "manual_help",
            None,
            "available",
            "enter_private_address_or_exchange_group_data",
            Instant::now(),
        );
        None
    }
}
fn endpoint_rank(url: &str, ifaces: &[if_addrs::Interface]) -> u8 {
    let address = url
        .strip_prefix("https://")
        .and_then(|s| s.parse::<std::net::SocketAddr>().ok())
        .map(|a| a.ip());
    match address {
        Some(std::net::IpAddr::V4(ip)) if ip.is_loopback() => 3,
        Some(std::net::IpAddr::V4(ip))
            if ifaces.iter().any(|a| match &a.addr {
                if_addrs::IfAddr::V4(v) if !v.ip.is_loopback() => {
                    (u32::from(v.ip) & u32::from(v.netmask))
                        == (u32::from(ip) & u32::from(v.netmask))
                }
                _ => false,
            }) =>
        {
            0
        }
        Some(std::net::IpAddr::V4(ip))
            if ip.octets()[0] == 100 && (64..=127).contains(&ip.octets()[1]) =>
        {
            if ifaces.iter().any(|a| {
                matches!(a.addr.ip(), std::net::IpAddr::V4(v) if v.octets()[0] == 100 && (64..=127).contains(&v.octets()[1]))
            }) {
                1
            } else {
                3
            }
        }
        _ => 2,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn budget_deduplicates_and_stops_after_six_attempts() {
        let mut b = Budget::default();
        assert!(b.admit("https://192.168.1.1:1"));
        assert!(!b.admit("https://192.168.1.1:1/"));
        for i in 2..=6 {
            assert!(b.admit(&format!("https://192.168.1.{i}:1")));
        }
        assert!(!b.admit("https://192.168.1.7:1"));
    }
    #[test]
    fn expired_budget_is_not_renewed_by_a_new_address() {
        let mut b = Budget::default();
        b.start = Instant::now() - TOTAL;
        assert!(!b.admit("https://192.168.1.2:1"));
    }
    #[test]
    fn authorization_failures_never_trigger_alternate_routes() {
        assert!(terminal("http_403"));
        assert!(terminal("http_401"));
        assert!(!terminal("timeout"));
        assert!(terminal("identity_mismatch"));
    }
    #[test]
    fn retries_count_and_never_extend_the_round() {
        let mut b = Budget::default();
        assert!(b.admit("a"));
        assert!(b.retry("a"));
        assert!(!b.retry("a"));
        assert_eq!(b.attempts, 2);
        b.start = Instant::now() - TOTAL;
        assert!(!b.admit("b"));
        assert!(!b.retry("b"));
    }
    #[test]
    fn backoff_and_failure_classification_are_bounded() {
        assert_eq!(
            (0..=5).map(|n| cooldown(n).as_secs()).collect::<Vec<_>>(),
            vec![0, 2, 5, 15, 30, 30]
        );
        for code in [
            "http_403",
            "identity_mismatch",
            "invalid_identity_proof",
            "authorization_revoked",
        ] {
            assert!(!retryable(code));
        }
        assert!(retryable("timeout"));
    }
    #[test]
    fn manual_interval_is_independent_of_the_short_automatic_cooldown() {
        let f = Failure {
            at: Instant::now() - Duration::from_millis(2500),
            network: vec![],
            count: 1,
            manual_at: Some(Instant::now() - Duration::from_millis(2500)),
        };
        assert!(f.at.elapsed() > cooldown(f.count));
        assert!(!manual_wait(&f).is_zero());
    }
    #[test]
    fn diagnostics_are_bounded_and_do_not_serialize_credentials() {
        let mut r = Report {
            group: "g".into(),
            peer: "p".into(),
            trigger: "open".into(),
            started_at: 0,
            duration_ms: 0,
            outcome: "unreachable".into(),
            certainty: "unknown".into(),
            endpoint: None,
            steps: vec![],
            attempts: 0,
            remaining_ms: 0,
            retry_after_ms: 0,
            route_type: None,
        };
        for _ in 0..100 {
            r.step(
                "mdns",
                None,
                "inconclusive",
                "no_matching_announcement",
                Instant::now(),
            );
        }
        assert_eq!(r.steps.len(), 40);
        assert!(!serde_json::to_string(&r).unwrap().contains("password"));
    }
    #[test]
    fn candidate_ordering_prefers_manual_then_last_success_then_ranked_known_addresses() {
        let ifaces = vec![];
        let cached = Route {
            endpoint: "https://100.64.0.9:39129/".into(),
            fingerprint: "f".repeat(64),
            client: client(&"f".repeat(64)).unwrap(),
            username: "u".into(),
            password: "p".into(),
            network: vec![],
            network_checked: Instant::now(),
            verified: Instant::now(),
            usable: true,
            capabilities: None,
        };
        let remembered = vec![
            Remembered {
                endpoint: "https://192.168.1.5:39129".into(),
                at: 100,
            },
            Remembered {
                endpoint: "https://100.64.0.10:39129".into(),
                at: 200,
            },
        ];
        let signed = vec![
            "https://127.0.0.1:39129".into(),
            "https://192.168.1.20:39129".into(),
            "https://100.64.0.9:39129".into(),
        ];
        let ordered = order_candidates(
            Some("https://192.168.9.9:39129/"),
            Some(&cached),
            remembered,
            &signed,
            &ifaces,
        );
        assert_eq!(
            ordered.into_iter().collect::<Vec<_>>(),
            vec![
                ("manual", "https://192.168.9.9:39129".into()),
                ("last_success", "https://100.64.0.9:39129".into()),
                ("last_success", "https://100.64.0.10:39129".into()),
                ("last_success", "https://192.168.1.5:39129".into()),
                ("known_address", "https://192.168.1.20:39129".into()),
                ("known_address", "https://127.0.0.1:39129".into()),
            ]
        );
    }
}
