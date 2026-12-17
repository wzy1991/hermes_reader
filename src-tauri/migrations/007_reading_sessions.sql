-- 007_reading_sessions.sql
-- 记录用户每次阅读的时长、起止时间与目标完成情况
CREATE TABLE IF NOT EXISTS reading_sessions (
  id             TEXT PRIMARY KEY,              -- UUID
  book_id        TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  start_time     INTEGER NOT NULL,              -- 开始时间（Unix 毫秒戳）
  end_time       INTEGER NOT NULL,              -- 结束时间（Unix 毫秒戳）
  duration_ms    INTEGER NOT NULL DEFAULT 0,    -- 有效阅读毫秒数
  target_ms      INTEGER,                       -- 设定的阅读目标毫秒数，可空（未设定）
  completed      INTEGER NOT NULL DEFAULT 0,    -- 0 未达成/未设目标，1 已达成目标
  note           TEXT                           -- 备注说明（可空）
);
CREATE INDEX IF NOT EXISTS idx_reading_sessions_book ON reading_sessions(book_id);
CREATE INDEX IF NOT EXISTS idx_reading_sessions_start ON reading_sessions(start_time);
