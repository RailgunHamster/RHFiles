//! Each listener owns its workers, device sessions, WebDAV and storage. Only
//! the existing desktop group authority resides outside this component.
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use rhfiles_module_abi::{DesktopServiceStart, Factory, RequestV1, ServiceV1, BAD_ABI, V1};
use rhfiles_modules::native::{self, Reply};
use rhfiles_service::{
    groups::{authority::Request, Groups, Packet, Server, ServerGroupBackend, Signed},
    Error, Permissions, Service, ShareConfig, UpdateReservation,
};
use serde::{de::DeserializeOwned, Deserialize};
use serde_json::{json, Value};
use std::{
    ffi::c_void,
    mem::size_of,
    net::SocketAddr,
    path::PathBuf,
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};

struct Authority {
    callback: Factory,
    public: String,
}
impl Authority {
    fn ask<T: DeserializeOwned>(&self, request: Request) -> rhfiles_service::Result<T> {
        let fail = || Error::new("invalid_group", "设备组授权接口不可用");
        let encoded = serde_json::to_vec(&request).map_err(|_| fail())?;
        match unsafe { native::call(self.callback, "group.authority", &encoded) } {
            Some(Reply::Json(data)) => serde_json::from_slice(&data).map_err(|_| fail()),
            Some(Reply::Error(data)) => {
                let (code, msg): (String, String) =
                    serde_json::from_str(&data).map_err(|_| fail())?;
                Err(Error::new(
                    match code.as_str() {
                        "forbidden" => "forbidden",
                        "unauthorized" => "unauthorized",
                        "unsupported" => "unsupported",
                        _ => "invalid_group",
                    },
                    msg,
                ))
            }
            _ => Err(fail()),
        }
    }
}
impl ServerGroupBackend for Authority {
    fn public_key(&self) -> String {
        self.public.clone()
    }
    fn packet(&self, id: &str) -> rhfiles_service::Result<Packet> {
        self.ask(Request::Packet { id: id.into() })
    }
    fn advertise(&self, server: Server) -> rhfiles_service::Result<()> {
        self.ask(Request::Advertise { server })
    }
    fn accept(&self, id: &str, packet: &Packet, peer: &str) -> rhfiles_service::Result<String> {
        self.ask(Request::Accept {
            id: id.into(),
            packet: packet.clone(),
            peer: peer.into(),
        })
    }
    fn access(
        &self,
        id: &str,
        peer: &str,
        files: bool,
    ) -> rhfiles_service::Result<(Permissions, String)> {
        self.ask(Request::Access {
            id: id.into(),
            peer: peer.into(),
            files,
        })
    }
    fn durable_binding(&self, id: &str, peer: &str) -> rhfiles_service::Result<Option<String>> {
        self.ask(Request::Binding {
            id: id.into(),
            peer: peer.into(),
        })
        .map(Some)
    }
    fn sign(&self, bytes: &[u8]) -> rhfiles_service::Result<Vec<u8>> {
        let signature: String = self.ask(Request::SignServerProof {
            message: B64.encode(bytes),
        })?;
        B64.decode(signature)
            .map_err(|_| Error::new("invalid_group", "设备组签名无效"))
    }
    fn approve(&self, id: &str, request: &Signed, invite: bool) -> rhfiles_service::Result<Packet> {
        self.ask(Request::Approve {
            id: id.into(),
            request: request.clone(),
            invite,
        })
    }
    fn require_inviter(&self, id: &str) -> rhfiles_service::Result<()> {
        self.ask(Request::RequireInviter { id: id.into() })
    }
    fn state(&self) -> rhfiles_service::Result<Value> {
        self.ask(Request::State)
    }
}

fn default_true() -> bool {
    true
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Start {
    data: PathBuf,
    shares: Vec<ShareConfig>,
    bind: SocketAddr,
    protected: Vec<PathBuf>,
    #[serde(default = "default_true", rename = "shareRecycleBin")]
    share_recycle_bin: bool,
}
struct Instance {
    id: u64,
    service: Service,
    reservation: Option<UpdateReservation>,
}
#[derive(Default)]
struct Host {
    last: u64,
    active: Option<Instance>,
}
static HOST: OnceLock<Mutex<Host>> = OnceLock::new();
unsafe fn run(op: &[u8], request: &RequestV1) -> Result<Value, String> {
    let mut host = HOST
        .get_or_init(Default::default)
        .lock()
        .map_err(|_| "File service unavailable")?;
    if op == b"start" {
        if host.active.is_some() {
            return Err("文件服务已经运行".into());
        }
        if request.input.len != size_of::<DesktopServiceStart>() || request.input.data.is_null() {
            return Err("Invalid file service record".into());
        }
        let start = request
            .input
            .data
            .cast::<DesktopServiceStart>()
            .read_unaligned();
        let args: Start =
            serde_json::from_slice(start.config.view().ok_or("Missing file service config")?)
                .map_err(|e| e.to_string())?;
        let callback = start.authority.ok_or("Missing device group authority")?;
        let mut authority = Authority {
            callback,
            public: String::new(),
        };
        authority.public = authority
            .ask(Request::PublicKey)
            .map_err(|e| e.to_string())?;
        let groups = Groups::with_server_backend(&args.data, Arc::new(authority))
            .map_err(|e| e.to_string())?;
        let id = host
            .last
            .checked_add(1)
            .ok_or("File service generation exhausted")?;
        let service = Service::start_grouped(
            &args.data,
            args.shares,
            args.bind,
            &args.protected,
            Arc::new(groups),
        )
        .map_err(|e| e.to_string())?;
        service.set_recycle_bin_access(args.share_recycle_bin);
        let result = json!({"id":id,"status":service.status()});
        host.last = id;
        host.active = Some(Instance {
            id,
            service,
            reservation: None,
        });
        return Ok(result);
    }
    let input: Value =
        serde_json::from_slice(request.input.view().ok_or("Missing file service request")?)
            .map_err(|e| e.to_string())?;
    let instance = host
        .active
        .as_mut()
        .filter(|v| Some(v.id) == input["id"].as_u64())
        .ok_or("File service instance has closed")?;
    let args = &input["args"];
    let string = |k: &str| {
        args[k]
            .as_str()
            .ok_or_else(|| format!("Missing argument {k}"))
    };
    let quiet = || {
        args["ms"]
            .as_u64()
            .map(Duration::from_millis)
            .ok_or("Invalid quiet period")
    };
    let service = &instance.service;
    Ok(match op {
        b"status" => json!(service.status()),
        b"diagnostics" => json!(service.webdav_diagnostics()),
        b"activity" => json!(service.update_activity(quiet()?)),
        b"reserve" => {
            if instance.reservation.is_some() {
                return Err("[update_busy] 服务正在更新".into());
            }
            instance.reservation = Some(
                service
                    .reserve_update(quiet()?)
                    .map_err(|e| format!("[{}] {}", e.code, e.message))?,
            );
            Value::Null
        }
        b"release" => {
            instance.reservation.take();
            Value::Null
        }
        b"advertise" => {
            service.advertise_group_host().map_err(|e| e.to_string())?;
            Value::Null
        }
        b"invitation" => service
            .group_invitation(
                string("group")?,
                args["invite"].as_bool().ok_or("Invalid invitation")?,
            )
            .map_err(|e| e.to_string())?,
        b"webdav-enable" => service
            .enable_webdav_compatibility(
                string("domain")?,
                args["port"]
                    .as_u64()
                    .and_then(|v| u16::try_from(v).ok())
                    .ok_or("Invalid port")?,
                string("certificate")?.as_ref(),
                string("key")?.as_ref(),
            )
            .map_err(|e| e.to_string())?,
        b"webdav-disable" => {
            service.disable_webdav_compatibility();
            Value::Null
        }
        b"credentials" => service
            .webdav_credentials(string("group")?, string("peer")?)
            .map_err(|e| e.to_string())?,
        b"revoke" => {
            service
                .revoke_webdav_credentials(string("group")?, string("peer")?)
                .map_err(|e| e.to_string())?;
            Value::Null
        }
        b"recycle-bin-access" => {
            service.set_recycle_bin_access(
                args["enabled"].as_bool().ok_or("Invalid recycle bin access flag")?,
            );
            Value::Null
        }
        b"stop" => {
            host.active.take();
            Value::Null
        }
        _ => return Err("Unknown file service operation".into()),
    })
}
unsafe extern "C" fn invoke(_: *const c_void, request: *const RequestV1) -> i32 {
    let Some(request) = request.as_ref() else {
        return BAD_ABI;
    };
    if request.size < size_of::<RequestV1>() as u32 || request.version != V1 {
        return BAD_ABI;
    }
    let Some(op) = request.operation.view() else {
        return BAD_ABI;
    };
    let Some(write) = request.write else {
        return BAD_ABI;
    };
    let (status, out) = match run(op, request) {
        Ok(v) => (1, v.to_string()),
        Err(e) => (-2, e),
    };
    if write(request.context, out.as_bytes().into()) == 1 {
        status
    } else {
        BAD_ABI
    }
}
/// # Safety
/// The loader supplies an aligned writable service table.
#[no_mangle]
pub unsafe extern "C" fn rhfiles_plugin_factory_v1(out: *mut ServiceV1, capacity: usize) -> i32 {
    rhfiles_module_abi::export(out, capacity, b"desktop-file-server", invoke)
}
