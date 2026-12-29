import { sha256Hex } from './crypto.js';

export const PRODUCT_PREFIX = 'docs';
export const MAX_D1_SNAPSHOT_BYTES = Math.floor(1.5 * 1024 * 1024);

export const PRODUCT_TABLES = [
  'docs_workspace_settings',
  'docs_users',
  'docs_folders',
  'docs_pages',
  'docs_page_revisions',
  'docs_files',
];

export const DESTROY_ONLY_TABLES = [
  'docs_otp_codes',
];

function assertWorkspaceId(workspaceId) {
  const value = String(workspaceId || '').trim();
  if (!value || value.toLowerCase() === 'legacy') {
    throw Object.assign(new Error('workspaceId không hợp lệ cho CyberSMA Docs.'), { status: 400 });
  }
  return value;
}

export async function getWorkspaceLifecycle(db, workspaceId) {
  const ws = assertWorkspaceId(workspaceId);
  const row = await db.prepare(
    'SELECT lifecycle_status FROM docs_workspace_settings WHERE workspace_id = ? LIMIT 1',
  ).bind(ws).first();
  return row?.lifecycle_status || 'active';
}

export async function setWorkspaceLifecycle(db, workspaceId, action, workspaceSlug = '', nowSec = Math.floor(Date.now() / 1000)) {
  const ws = assertWorkspaceId(workspaceId);
  const target = action === 'pause' ? 'paused' : action === 'stop' ? 'stopped' : 'active';
  const cleanSlug = String(workspaceSlug || '').trim().toLowerCase();
  await db.prepare(`INSERT INTO docs_workspace_settings (workspace_id, workspace_slug, lifecycle_status, site_title, updated_at)
    VALUES (?, ?, ?, 'IT Knowledge Base', ?)
    ON CONFLICT(workspace_id) DO UPDATE SET
      lifecycle_status = excluded.lifecycle_status,
      workspace_slug = CASE WHEN excluded.workspace_slug != '' THEN excluded.workspace_slug ELSE docs_workspace_settings.workspace_slug END,
      updated_at = excluded.updated_at`)
    .bind(ws, cleanSlug, target, nowSec)
    .run();
  return { ok: true, status: 'ok', product: 'docs', workspaceId: ws, lifecycleStatus: target };
}

export async function exportWorkspaceSnapshot(db, workspaceId) {
  const ws = assertWorkspaceId(workspaceId);
  const results = await db.batch(PRODUCT_TABLES.map(table =>
    db.prepare(`SELECT * FROM ${table} WHERE workspace_id = ?`).bind(ws),
  ));
  const tables = {};
  const counts = {};
  let totalRows = 0;

  PRODUCT_TABLES.forEach((table, idx) => {
    const rows = Array.isArray(results[idx]?.results) ? results[idx].results : [];
    tables[table] = rows;
    counts[table] = rows.length;
    totalRows += rows.length;
  });

  const snapshot = {
    format: 'cybersma-docs-workspace-backup',
    version: 1,
    prefix: PRODUCT_PREFIX,
    workspaceId: ws,
    tables,
  };
  const serialized = JSON.stringify(snapshot);
  const sizeBytes = new TextEncoder().encode(serialized).byteLength;
  if (sizeBytes > MAX_D1_SNAPSHOT_BYTES) {
    throw Object.assign(
      new Error('Bản sao lưu Docs vượt quá giới hạn 1.5 MB của D1.'),
      { status: 413 },
    );
  }

  return {
    ok: true,
    status: 'ok',
    hasData: totalRows > 0,
    totalRows,
    sizeBytes,
    checksum: await sha256Hex(serialized),
    counts,
    snapshot,
  };
}

export async function destroyWorkspaceData(db, workspaceId, r2Bucket = null) {
  const ws = assertWorkspaceId(workspaceId);
  let deletedFiles = 0;
  if (r2Bucket) {
    try {
      const filesRes = await db.prepare('SELECT r2_key FROM docs_files WHERE workspace_id = ?').bind(ws).all();
      const keys = (filesRes?.results || []).map(row => row.r2_key).filter(Boolean);
      const chunkSize = 500;
      for (let i = 0; i < keys.length; i += chunkSize) {
        const chunk = keys.slice(i, i + chunkSize);
        if (!chunk.length) continue;
        await r2Bucket.delete(chunk);
        deletedFiles += chunk.length;
      }
    } catch {
      // Best-effort R2 cleanup; proceed with D1 deletion.
    }
  }
  const tablesToWipe = [...DESTROY_ONLY_TABLES, ...[...PRODUCT_TABLES].reverse()];
  const results = await db.batch(tablesToWipe.map(table =>
    db.prepare(`DELETE FROM ${table} WHERE workspace_id = ?`).bind(ws),
  ));
  const deletedRows = results.reduce((sum, res) => sum + Number(res?.meta?.changes || 0), 0);
  return { ok: true, status: 'ok', deleted: true, deletedRows, deletedFiles };
}

export async function restoreWorkspaceSnapshot(db, workspaceId, snapshot) {
  const ws = assertWorkspaceId(workspaceId);
  if (!snapshot || typeof snapshot !== 'object' || snapshot.prefix !== PRODUCT_PREFIX) {
    throw Object.assign(new Error('Snapshot không đúng định dạng Docs.'), { status: 400 });
  }
  const statements = [...PRODUCT_TABLES].reverse().map(table =>
    db.prepare(`DELETE FROM ${table} WHERE workspace_id = ?`).bind(ws),
  );
  const restoredCounts = {};
  for (const table of PRODUCT_TABLES) {
    const rows = Array.isArray(snapshot.tables?.[table]) ? snapshot.tables[table] : [];
    restoredCounts[table] = rows.length;
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const normalized = { ...row, workspace_id: ws };
      const cols = Object.keys(normalized);
      const placeholders = cols.map(() => '?').join(', ');
      statements.push(
        db.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${placeholders})`)
          .bind(...cols.map(col => normalized[col])),
      );
    }
  }
  await db.batch(statements);
  return { ok: true, status: 'ok', restored: true, restoredCounts };
}
