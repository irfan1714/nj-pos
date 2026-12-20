use serde::Serialize;
use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::Manager;

const SQLITE_MAGIC: &[u8; 16] = b"SQLite format 3\0";

#[derive(Serialize)]
struct BackupEntry {
    id: String,
    name: String,
    created_at: String,
    size: u64,
    kind: String,
    path: String,
}

fn backup_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("Gagal menentukan folder config: {e}"))?;
    let dir = base.join("backups");
    fs::create_dir_all(&dir).map_err(|e| format!("Gagal membuat folder backup: {e}"))?;
    Ok(dir)
}

fn sanitize_name(name: &str) -> Result<&str, String> {
    if name.is_empty()
        || name.contains('/')
        || name.contains('\\')
        || name.contains("..")
    {
        return Err("Nama file backup tidak valid".into());
    }
    Ok(name)
}

fn parse_created_from_name(name: &str) -> Option<String> {
    // Format: backup-manual-YYYY-MM-DD-HH-MM-SS.db atau backup-auto-...
    let stem = name.strip_suffix(".db")?;
    let rest = stem
        .strip_prefix("backup-manual-")
        .or_else(|| stem.strip_prefix("backup-auto-"))?;
    let parts: Vec<&str> = rest.split('-').collect();
    if parts.len() >= 6 {
        return Some(format!(
            "{}-{}-{} {}:{}:{}",
            parts[0], parts[1], parts[2], parts[3], parts[4], parts[5]
        ));
    }
    None
}

#[tauri::command]
fn ensure_backup_dir(app: tauri::AppHandle) -> Result<String, String> {
    let dir = backup_dir(&app)?;
    Ok(dir.to_string_lossy().into_owned())
}

#[tauri::command]
fn list_backup_files(app: tauri::AppHandle) -> Result<Vec<BackupEntry>, String> {
    let dir = backup_dir(&app)?;
    let mut entries = Vec::new();
    let rd = fs::read_dir(&dir).map_err(|e| format!("Gagal membaca folder backup: {e}"))?;
    for item in rd.flatten() {
        let path = item.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()).map(str::to_string) else {
            continue;
        };
        if !name.ends_with(".db") || name.starts_with('.') {
            continue;
        }
        let meta = match item.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        let kind = if name.starts_with("backup-auto-") {
            "auto"
        } else {
            "manual"
        };
        let created_at = parse_created_from_name(&name).unwrap_or_else(|| {
            let secs = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            format!("{secs}")
        });
        entries.push(BackupEntry {
            id: name.clone(),
            name,
            created_at,
            size: meta.len(),
            kind: kind.to_string(),
            path: path.to_string_lossy().into_owned(),
        });
    }
    entries.sort_by(|a, b| b.created_at.cmp(&a.created_at).then(b.name.cmp(&a.name)));
    Ok(entries)
}

#[tauri::command]
fn read_backup_file(app: tauri::AppHandle, name: String) -> Result<Vec<u8>, String> {
    let safe = sanitize_name(&name)?;
    let path = backup_dir(&app)?.join(safe);
    fs::read(&path).map_err(|e| format!("Gagal membaca file backup: {e}"))
}

#[tauri::command]
fn read_and_remove_backup_file(app: tauri::AppHandle, name: String) -> Result<Vec<u8>, String> {
    let safe = sanitize_name(&name)?;
    let path = backup_dir(&app)?.join(safe);
    let data = fs::read(&path).map_err(|e| format!("Gagal membaca ekspor database: {e}"))?;
    let _ = fs::remove_file(&path);
    Ok(data)
}

#[tauri::command]
fn delete_backup_file(app: tauri::AppHandle, name: String) -> Result<(), String> {
    let safe = sanitize_name(&name)?;
    let path = backup_dir(&app)?.join(safe);
    if path.exists() {
        fs::remove_file(&path).map_err(|e| format!("Gagal menghapus backup: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
fn restore_db_bytes(app: tauri::AppHandle, bytes: Vec<u8>) -> Result<(), String> {
    if bytes.len() < 100 || &bytes[..16] != SQLITE_MAGIC {
        return Err("File bukan database SQLite yang valid".into());
    }
    let config_dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("Gagal menentukan folder config: {e}"))?;
    let db_path = config_dir.join("noval-pos.db");

    // Simpan cadangan pengaman sebelum ditimpa.
    if db_path.exists() {
        let dir = backup_dir(&app)?;
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let safety = dir.join(format!("backup-manual-pre-restore-{ts}.db"));
        let _ = fs::copy(&db_path, safety);
    }

    let tmp_path = config_dir.join("noval-pos.db.restore-tmp");
    fs::write(&tmp_path, &bytes).map_err(|e| format!("Gagal menulis file pemulihan: {e}"))?;

    // Hapus file sampingan WAL/SHM lama agar SQLite membaca file yang baru dipulihkan dengan bersih.
    let _ = fs::remove_file(config_dir.join("noval-pos.db-wal"));
    let _ = fs::remove_file(config_dir.join("noval-pos.db-shm"));

    fs::rename(&tmp_path, &db_path).map_err(|e| {
        let _ = fs::remove_file(&tmp_path);
        format!("Gagal mengganti file database: {e}")
    })?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Skema database dibuat & dimigrasi dari sisi aplikasi (src/db/migrations.ts),
    // jadi plugin SQL cukup dipasang tanpa migrasi Rust.
    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_sql::Builder::default().build())
        .plugin(tauri_plugin_process::init());

    #[cfg(desktop)]
    {
        builder = builder
            .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
                // Jika kasir klik shortcut 2x, fokuskan jendela yang sudah terbuka alih-alih membuka 2 aplikasi.
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.unminimize();
                    let _ = win.show();
                    let _ = win.set_focus();
                }
            }))
            .plugin(tauri_plugin_updater::Builder::new().build());
    }

    builder
        .invoke_handler(tauri::generate_handler![
            ensure_backup_dir,
            list_backup_files,
            read_backup_file,
            read_and_remove_backup_file,
            delete_backup_file,
            restore_db_bytes,
        ])
        .run(tauri::generate_context!())
        .expect("gagal menjalankan aplikasi");
}
