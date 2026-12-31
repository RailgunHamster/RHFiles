pub fn open_db(db_path: &std::path::Path) -> Result<rusqlite::Connection, String> {
    let conn = rusqlite::Connection::open(db_path).map_err(|e| e.to_string())?;
    let ver: u32 = conn
        .pragma_query_value(None, "user_version", |r| r.get(0))
        .unwrap_or(0);
    if ver < 3 {
        let migrations = match ver {
            0 => {
                "CREATE TABLE IF NOT EXISTS tags (path TEXT PRIMARY KEY, tags TEXT);
                  CREATE TABLE IF NOT EXISTS folder_layouts (path TEXT PRIMARY KEY, layout TEXT);
                  CREATE TABLE IF NOT EXISTS folder_prefs (path TEXT PRIMARY KEY, prefs TEXT);
                  CREATE TABLE IF NOT EXISTS pinned (path TEXT PRIMARY KEY, name TEXT, ord INTEGER);
                  CREATE TABLE IF NOT EXISTS window_states (
                      window_id TEXT PRIMARY KEY,
                      state_json TEXT,
                      pos_x INTEGER,
                      pos_y INTEGER,
                      width INTEGER,
                      height INTEGER,
                      maximized INTEGER DEFAULT 0,
                      sort_order INTEGER DEFAULT 0
                  );"
            }
            1 => "",
            2 => "",
            _ => "",
        };
        if !migrations.is_empty() {
            conn.execute_batch(migrations).map_err(|e| e.to_string())?;
        }
        if ver < 2 {
            conn.execute_batch(
                "CREATE TABLE IF NOT EXISTS network_favorites (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    protocol TEXT NOT NULL,
                    host TEXT NOT NULL,
                    port INTEGER DEFAULT 0,
                    path TEXT DEFAULT '/',
                    username TEXT DEFAULT '',
                    password TEXT DEFAULT '',
                    display_name TEXT DEFAULT '',
                    last_used TEXT DEFAULT ''
                );",
            )
            .map_err(|e| e.to_string())?;
        }
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS recent_items (
                path TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                is_dir INTEGER DEFAULT 0,
                ext TEXT DEFAULT '',
                access_count INTEGER DEFAULT 1,
                last_accessed TEXT NOT NULL
            );
            PRAGMA user_version = 3;",
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(conn)
}
