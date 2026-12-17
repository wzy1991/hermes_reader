-- 001_init.sql
-- 书库核心表。Tauri 端由 tauri-plugin-sql 执行迁移；浏览器预览端由 src/db/driver.ts 执行同一份文件。
-- 所有时间戳均为毫秒级 Unix 时间（INTEGER）。

CREATE TABLE IF NOT EXISTS books (
  id                TEXT PRIMARY KEY,          -- UUID
  title             TEXT NOT NULL,
  author            TEXT NOT NULL DEFAULT '',
  cover_path        TEXT,                      -- 封面在文件存储中的路径/键，可空
  format            TEXT NOT NULL CHECK (format IN ('epub','pdf','txt')),
  file_path         TEXT NOT NULL,             -- 书籍文件在文件存储中的路径/键
  file_hash         TEXT NOT NULL UNIQUE,      -- SHA-256，用于去重（同一本书拖两次不重复入库）
  file_size         INTEGER NOT NULL DEFAULT 0,
  added_at          INTEGER NOT NULL,
  last_read_at      INTEGER,                   -- 用于"最近阅读"排序
  last_read_cfi     TEXT,                      -- EPUB: CFI；TXT: "txt:<字符偏移>"；PDF: "pdf:<页>:<比例>"
  progress          REAL NOT NULL DEFAULT 0,   -- 0..1，仅用于展示
  layout_prefs_json TEXT                       -- 每本书独立排版设置（见 src/reader/layoutPrefs.ts）
);

CREATE TABLE IF NOT EXISTS highlights (
  id         TEXT PRIMARY KEY,
  book_id    TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  cfi        TEXT NOT NULL,
  text       TEXT NOT NULL,
  color      TEXT NOT NULL DEFAULT 'yellow',
  note       TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_highlights_book ON highlights(book_id);

CREATE TABLE IF NOT EXISTS notes (
  id         TEXT PRIMARY KEY,
  book_id    TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  content_md TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notes_book ON notes(book_id);

CREATE TABLE IF NOT EXISTS bookmarks (
  id         TEXT PRIMARY KEY,
  book_id    TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  cfi        TEXT NOT NULL,
  label      TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bookmarks_book ON bookmarks(book_id);

-- 目录缓存（按需写入，模块2使用）
CREATE TABLE IF NOT EXISTS toc (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  idx     INTEGER NOT NULL,
  label   TEXT NOT NULL,
  href    TEXT NOT NULL,
  depth   INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_toc_book ON toc(book_id);
