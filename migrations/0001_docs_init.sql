-- CyberSMA Docs Shared D1 initial migration (prefix: docs_)
-- Strictly follows CyberSMA Shared D1 Standard (cybersma-saas-shared).

CREATE TABLE IF NOT EXISTS docs_workspace_settings (
  workspace_id TEXT PRIMARY KEY,
  workspace_slug TEXT NOT NULL DEFAULT '',
  lifecycle_status TEXT NOT NULL DEFAULT 'active',
  site_title TEXT NOT NULL DEFAULT 'IT Knowledge Base',
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS docs_idx_ws_slug
  ON docs_workspace_settings (workspace_slug);

CREATE TABLE IF NOT EXISTS docs_users (
  workspace_id TEXT NOT NULL,
  id TEXT NOT NULL,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  workspace_role TEXT NOT NULL DEFAULT 'viewer',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, email)
);

CREATE INDEX IF NOT EXISTS docs_idx_users_ws
  ON docs_users (workspace_id, email);

CREATE TABLE IF NOT EXISTS docs_folders (
  workspace_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  parent_id TEXT,
  visibility TEXT NOT NULL DEFAULT 'internal' CHECK (visibility IN ('public', 'internal')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, slug)
);

CREATE INDEX IF NOT EXISTS docs_idx_folders_ws
  ON docs_folders (workspace_id, sort_order ASC, name ASC);

CREATE TABLE IF NOT EXISTS docs_pages (
  workspace_id TEXT NOT NULL,
  id TEXT NOT NULL,
  folder_id TEXT,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  content_md TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'internal' CHECK (visibility IN ('public', 'internal')),
  tags_json TEXT NOT NULL DEFAULT '[]',
  asset_refs_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('published', 'draft')),
  version INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, slug)
);

CREATE INDEX IF NOT EXISTS docs_idx_pages_ws_vis
  ON docs_pages (workspace_id, visibility, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS docs_idx_pages_ws_folder
  ON docs_pages (workspace_id, folder_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS docs_page_revisions (
  workspace_id TEXT NOT NULL,
  id TEXT NOT NULL,
  page_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  title TEXT NOT NULL,
  content_md TEXT NOT NULL,
  edited_by TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, id)
);

CREATE INDEX IF NOT EXISTS docs_idx_revs_ws_page
  ON docs_page_revisions (workspace_id, page_id, version DESC);
