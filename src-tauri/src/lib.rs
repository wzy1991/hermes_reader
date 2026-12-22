//! 应用入口：注册 SQLite 与文件系统插件，并声明数据库迁移。
//!
//! 迁移 SQL 与前端浏览器预览共用同一份文件（migrations/*.sql），保证两端表结构一致。

mod drive_login;
mod updates;

use tauri_plugin_sql::{Migration, MigrationKind};

/// 数据库连接串；文件位于 %APPDATA%/com.zhiyue.reader/zhiyue.db
pub const DB_URL: &str = "sqlite:zhiyue.db";

/// 按版本号顺序返回全部迁移。新增表/字段时追加新的 Migration，不要修改已发布的版本。
pub fn migrations() -> Vec<Migration> {
    vec![Migration {
        version: 1,
        description: "init_library",
        sql: include_str!("../migrations/001_init.sql"),
        kind: MigrationKind::Up,
    }, Migration {
        version: 2,
        description: "ai_settings_cache_rag",
        sql: include_str!("../migrations/002_ai.sql"),
        kind: MigrationKind::Up,
    }, Migration {
        version: 3,
        description: "graph",
        sql: include_str!("../migrations/003_graph.sql"),
        kind: MigrationKind::Up,
    }, Migration {
        version: 4,
        description: "cross_privacy",
        sql: include_str!("../migrations/004_cross_privacy.sql"),
        kind: MigrationKind::Up,
    }, Migration {
        version: 5,
        description: "notes",
        sql: include_str!("../migrations/005_notes.sql"),
        kind: MigrationKind::Up,
    }, Migration {
        version: 6,
        description: "source_format",
        sql: include_str!("../migrations/006_source_format.sql"),
        kind: MigrationKind::Up,
    }, Migration {
        version: 7,
        description: "reading_sessions",
        sql: include_str!("../migrations/007_reading_sessions.sql"),
        kind: MigrationKind::Up,
    }]
}

use sha2::{Digest, Sha384};
use sqlx::{sqlite::SqliteConnectOptions, Connection, SqliteConnection};
use std::path::Path;
use tauri::Manager;

// Older releases embedded the working copy verbatim, so a single database
// can contain both LF and CRLF checksums. Keep SQLx's strict verification:
// only provide the alternate text when its complete digest matches.
async fn migrations_for_database(path: &Path) -> Result<Vec<Migration>, sqlx::Error> {
    let mut list = migrations();
    if !path.try_exists()? {
        return Ok(list);
    }
    let options = SqliteConnectOptions::new().filename(path).read_only(true);
    let mut db = SqliteConnection::connect_with(&options).await?;
    let has_history: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='_sqlx_migrations')",
    ).fetch_one(&mut db).await?;
    if has_history {
        let history: Vec<(i64, Vec<u8>)> =
            sqlx::query_as("SELECT version, checksum FROM _sqlx_migrations WHERE success = 1")
                .fetch_all(&mut db).await?;
        for (version, checksum) in history {
            if let Some(m) = list.iter_mut().find(|m| m.version == version && m.version <= 7) {
                let crlf = m.sql.replace("\n", "\r\n");
                if Sha384::digest(crlf.as_bytes())[..] == checksum[..] {
                    // The plugin requires static SQL. This runs once per process.
                    m.sql = Box::leak(crlf.into_boxed_str());
                }
            }
        }
    }
    db.close().await?;
    Ok(list)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(drive_login::PendingLogin::default())
        .invoke_handler(tauri::generate_handler![
            updates::open_release_page,
            drive_login::drive_configured,
            drive_login::login_to_drive,
            drive_login::cancel_drive_login,
            drive_login::forget_drive_login,
        ])
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .setup(|app| {
            let path = app.path().app_config_dir()?.join("zhiyue.db");
            let list = tauri::async_runtime::block_on(migrations_for_database(&path))?;
            app.handle().plugin(tauri_plugin_sql::Builder::default()
                .add_migrations(DB_URL, list)
                .build())?;
            Ok(())
        })
        .plugin(tauri_plugin_fs::init())
        // AI 请求走 Rust 端 HTTP，绕开 WebView 的 CORS 限制
        .plugin(tauri_plugin_http::init())
        .run(tauri::generate_context!())
        .expect("启动 Tauri 应用失败");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn migrator(list: Vec<Migration>) -> sqlx::migrate::Migrator {
        let migrations = list.into_iter().map(|m| sqlx::migrate::Migration::new(
            m.version, m.description.into(), m.kind.into(), m.sql.into(), false,
        )).collect::<Vec<_>>();
        sqlx::migrate::Migrator { migrations: migrations.into(), ..sqlx::migrate::Migrator::DEFAULT }
    }

    #[test]
    fn mixed_line_endings_upgrade_and_reject_unknown_checksums() {
        tauri::async_runtime::block_on(async {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("test.db");
            let options = SqliteConnectOptions::new().filename(&path).create_if_missing(true);
            let mut db = SqliteConnection::connect_with(&options).await.unwrap();
            let mut old = migrations();
            old.truncate(6);
            old[5].sql = Box::leak(old[5].sql.replace('\n', "\r\n").into_boxed_str());
            migrator(old).run(&mut db).await.unwrap();
            for _ in 0..2 {
                let compatible = migrations_for_database(&path).await.unwrap();
                migrator(compatible).run(&mut db).await.unwrap();
            }
            sqlx::query("UPDATE _sqlx_migrations SET checksum = X'00' WHERE version = 1")
                .execute(&mut db).await.unwrap();
            let compatible = migrations_for_database(&path).await.unwrap();
            assert!(matches!(migrator(compatible).run(&mut db).await,
                Err(sqlx::migrate::MigrateError::VersionMismatch(1))));
            db.close().await.unwrap();
        });
    }

    #[test]
    fn migrations_are_ordered_and_non_empty() {
        let m = migrations();
        assert!(!m.is_empty());
        for (i, mig) in m.iter().enumerate() {
            assert_eq!(mig.version as usize, i + 1, "迁移版本号必须连续递增");
            // 结构迁移建表（CREATE TABLE），字段迁移只加列（ALTER TABLE）
            assert!(mig.sql.contains("CREATE TABLE") || mig.sql.contains("ALTER TABLE"));
        }
    }
}
