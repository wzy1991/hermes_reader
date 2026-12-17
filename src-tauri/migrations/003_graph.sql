-- 模块4：单书概念图谱。每本书全量重建（manual=1 的手动节点在重建时保留）。
CREATE TABLE IF NOT EXISTS graph_nodes (
  id         TEXT PRIMARY KEY,           -- `${book_id}:${规范化名称}`
  book_id    TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  type       TEXT NOT NULL CHECK (type IN ('concept','person','claim','quote')),
  aliases    TEXT NOT NULL DEFAULT '[]', -- JSON 数组
  summary    TEXT NOT NULL DEFAULT '',
  topic      TEXT NOT NULL DEFAULT '',
  weight     REAL NOT NULL DEFAULT 1,
  manual     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_graph_nodes_book ON graph_nodes(book_id);

CREATE TABLE IF NOT EXISTS graph_edges (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id    TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  source     TEXT NOT NULL,
  target     TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('cooccur','cause','oppose','cite')),
  weight     REAL NOT NULL DEFAULT 1,
  evidence   TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_graph_edges_book ON graph_edges(book_id);

-- 节点在原文中的出现位置（target 为 CFI 范围或 flow:a-b）
CREATE TABLE IF NOT EXISTS graph_mentions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id    TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  node_id    TEXT NOT NULL,
  chapter    TEXT NOT NULL,
  target     TEXT NOT NULL,
  snippet    TEXT NOT NULL,
  manual     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_graph_mentions_node ON graph_mentions(node_id);

CREATE TABLE IF NOT EXISTS graph_meta (
  book_id    TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  built_at   INTEGER NOT NULL,
  provider   TEXT NOT NULL,
  node_count INTEGER NOT NULL,
  edge_count INTEGER NOT NULL
);
