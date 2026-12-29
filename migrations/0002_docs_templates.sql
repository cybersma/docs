-- CyberSMA Docs Shared D1 migration: internal forms & template files (prefix: docs_)
-- Strictly follows CyberSMA Shared D1 Standard (cybersma-saas-shared).

CREATE TABLE IF NOT EXISTS docs_files (
  workspace_id TEXT NOT NULL,
  id TEXT NOT NULL,
  folder_id TEXT,
  page_id TEXT,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'form',
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  size_bytes INTEGER NOT NULL DEFAULT 0,
  r2_key TEXT NOT NULL,
  sha256 TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  version INTEGER NOT NULL DEFAULT 1,
  download_count INTEGER NOT NULL DEFAULT 0,
  uploaded_by TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, id)
);

CREATE INDEX IF NOT EXISTS docs_idx_files_ws_updated
  ON docs_files (workspace_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS docs_idx_files_ws_page
  ON docs_files (workspace_id, page_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS docs_idx_files_ws_folder
  ON docs_files (workspace_id, folder_id, updated_at DESC);
