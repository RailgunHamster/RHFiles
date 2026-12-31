#[cfg(test)]
#[path = "../../../src-tauri/src/test_support.rs"]
mod test_support;
use rhfiles_desktop_contract::*;
use std::collections::HashMap;

#[cfg(test)]
#[path = "db_business_tests.rs"]
mod business_tests;

use rhfiles_desktop_contract::schema::open_db;

fn db_save_tags(profile: &std::path::Path, path: String, tags: Vec<String>) -> Result<(), String> {
    let conn = open_db(&profile.join("rhfiles.db"))?;
    let tags_json = serde_json::to_string(&tags).map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT OR REPLACE INTO tags (path, tags) VALUES (?1, ?2)",
        rusqlite::params![path, tags_json],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn db_load_tags(profile: &std::path::Path, path: String) -> Result<Vec<String>, String> {
    let conn = open_db(&profile.join("rhfiles.db"))?;
    let mut stmt = conn
        .prepare("SELECT tags FROM tags WHERE path = ?1")
        .map_err(|e| e.to_string())?;
    let result = stmt
        .query_row(rusqlite::params![path], |row| row.get::<_, String>(0))
        .ok();
    match result {
        Some(json) => serde_json::from_str(&json).map_err(|e| e.to_string()),
        None => Ok(Vec::new()),
    }
}

fn db_load_all_tags(profile: &std::path::Path) -> Result<HashMap<String, Vec<String>>, String> {
    let conn = open_db(&profile.join("rhfiles.db"))?;
    let mut stmt = conn
        .prepare("SELECT path, tags FROM tags")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| e.to_string())?;
    let mut map = HashMap::new();
    for row in rows {
        let (path, tags_json) = row.map_err(|e| e.to_string())?;
        let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
        map.insert(path, tags);
    }
    Ok(map)
}

fn db_save_layout(profile: &std::path::Path, path: String, layout: String) -> Result<(), String> {
    let conn = open_db(&profile.join("rhfiles.db"))?;
    conn.execute(
        "INSERT OR REPLACE INTO folder_layouts (path, layout) VALUES (?1, ?2)",
        rusqlite::params![path, layout],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn db_load_layout(profile: &std::path::Path, path: String) -> Result<Option<String>, String> {
    let conn = open_db(&profile.join("rhfiles.db"))?;
    let mut stmt = conn
        .prepare("SELECT layout FROM folder_layouts WHERE path = ?1")
        .map_err(|e| e.to_string())?;
    Ok(stmt
        .query_row(rusqlite::params![path], |row| row.get::<_, String>(0))
        .ok())
}

fn db_save_pinned(profile: &std::path::Path, paths: Vec<(String, String)>) -> Result<(), String> {
    let conn = open_db(&profile.join("rhfiles.db"))?;
    save_pinned(&conn, &paths)
}

fn save_pinned(conn: &rusqlite::Connection, paths: &[(String, String)]) -> Result<(), String> {
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM pinned", [])
        .map_err(|e| e.to_string())?;
    for (i, (path, name)) in paths.iter().enumerate() {
        tx.execute(
            "INSERT INTO pinned (path, name, ord) VALUES (?1, ?2, ?3)",
            rusqlite::params![path, name, i],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())
}

fn db_load_pinned(profile: &std::path::Path) -> Result<Vec<(String, String)>, String> {
    let conn = open_db(&profile.join("rhfiles.db"))?;
    load_pinned(&conn)
}

fn load_pinned(conn: &rusqlite::Connection) -> Result<Vec<(String, String)>, String> {
    let mut stmt = conn
        .prepare("SELECT path, name FROM pinned ORDER BY ord")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| e.to_string())?;
    let mut result = Vec::new();
    for row in rows {
        result.push(row.map_err(|e| e.to_string())?);
    }
    Ok(result)
}

fn db_rename_pinned(profile: &std::path::Path, path: String, name: String) -> Result<(), String> {
    rename_pinned(&open_db(&profile.join("rhfiles.db"))?, &path, &name)
}

fn rename_pinned(conn: &rusqlite::Connection, path: &str, name: &str) -> Result<(), String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 1024 || name.chars().any(char::is_control) {
        return Err("收藏名称不能为空、超过 1024 字或包含控制字符".into());
    }
    let changed = conn
        .execute(
            "UPDATE pinned SET name = ?1 WHERE path = ?2",
            rusqlite::params![name, path],
        )
        .map_err(|e| e.to_string())?;
    if changed != 1 {
        return Err("收藏已被移除，请刷新后重试".into());
    }
    Ok(())
}

fn db_save_network_favorite(
    profile: &std::path::Path,
    protocol: String,
    host: String,
    port: i32,
    path: String,
    username: String,
    display_name: String,
) -> Result<i64, String> {
    let conn = open_db(&profile.join("rhfiles.db"))?;
    conn.execute(
        "INSERT INTO network_favorites (protocol, host, port, path, username, display_name, last_used) VALUES (?1, ?2, ?3, ?4, ?5, ?6, datetime('now'))",
        rusqlite::params![protocol, host, port, path, username, display_name],
    ).map_err(|e| e.to_string())?;
    Ok(conn.last_insert_rowid())
}

fn db_load_network_favorites(profile: &std::path::Path) -> Result<Vec<NetworkFavorite>, String> {
    let conn = open_db(&profile.join("rhfiles.db"))?;
    let mut stmt = conn.prepare("SELECT id, protocol, host, port, path, username, display_name FROM network_favorites ORDER BY last_used DESC").map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok(NetworkFavorite {
                id: row.get(0)?,
                protocol: row.get(1)?,
                host: row.get(2)?,
                port: row.get(3)?,
                path: row.get(4)?,
                username: row.get(5)?,
                display_name: row.get(6)?,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut result = Vec::new();
    for row in rows {
        result.push(row.map_err(|e| e.to_string())?);
    }
    Ok(result)
}

fn db_delete_network_favorite(profile: &std::path::Path, id: i64) -> Result<(), String> {
    let conn = open_db(&profile.join("rhfiles.db"))?;
    conn.execute(
        "DELETE FROM network_favorites WHERE id = ?1",
        rusqlite::params![id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn db_add_recent(
    profile: &std::path::Path,
    path: String,
    name: String,
    is_dir: bool,
    ext: String,
) -> Result<(), String> {
    let conn = open_db(&profile.join("rhfiles.db"))?;
    let now = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO recent_items (path, name, is_dir, ext, access_count, last_accessed) VALUES (?1, ?2, ?3, ?4, 1, ?5)
         ON CONFLICT(path) DO UPDATE SET access_count = access_count + 1, last_accessed = ?5, name = ?2, is_dir = ?3, ext = ?4",
        rusqlite::params![path, name, is_dir as i32, ext, now],
    ).map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM recent_items WHERE path NOT IN (SELECT path FROM recent_items ORDER BY last_accessed DESC LIMIT 200)", []).map_err(|e| e.to_string())?;
    Ok(())
}

fn db_load_recent(
    profile: &std::path::Path,
    mode: String,
    limit: i32,
) -> Result<Vec<RecentItem>, String> {
    let conn = open_db(&profile.join("rhfiles.db"))?;
    let order = if mode == "frequent" {
        "access_count DESC, last_accessed DESC"
    } else {
        "last_accessed DESC"
    };
    let sql = format!(
        "SELECT path, name, is_dir, ext, access_count, last_accessed FROM recent_items ORDER BY {} LIMIT ?1",
        order
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(rusqlite::params![limit], |row| {
            Ok(RecentItem {
                path: row.get(0)?,
                name: row.get(1)?,
                is_dir: row.get::<_, i32>(2)? != 0,
                ext: row.get(3)?,
                access_count: row.get(4)?,
                last_accessed: row.get(5)?,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut result = Vec::new();
    for row in rows {
        result.push(row.map_err(|e| e.to_string())?);
    }
    Ok(result)
}

fn db_remove_recent(profile: &std::path::Path, path: String) -> Result<(), String> {
    let conn = open_db(&profile.join("rhfiles.db"))?;
    conn.execute(
        "DELETE FROM recent_items WHERE path = ?1",
        rusqlite::params![path],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn db_clear_recent(profile: &std::path::Path) -> Result<(), String> {
    let conn = open_db(&profile.join("rhfiles.db"))?;
    conn.execute("DELETE FROM recent_items", [])
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn db_export_all(profile: &std::path::Path) -> Result<HashMap<String, String>, String> {
    let conn = open_db(&profile.join("rhfiles.db"))?;
    let mut data = HashMap::new();
    let mut stmt = conn
        .prepare("SELECT path, tags FROM tags")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| e.to_string())?;
    let mut tags_map = HashMap::new();
    for row in rows {
        let (path, tags_json) = row.map_err(|e| e.to_string())?;
        let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
        tags_map.insert(path, tags);
    }
    data.insert(
        "db_tags".into(),
        serde_json::to_string(&tags_map).map_err(|e| e.to_string())?,
    );

    let mut stmt = conn
        .prepare("SELECT path, layout FROM folder_layouts")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| e.to_string())?;
    let mut layouts_map = HashMap::new();
    for row in rows {
        let (path, layout) = row.map_err(|e| e.to_string())?;
        layouts_map.insert(path, layout);
    }
    data.insert(
        "db_layouts".into(),
        serde_json::to_string(&layouts_map).map_err(|e| e.to_string())?,
    );

    let mut stmt = conn
        .prepare("SELECT path, name FROM pinned ORDER BY ord")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| e.to_string())?;
    let mut pinned_list = Vec::new();
    for row in rows {
        pinned_list.push(row.map_err(|e| e.to_string())?);
    }
    data.insert(
        "db_pinned".into(),
        serde_json::to_string(&pinned_list).map_err(|e| e.to_string())?,
    );

    let mut stmt = conn.prepare("SELECT id, protocol, host, port, path, username, display_name FROM network_favorites ORDER BY last_used DESC").map_err(|e| e.to_string())?;
    let net_rows = stmt
        .query_map([], |row| {
            Ok(NetworkFavorite {
                id: row.get(0)?,
                protocol: row.get(1)?,
                host: row.get(2)?,
                port: row.get(3)?,
                path: row.get(4)?,
                username: row.get(5)?,
                display_name: row.get(6)?,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut net_list = Vec::new();
    for row in net_rows {
        net_list.push(row.map_err(|e| e.to_string())?);
    }
    data.insert(
        "db_network_favorites".into(),
        serde_json::to_string(&net_list).map_err(|e| e.to_string())?,
    );

    Ok(data)
}

fn db_import_all(
    profile: &std::path::Path,
    tags_json: String,
    layouts_json: String,
    pinned_json: String,
    network_favorites_json: String,
) -> Result<(), String> {
    let conn = open_db(&profile.join("rhfiles.db"))?;

    if !tags_json.is_empty() {
        let tags_map: HashMap<String, Vec<String>> =
            serde_json::from_str(&tags_json).map_err(|e| e.to_string())?;
        for (path, tags) in &tags_map {
            let tj = serde_json::to_string(tags).map_err(|e| e.to_string())?;
            conn.execute(
                "INSERT OR REPLACE INTO tags (path, tags) VALUES (?1, ?2)",
                rusqlite::params![path, tj],
            )
            .map_err(|e| e.to_string())?;
        }
    }

    if !layouts_json.is_empty() {
        let layouts_map: HashMap<String, String> =
            serde_json::from_str(&layouts_json).map_err(|e| e.to_string())?;
        for (path, layout) in &layouts_map {
            conn.execute(
                "INSERT OR REPLACE INTO folder_layouts (path, layout) VALUES (?1, ?2)",
                rusqlite::params![path, layout],
            )
            .map_err(|e| e.to_string())?;
        }
    }

    if !pinned_json.is_empty() {
        let pinned_list: Vec<(String, String)> =
            serde_json::from_str(&pinned_json).map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM pinned", [])
            .map_err(|e| e.to_string())?;
        for (i, (path, name)) in pinned_list.iter().enumerate() {
            conn.execute(
                "INSERT INTO pinned (path, name, ord) VALUES (?1, ?2, ?3)",
                rusqlite::params![path, name, i],
            )
            .map_err(|e| e.to_string())?;
        }
    }

    if !network_favorites_json.is_empty() {
        let net_list: Vec<NetworkFavorite> =
            serde_json::from_str(&network_favorites_json).map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM network_favorites", [])
            .map_err(|e| e.to_string())?;
        for fav in &net_list {
            conn.execute(
                "INSERT INTO network_favorites (protocol, host, port, path, username, display_name, last_used) VALUES (?1, ?2, ?3, ?4, ?5, ?6, datetime('now'))",
                rusqlite::params![fav.protocol, fav.host, fav.port, fav.path, fav.username, fav.display_name],
            ).map_err(|e| e.to_string())?;
        }
    }

    Ok(())
}

fn db_clear_all(profile: &std::path::Path) -> Result<(), String> {
    let conn = open_db(&profile.join("rhfiles.db"))?;
    conn.execute("DELETE FROM tags", [])
        .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM folder_layouts", [])
        .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM folder_prefs", [])
        .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM pinned", [])
        .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM network_favorites", [])
        .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM recent_items", [])
        .map_err(|e| e.to_string())?;
    Ok(())
}

rhfiles_desktop_contract::provider!("desktop-preferences", |task, op, input| {
    let profile = task.path()?.ok_or("Missing profile")?;
    std::fs::create_dir_all(&profile).map_err(|e| e.to_string())?;
    match op {
        "db_save_tags" => {
            let (path, tags): (String, Vec<String>) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(db_save_tags(&profile, path, tags)?)).map_err(|e| e.to_string())
        }
        "db_load_tags" => {
            let (path,): (String,) = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(db_load_tags(&profile, path)?)).map_err(|e| e.to_string())
        }
        "db_load_all_tags" => {
            let (): () = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(db_load_all_tags(&profile)?)).map_err(|e| e.to_string())
        }
        "db_save_layout" => {
            let (path, layout): (String, String) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(db_save_layout(&profile, path, layout)?))
                .map_err(|e| e.to_string())
        }
        "db_load_layout" => {
            let (path,): (String,) = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(db_load_layout(&profile, path)?)).map_err(|e| e.to_string())
        }
        "db_save_pinned" => {
            let (paths,): (Vec<(String, String)>,) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(db_save_pinned(&profile, paths)?)).map_err(|e| e.to_string())
        }
        "db_load_pinned" => {
            let (): () = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(db_load_pinned(&profile)?)).map_err(|e| e.to_string())
        }
        "db_rename_pinned" => {
            let (path, name): (String, String) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(db_rename_pinned(&profile, path, name)?))
                .map_err(|e| e.to_string())
        }
        "db_save_network_favorite" => {
            let (protocol, host, port, path, username, display_name): (
                String,
                String,
                i32,
                String,
                String,
                String,
            ) = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(
                &(db_save_network_favorite(
                    &profile,
                    protocol,
                    host,
                    port,
                    path,
                    username,
                    display_name,
                )?),
            )
            .map_err(|e| e.to_string())
        }
        "db_load_network_favorites" => {
            let (): () = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(db_load_network_favorites(&profile)?)).map_err(|e| e.to_string())
        }
        "db_delete_network_favorite" => {
            let (id,): (i64,) = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(db_delete_network_favorite(&profile, id)?))
                .map_err(|e| e.to_string())
        }
        "db_add_recent" => {
            let (path, name, is_dir, ext): (String, String, bool, String) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(db_add_recent(&profile, path, name, is_dir, ext)?))
                .map_err(|e| e.to_string())
        }
        "db_load_recent" => {
            let (mode, limit): (String, i32) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(db_load_recent(&profile, mode, limit)?)).map_err(|e| e.to_string())
        }
        "db_remove_recent" => {
            let (path,): (String,) = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(db_remove_recent(&profile, path)?)).map_err(|e| e.to_string())
        }
        "db_clear_recent" => {
            let (): () = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(db_clear_recent(&profile)?)).map_err(|e| e.to_string())
        }
        "db_export_all" => {
            let (): () = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(db_export_all(&profile)?)).map_err(|e| e.to_string())
        }
        "db_import_all" => {
            let (tags_json, layouts_json, pinned_json, network_favorites_json): (
                String,
                String,
                String,
                String,
            ) = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(
                &(db_import_all(
                    &profile,
                    tags_json,
                    layouts_json,
                    pinned_json,
                    network_favorites_json,
                )?),
            )
            .map_err(|e| e.to_string())
        }
        "db_clear_all" => {
            let (): () = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(db_clear_all(&profile)?)).map_err(|e| e.to_string())
        }
        _ => Err(format!("Unsupported desktop-preferences operation: {op}")),
    }
});
