-- 模块5：隐私模式 + 跨书概念关联（全量重建）
ALTER TABLE books ADD COLUMN privacy INTEGER NOT NULL DEFAULT 0; -- 1 = 本书不发起任何云端调用

-- 隐私段落：这些文字不会进入任何云端请求（索引/图谱/摘要/问答/选区）
CREATE TABLE IF NOT EXISTS private_passages (
  id         TEXT PRIMARY KEY,
  book_id    TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  text       TEXT NOT NULL,
  target     TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_private_passages_book ON private_passages(book_id);

-- 概念向量缓存（名称 + 释义 → embedding），换模型或文本变化时重算
CREATE TABLE IF NOT EXISTS concept_vectors (
  node_id    TEXT PRIMARY KEY,
  book_id    TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  model      TEXT NOT NULL,
  text       TEXT NOT NULL,
  vec        TEXT NOT NULL
);

-- 跨书对齐结果：a/b 是不同书中指称相同或相近的概念
CREATE TABLE IF NOT EXISTS cross_links (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  a_node     TEXT NOT NULL,
  a_book     TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  b_node     TEXT NOT NULL,
  b_book     TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  score      REAL NOT NULL,
  method     TEXT NOT NULL CHECK (method IN ('name','embedding'))
);
CREATE INDEX IF NOT EXISTS idx_cross_a ON cross_links(a_book);
CREATE INDEX IF NOT EXISTS idx_cross_b ON cross_links(b_book);
