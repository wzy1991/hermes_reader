-- 005_notes.sql  读书笔记：高亮记录所在章节（导出笔记按章分组）；旧高亮为空串，导出时归入「未分章节」
ALTER TABLE highlights ADD COLUMN chapter TEXT NOT NULL DEFAULT '';
