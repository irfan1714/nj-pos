#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Skema database dibuat & dimigrasi dari sisi aplikasi (src/db/migrations.ts),
    // jadi plugin SQL cukup dipasang tanpa migrasi Rust.
    tauri::Builder::default()
        .plugin(tauri_plugin_sql::Builder::default().build())
        .run(tauri::generate_context!())
        .expect("gagal menjalankan aplikasi");
}
