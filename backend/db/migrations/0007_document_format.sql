-- 文章正文支持 Typst。
--
-- format 记这篇的正文是什么格式（markdown | typst）；
-- body_typst 存 Typst 源码，body 里的 markdown 原文留着 —— 换格式不丢稿。
ALTER TABLE documents ADD COLUMN format TEXT NOT NULL DEFAULT 'markdown';
ALTER TABLE documents ADD COLUMN body_typst TEXT;
