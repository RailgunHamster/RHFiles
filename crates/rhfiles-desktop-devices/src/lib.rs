use rhfiles_service::connection::DevicePath;
use serde_json::{Value, json};
fn info(path: &DevicePath, raw: &Value) -> Result<Value, String> {
    let name = raw["name"]
        .as_str()
        .ok_or("[invalid_response] 远端文件缺少名称")?;
    let is_dir = raw["isDir"]
        .as_bool()
        .ok_or("[invalid_response] 远端文件缺少类型")?;
    let remote = DevicePath::new(
        &path.group,
        &path.peer,
        raw["path"]
            .as_str()
            .ok_or("[invalid_response] 远端文件缺少路径")?,
    )?;
    let size = raw["size"]
        .as_u64()
        .ok_or("[invalid_response] 远端文件大小无效")?;
    // Older servers inherited Windows volume-root hidden/system attributes.
    // A signed, explicitly shared mount must remain navigable in the device
    // root even before that server is upgraded. Never unhide its descendants.
    let share_mount = is_dir && !remote.path.trim_start_matches('/').contains('/');
    let ms = raw["modifiedMs"].as_i64().unwrap_or(0);
    let extension = if is_dir {
        String::new()
    } else {
        std::path::Path::new(name)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_lowercase()
    };
    Ok(
        json!({"name":name,"path":remote.uri(),"is_dir":is_dir,"extension":extension,"size":size,"size_display":rhfiles_desktop_contract::format_size(size),
        "modified_ts":ms,"created_ts":raw["createdMs"].as_u64().unwrap_or(0),"modified":"","created":"","folder_size":null,"is_hidden":!share_mount&&raw["isHidden"].as_bool().unwrap_or_else(||name.starts_with('.')),"is_system":!share_mount&&raw["isSystem"]==true,"is_dot":!share_mount&&name.starts_with('.'),
        "remote":true,"remote_revision":raw["revision"],"remote_mutation_revision":raw["linkRevision"],"attributes":"RHFiles","readonly":raw["readonly"]==true,
        "is_volume_root":if share_mount {raw["isVolumeRoot"].as_bool()} else {Some(false)},
        "volume_name":if share_mount {raw["volumeName"].as_str()} else {None},
        "total_bytes":raw["totalBytes"].as_u64(),"free_bytes":raw["freeBytes"].as_u64()}),
    )
}
#[cfg(test)]
mod entry_tests {
    use super::*;
    #[test]
    fn shared_volume_keeps_its_address_and_ignores_child_labels() {
        let root = DevicePath::new(&"1".repeat(64), &"2".repeat(64), "/").unwrap();
        let mut raw = json!({"name":"Alias","path":"/Alias","isDir":true,"size":0,"isVolumeRoot":true,"volumeName":"Data (D:)","totalBytes":12345,"freeBytes":0});
        let drive = info(&root, &raw).unwrap();
        assert_eq!(drive["name"], "Alias");
        assert_eq!(drive["volume_name"], "Data (D:)");
        assert_eq!(drive["is_volume_root"], true);
        assert_eq!(drive["free_bytes"], 0);
        raw["path"] = json!("/Alias/D");
        let folder = info(&root, &raw).unwrap();
        assert_eq!(folder["is_volume_root"], false);
        assert!(folder["volume_name"].is_null());
    }
    #[test]
    fn legacy_hidden_system_share_mounts_stay_visible_but_descendants_do_not() {
        let group = "1".repeat(64);
        let peer = "2".repeat(64);
        let root = DevicePath::new(&group, &peer, "/").unwrap();
        let raw = json!({"name":"D","path":"/D","isDir":true,"size":0,"isHidden":true,"isSystem":true,"readonly":true,"revision":"test"});
        let mount = info(&root, &raw).unwrap();
        assert_eq!(mount["is_hidden"], false);
        assert_eq!(mount["is_system"], false);
        assert_eq!(mount["is_dot"], false);
        assert_eq!(mount["readonly"], true);
        let share = DevicePath::new(&group, &peer, "/D").unwrap();
        let direct = info(&share, &raw).unwrap();
        assert_eq!(direct["is_system"], false);
        let child=info(&share,&json!({"name":".hidden","path":"/D/.hidden","isDir":true,"size":0,"isHidden":true,"isSystem":true})).unwrap();
        assert_eq!(child["is_hidden"], true);
        assert_eq!(child["is_system"], true);
        assert_eq!(child["is_dot"], true);
    }
}
rhfiles_desktop_contract::provider!("desktop-devices", |task, op, input| {
    match op {
        "stat" => {
            let (uri, raw): (String, Value) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(info(&DevicePath::parse(&uri)?, &raw)?)).map_err(|e| e.to_string())
        }
        "page" => {
            let (uri, raw): (String, Vec<Value>) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            let path = DevicePath::parse(&uri)?;
            serde_json::to_vec(
                &(raw
                    .iter()
                    .map(|row| info(&path, row))
                    .collect::<Result<Vec<_>, _>>()?),
            )
            .map_err(|e| e.to_string())
        }
        _ => Err(format!("Unsupported desktop-devices operation: {op}")),
    }
});
