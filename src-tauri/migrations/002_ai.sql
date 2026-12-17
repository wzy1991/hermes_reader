-- 002_ai.sql  模块3：设置、AI 结果缓存、RAG 向量库

-- 通用键值设置（AI 供应商配置等，JSON 文本）
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- AI 结果缓存（章节要点卡等），key 由调用方拼装
CREATE TABLE IF NOT EXISTS ai_cache (
  key        TEXT PRIMARY KEY,
  book_id    TEXT REFERENCES books(id) ON DELETE CASCADE,
  value      TEXT NOT NULL,
  provider   TEXT NOT NULL,     -- 生成它的供应商/模型，界面展示用
  created_at INTEGER NOT NULL
);

-- RAG 分块 + 向量。向量以 base64(Float32Array) 存储，检索时在内存中做余弦相似度
-- （单本书通常 < 5000 块，暴力检索 < 10ms，无需 ANN 索引）
CREATE TABLE IF NOT EXISTS rag_chunks (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id   TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  idx       INTEGER NOT NULL,
  chapter   TEXT NOT NULL,
  target    TEXT NOT NULL,      -- 跳转目标：EPUB CFI / flow:<a>-<b>
  text      TEXT NOT NULL,
  embedding TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rag_book ON rag_chunks(book_id);

-- 每本书的索引元信息；embed_model 变化后需重建
CREATE TABLE IF NOT EXISTS rag_index (
  book_id     TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  embed_model TEXT NOT NULL,
  dim         INTEGER NOT NULL,
  chunk_count INTEGER NOT NULL,
  built_at    INTEGER NOT NULL
);
