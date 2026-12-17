-- 006_source_format.sql
-- MOBI / AZW3 导入时转换为 EPUB 存储，format 保持 'epub'（阅读、高亮、AI 索引都走 EPUB 引擎）。
-- 原始格式记在 source_format 里，仅用于书架展示与筛选。
-- 不在这里修改 format 的 CHECK 约束：SQLite 不支持原地改约束，重建 books 表会在外键开启时级联删除高亮与笔记。
ALTER TABLE books ADD COLUMN source_format TEXT;
