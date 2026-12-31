//! Saved protocol locations share password-free configuration with Android.
//! Credentials/SSH trust never cross the JS bridge on reads or config sync.
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, io::Write, path::PathBuf, sync::Mutex};
use tauri::Emitter;
static PROTOCOL: crate::business::Provider =
    crate::business::Provider::new("desktop-protocols", "rhfiles_desktop_protocols");
static VAULT_LOCK: Mutex<()> = Mutex::new(());
#[derive(Default, Clone, Serialize, Deserialize)]
struct Secret {
    binding: String,
    password: String,
    pin: String,
}
fn err(e: impl ToString) -> String {
    e.to_string()
}
fn field<'a>(v: &'a Value, key: &str) -> Result<&'a str, String> {
    v[key].as_str().ok_or_else(|| format!("Missing {key}"))
}
fn scope() -> Result<(PathBuf, Vec<u8>), String> {
    let dir = crate::profile::data_dir()?;
    std::fs::create_dir_all(&dir).map_err(err)?;
    let scope = format!(
        "RHFiles network locations v1\0{}",
        std::fs::canonicalize(&dir).map_err(err)?.display()
    )
    .into_bytes();
    Ok((
        dir.join(if cfg!(target_os = "macos") {
            "network-secrets.sealed"
        } else {
            "network-secrets.dpapi"
        }),
        scope,
    ))
}
fn vault() -> Result<BTreeMap<String, Secret>, String> {
    let (path, scope) = scope()?;
    match std::fs::read(path) {
        Ok(data) => {
            serde_json::from_slice(&crate::config_sync::crypt(&data, &scope, false)?).map_err(err)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
        Err(e) => Err(err(e)),
    }
}
fn save_vault(v: &BTreeMap<String, Secret>) -> Result<(), String> {
    let (path, scope) = scope()?;
    let data = crate::config_sync::crypt(&serde_json::to_vec(v).map_err(err)?, &scope, true)?;
    let mut file =
        tempfile::NamedTempFile::new_in(path.parent().ok_or("Invalid vault path")?).map_err(err)?;
    file.write_all(&data)
        .and_then(|_| file.as_file().sync_all())
        .map_err(err)?;
    file.persist(path).map_err(err)?;
    Ok(())
}
fn binding(c: &Value) -> String {
    let mut c = c.clone();
    if let Some(o) = c.as_object_mut() {
        o.remove("name");
    }
    format!("{:x}", Sha256::digest(c.to_string()))
}
fn saved(id: &str) -> Result<(Value, Secret), String> {
    let p = crate::config_sync::network_profiles()?
        .into_iter()
        .find(|p| p["id"] == id)
        .ok_or("[not_found] Network location removed")?;
    let c = p["config"].clone();
    let secret = vault()?
        .remove(id)
        .filter(|s| s.binding == binding(&c))
        .unwrap_or_default();
    Ok((c, secret))
}
fn id() -> Result<String, String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(err)?;
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    let s = bytes.iter().map(|b| format!("{b:02x}")).collect::<String>();
    Ok(format!(
        "{}-{}-{}-{}-{}",
        &s[..8],
        &s[8..12],
        &s[12..16],
        &s[16..20],
        &s[20..]
    ))
}
fn port(c: &Value) -> u16 {
    c["port"].as_u64().unwrap_or(match c["type"].as_str() {
        Some("sftp") => 22,
        Some("smb") => 445,
        _ => 21,
    }) as u16
}
fn path(value: &str) -> Result<String, String> {
    if value.len() > 27000
        || !value.starts_with('/')
        || value
            .split('/')
            .any(|p| p == ".." || p == "." || p.contains(['\\', '\0', '\r', '\n']))
    {
        return Err("[invalid_path] Invalid remote path".into());
    }
    Ok(value.into())
}
#[tauri::command]
pub async fn network_location(
    action: String,
    args: Value,
    app: tauri::AppHandle,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || command(&action, &args, &app))
        .await
        .map_err(err)?
}
fn command(action: &str, args: &Value, app: &tauri::AppHandle) -> Result<Value, String> {
    #[cfg(not(any(windows, target_os = "macos")))]
    if action != "list" {
        return Err("[unsupported] Saved network locations require this platform's secure credential integration; no metadata or password was changed".into());
    }
    if !args.is_object() {
        return Err("Invalid arguments".into());
    }
    match action {
        "list" => {
            let _lock = VAULT_LOCK.lock().map_err(err)?;
            let secrets = vault()?;
            let profiles=crate::config_sync::network_profiles()?.into_iter().map(|p|{let id=p["id"].as_str().unwrap_or("");let secret=secrets.get(id).filter(|s|s.binding==binding(&p["config"]));json!({"id":id,"config":p["config"],"hasPassword":secret.is_some_and(|s|!s.password.is_empty()),"fingerprint":secret.map(|s|s.pin.as_str()).unwrap_or("")})}).collect::<Vec<_>>();
            Ok(json!({"profiles":profiles}))
        }
        "save" | "remove" => {
            let _lock = VAULT_LOCK.lock().map_err(err)?;
            let id = args["id"].as_str().map(str::to_owned).unwrap_or(id()?);
            let remove = action == "remove";
            let config = args["config"].clone();
            let mut v = vault()?;
            if !remove {
                let b = binding(&config);
                let old = v.remove(&id).filter(|s| s.binding == b).unwrap_or_default();
                let password = if args["clearPassword"] == true {
                    String::new()
                } else {
                    args["password"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .unwrap_or(&old.password)
                        .into()
                };
                if password.len() > 8192 {
                    return Err("Password too long".into());
                }
                #[cfg(target_os = "macos")]
                if config["type"] == "smb" && !password.is_empty() {
                    return Err("SMB 密码由 macOS 连接窗口处理 / Enter the SMB password in the macOS connection dialog".into());
                }
                v.insert(
                    id.clone(),
                    Secret {
                        binding: b,
                        password,
                        pin: args["fingerprint"]
                            .as_str()
                            .filter(|s| s.starts_with("SHA256:") && s.len() < 128)
                            .unwrap_or(&old.pin)
                            .into(),
                    },
                );
            } else {
                v.remove(&id);
            }
            // Validate metadata before storing any secret. Metadata errors cannot
            // result in a half-created visible profile.
            crate::config_sync::save_network_profile(json!({"id":id,"config":config}), remove)?;
            save_vault(&v)?;
            let _ = app.emit("config-sync-changed", json!({"networkLocations":true}));
            Ok(json!({"id":id}))
        }
        "probe" => {
            crate::config_sync::validate_network_config(&args["config"])?;
            if args["config"]["type"] != "sftp" {
                return Err("Only SFTP uses SSH fingerprints".into());
            }
            execute(
                args["config"].clone(),
                Secret::default(),
                "fingerprint",
                json!({}),
            )
        }
        "open" => {
            let (c, secret) = saved(field(args, "id")?)?;
            #[cfg(target_os = "macos")]
            if c["type"] == "smb" {
                return crate::macos::open_saved_share(
                    &c,
                    &path(args["path"].as_str().unwrap_or("/"))?,
                );
            }
            #[cfg(windows)]
            if c["type"] == "smb" {
                if port(&c) != 445 || field(&c, "host")?.contains(':') {
                    return Err(
                        "Windows SMB requires port 445 and a hostname or IPv4 address".into(),
                    );
                }
                let host = field(&c, "host")?;
                let share = c["share"].as_str().unwrap_or("");
                let unc = format!(
                    "\\\\{host}{}",
                    if share.is_empty() {
                        String::new()
                    } else {
                        format!("\\{share}")
                    }
                );
                if !secret.password.is_empty() {
                    crate::network_io::execute_protocol(
                        host,
                        crate::network_io::Request::Protocol {
                            config: c.clone(),
                            password: secret.password,
                            pin: String::new(),
                            action: "smb_connect".into(),
                            args: json!({}),
                        },
                    )?;
                }
                return Ok(json!({"path":unc}));
            }
            #[cfg(not(windows))]
            let _ = secret;
            Ok(json!({"path":format!("remote://{}/",field(args,"id")?)}))
        }
        "fs" => {
            let (c, s) = saved(field(args, "id")?)?;
            let op = field(args, "operation")?;
            let mut a = args.clone();
            a["path"] = json!(path(args["path"].as_str().unwrap_or("/"))?);
            if op == "download" {
                let dest = PathBuf::from(field(args, "localPath")?);
                if !dest.is_absolute() || dest.to_string_lossy().contains("://") {
                    return Err("Invalid local destination".into());
                }
                let parent = dest.parent().ok_or("No local destination folder")?;
                let temp = tempfile::NamedTempFile::new_in(parent).map_err(err)?;
                a["localPath"] = json!(temp.path());
                let result = execute(c, s, op, a)?;
                temp.as_file().sync_all().map_err(err)?;
                temp.persist_noclobber(dest).map_err(err)?;
                return Ok(result);
            }
            execute(c, s, op, a)
        }
        _ => Err("Unknown network-location action".into()),
    }
}
fn execute(config: Value, secret: Secret, action: &str, args: Value) -> Result<Value, String> {
    #[cfg(windows)]
    {
        let host = config["host"]
            .as_str()
            .or(config["url"].as_str())
            .unwrap_or("network-location")
            .to_string();
        return crate::network_io::execute_protocol(
            &host,
            crate::network_io::Request::Protocol {
                config,
                password: secret.password,
                pin: secret.pin,
                action: action.into(),
                args,
            },
        );
    }
    #[cfg(not(windows))]
    dispatch(config, secret.password, secret.pin, action, args)
}
pub(crate) fn dispatch(
    config: Value,
    password: String,
    pin: String,
    action: &str,
    args: Value,
) -> Result<Value, String> {
    PROTOCOL.call("protocol", (config, password, pin, action, args))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn credentials_are_bound_to_identity_not_labels() {
        let a = json!({"type":"sftp","host":"one","port":22,"username":"me","name":"A"});
        let mut b = a.clone();
        b["name"] = json!("renamed");
        assert_eq!(binding(&a), binding(&b));
        for key in ["host", "username", "type"] {
            let mut b = a.clone();
            b[key] = json!("other");
            assert_ne!(binding(&a), binding(&b));
        }
    }
}
