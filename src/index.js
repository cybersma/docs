import {
  canEditDocs,
  createSsoSessionResponse,
  extractTenantDocsSlug,
  getSession,
  isPortalServiceAuthorized,
  publicAuthMe,
  requestOrigin,
  upsertSsoUser,
  verifyPlatformSsoToken,
} from './auth.js';
import { clearSessionCookie, slugify } from './crypto.js';
import {
  clearEmployeeSessionResponse,
  getEmployeeSession,
  isPlatformMailConfigured,
  publicEmployeeProfile,
  requestEmployeeOtp,
  verifyEmployeeOtp,
} from './employee-auth.js';
import { handleDemoRequest, isDemoDocsRequest } from './demo.js';
import {
  destroyWorkspaceData,
  exportWorkspaceSnapshot,
  getWorkspaceLifecycle,
  restoreWorkspaceSnapshot,
  setWorkspaceLifecycle,
} from './lifecycle.js';
import { sharedDocsUsage } from './usage.js';

const APP_VERSION = '0.2.0';
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_WORKSPACE_FILES = 100;
const MAX_WORKSPACE_STORAGE_BYTES = 100 * 1024 * 1024;
const ALLOWED_FILE_EXTENSIONS = new Set([
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
  '.odt', '.ods', '.csv', '.txt', '.md', '.rtf', '.zip',
  '.json', '.yaml', '.yml', '.xml',
  '.png', '.jpg', '.jpeg', '.webp', '.svg',
  '.sh', '.ps1', '.bat', '.conf', '.ini',
]);
const ALLOWED_FILE_CATEGORIES = new Set(['form', 'template', 'policy', 'script', 'other']);

function json(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...extraHeaders,
    },
  });
}

function healthResponse() {
  return json({
    status: 'ok',
    product: 'docs',
    version: APP_VERSION,
    contractVersion: '1',
    deploymentStatus: 'active',
    db: 'cybersma-saas-shared',
    prefix: 'docs',
    timestamp: new Date().toISOString(),
  });
}

async function readJson(request) {
  try {
    const data = await request.json();
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

function parseJsonArray(raw) {
  try {
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed.map(x => String(x).trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function sanitizeFileName(raw) {
  const base = String(raw || '').split(/[/\\]/).pop() || '';
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f"<>:|?*]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
  return cleaned || 'file';
}

function asciiFallbackFileName(name) {
  const fallback = String(name || 'file')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7e]+/g, '_')
    .replace(/["\\\r\n;]+/g, '_')
    .trim();
  return fallback || 'file';
}

function getFileExtension(fileName) {
  const idx = String(fileName || '').lastIndexOf('.');
  if (idx <= 0) return '';
  return String(fileName).slice(idx).toLowerCase();
}

function normalizeFileCategory(raw) {
  const cat = String(raw || '').trim().toLowerCase();
  return ALLOWED_FILE_CATEGORIES.has(cat) ? cat : 'form';
}

function buildR2Key(workspaceId, fileId, version, safeFileName) {
  const keySafeName = sanitizeFileName(safeFileName).replace(/\s+/g, '-');
  return `docs/${workspaceId}/${fileId}/v${version}-${keySafeName}`;
}

async function sha256HexBytes(buffer) {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

function parseTagsInput(raw) {
  if (Array.isArray(raw)) {
    return raw.map(t => String(t).trim()).filter(Boolean).slice(0, 12);
  }
  const str = String(raw || '').trim();
  if (!str) return [];
  if (str.startsWith('[')) return parseJsonArray(str).slice(0, 12);
  return str.split(',').map(t => t.trim()).filter(Boolean).slice(0, 12);
}

function mapFileRow(row) {
  return {
    id: row.id,
    folderId: row.folder_id || null,
    pageId: row.page_id || null,
    title: row.title,
    description: row.description || '',
    category: normalizeFileCategory(row.category),
    fileName: row.file_name,
    mimeType: row.mime_type || 'application/octet-stream',
    sizeBytes: Number(row.size_bytes || 0),
    sha256: row.sha256 || '',
    tags: parseJsonArray(row.tags_json),
    version: Number(row.version || 1),
    downloadCount: Number(row.download_count || 0),
    uploadedBy: row.uploaded_by || '',
    createdAt: Number(row.created_at || 0),
    updatedAt: Number(row.updated_at || 0),
    downloadUrl: `/api/files/${encodeURIComponent(row.id)}/download`,
  };
}

function mapPageSummary(row) {
  return {
    id: row.id,
    folderId: row.folder_id || null,
    slug: row.slug,
    title: row.title,
    summary: row.summary || '',
    visibility: row.visibility,
    status: row.status,
    version: Number(row.version || 1),
    tags: parseJsonArray(row.tags_json),
    assetRefs: parseJsonArray(row.asset_refs_json),
    updatedBy: row.updated_by || '',
    updatedAt: Number(row.updated_at || 0),
  };
}

function trackUsage(ctx, env, workspaceId, startMs, readRows = 1, writeRows = 0, storageBytes = 0) {
  sharedDocsUsage.record(workspaceId, {
    requests: 1,
    cpuMs: Math.max(1, Date.now() - startMs),
    d1ReadRows: readRows,
    d1WriteRows: writeRows,
    storageBytes,
  });
  const promise = sharedDocsUsage.maybeFlush(env);
  if (ctx?.waitUntil) ctx.waitUntil(promise);
  else promise.catch(() => {});
}

async function resolveWorkspaceContext(request, env) {
  const session = await getSession(request, env);
  if (session) {
    const lifecycle = await getWorkspaceLifecycle(env.DB, session.workspaceId);
    return {
      workspaceId: session.workspaceId,
      workspaceSlug: session.workspaceSlug || extractTenantDocsSlug(request) || '',
      lifecycle,
      session,
      employeeSession: null,
      isAuthenticated: true,
      isAgent: true,
      isEmployee: false,
    };
  }
  const slug = extractTenantDocsSlug(request);
  if (!slug) return null;
  const row = await env.DB.prepare(
    'SELECT workspace_id, workspace_slug, lifecycle_status, site_title FROM docs_workspace_settings WHERE lower(workspace_slug) = lower(?) LIMIT 1',
  ).bind(slug).first();
  if (!row) return null;
  const employeeSession = await getEmployeeSession(request, env, row.workspace_id);
  return {
    workspaceId: row.workspace_id,
    workspaceSlug: row.workspace_slug,
    lifecycle: row.lifecycle_status || 'active',
    siteTitle: row.site_title || 'IT Knowledge Base',
    session: null,
    employeeSession,
    isAuthenticated: false,
    isAgent: false,
    isEmployee: Boolean(employeeSession),
  };
}

async function searchDocs(db, workspaceId, query, { includeInternal = false, limit = 15 } = {}) {
  const q = String(query || '').trim().toLowerCase();
  const visClause = includeInternal ? '' : "AND visibility = 'public' AND status = 'published'";
  const safeLimit = Math.min(50, Math.max(1, Number(limit) || 15));
  const stmt = q
    ? db.prepare(`SELECT id, folder_id, slug, title, summary, visibility, status, version, tags_json, asset_refs_json, updated_by, updated_at
        FROM docs_pages
        WHERE workspace_id = ? ${visClause}
          AND (lower(title) LIKE ? OR lower(summary) LIKE ? OR lower(content_md) LIKE ? OR lower(tags_json) LIKE ? OR lower(asset_refs_json) LIKE ?)
        ORDER BY updated_at DESC LIMIT ?`)
      .bind(workspaceId, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, safeLimit)
    : db.prepare(`SELECT id, folder_id, slug, title, summary, visibility, status, version, tags_json, asset_refs_json, updated_by, updated_at
        FROM docs_pages
        WHERE workspace_id = ? ${visClause}
        ORDER BY updated_at DESC LIMIT ?`)
      .bind(workspaceId, safeLimit);
  const res = await stmt.all();
  return (res?.results || []).map(mapPageSummary);
}

async function requireAuthenticated(request, env) {
  const session = await getSession(request, env);
  if (!session) return { error: json({ error: 'Chưa đăng nhập CyberSMA SSO.' }, 401) };
  const lifecycle = await getWorkspaceLifecycle(env.DB, session.workspaceId);
  if (lifecycle !== 'active') return { error: json({ error: `Docs của workspace đang ${lifecycle}.` }, 503) };
  return { session };
}

async function requireEditor(request, env) {
  const session = await getSession(request, env);
  if (!session) return { error: json({ error: 'Chưa đăng nhập CyberSMA SSO.' }, 401) };
  const lifecycle = await getWorkspaceLifecycle(env.DB, session.workspaceId);
  if (lifecycle !== 'active') return { error: json({ error: `Docs của workspace đang ${lifecycle}.` }, 503) };
  if (!canEditDocs(session)) return { error: json({ error: 'Tài khoản Viewer chỉ có quyền xem tài liệu.' }, 403) };
  const allowed = await sharedDocsUsage.ensureAllowed(env, session.workspaceId);
  if (!allowed) {
    return {
      error: json({
        error: 'Workspace đã chạm 100% hạn mức tài nguyên. Bật x2 hạn mức trong CyberSMA Portal để tiếp tục.',
        errorCode: 'WORKSPACE_QUOTA_EXCEEDED',
      }, 429),
    };
  }
  return { session };
}

export async function handleRequest(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname;
  const startMs = Date.now();

  if (path === '/api/health') return healthResponse();

  // --- Portal & Cross-SaaS internal endpoints (Service Token) ---
  if (path.startsWith('/api/integrations/portal/')) {
    if (!isPortalServiceAuthorized(request, env)) {
      return json({ error: 'Portal service chưa được xác thực' }, 401);
    }
    if (path === '/api/integrations/portal/health' && request.method === 'GET') {
      return healthResponse();
    }
    if (path === '/api/integrations/portal/search' && request.method === 'GET') {
      const workspaceId = String(url.searchParams.get('workspaceId') || '').trim();
      if (!workspaceId || workspaceId.toLowerCase() === 'legacy') {
        return json({ error: 'workspaceId không hợp lệ' }, 400);
      }
      const q = url.searchParams.get('q') || '';
      const includeInternal = url.searchParams.get('visibility') === 'all';
      const limit = Number(url.searchParams.get('limit') || 8);
      const settings = await env.DB.prepare(
        'SELECT workspace_slug, site_title, lifecycle_status FROM docs_workspace_settings WHERE workspace_id = ? LIMIT 1',
      ).bind(workspaceId).first();
      if (settings?.lifecycle_status && settings.lifecycle_status !== 'active') {
        return json({ ok: true, items: [], lifecycleStatus: settings.lifecycle_status });
      }
      const pages = await searchDocs(env.DB, workspaceId, q, { includeInternal, limit });
      const slug = settings?.workspace_slug || '';
      const baseHost = env.DOCS_PUBLIC_BASE_DOMAIN || 'cybersma.org';
      return json({
        ok: true,
        status: 'ok',
        workspaceId,
        siteTitle: settings?.site_title || 'IT Knowledge Base',
        items: pages.map(p => ({
          ...p,
          url: slug ? `https://docs-${slug}.${baseHost}/#page=${encodeURIComponent(p.slug)}` : null,
        })),
      });
    }
    const body = await readJson(request);
    const workspaceId = String(body.workspaceId || '').trim();
    try {
      if (path === '/api/integrations/portal/lifecycle' && request.method === 'POST') {
        return json(await setWorkspaceLifecycle(env.DB, workspaceId, String(body.action || 'resume'), String(body.workspaceSlug || '')));
      }
      if (path === '/api/integrations/portal/snapshot' && request.method === 'POST') {
        return json(await exportWorkspaceSnapshot(env.DB, workspaceId));
      }
      if (path === '/api/integrations/portal/destroy' && request.method === 'POST') {
        return json(await destroyWorkspaceData(env.DB, workspaceId, env.DOCS_FILES || null));
      }
      if (path === '/api/integrations/portal/restore' && request.method === 'POST') {
        return json(await restoreWorkspaceSnapshot(env.DB, workspaceId, body.snapshot));
      }
    } catch (err) {
      return json({ error: err?.message || 'Portal operation failed' }, err?.status || 400);
    }
    return json({ error: 'Not found' }, 404);
  }

  // --- Dedicated read-only Demo mode (docs-demo.<base-domain>) ---
  if (isDemoDocsRequest(request)) {
    const demoResponse = handleDemoRequest(request);
    if (demoResponse) return demoResponse;
    return env.ASSETS.fetch(request);
  }

  // --- CyberSMA SSO ---
  if (path === '/__docs_access' && request.method === 'GET') {
    const access = url.searchParams.get('access') || '';
    if (access) {
      return Response.redirect(`${requestOrigin(request)}/__docs_sso_callback?access=${encodeURIComponent(access)}`, 302);
    }
    const startUrl = env.PLATFORM_SSO_START_URL;
    if (!startUrl) return new Response('SSO Platform chưa được cấu hình', { status: 503 });
    const target = new URL(startUrl);
    target.searchParams.set('product', 'docs');
    target.searchParams.set('return_to', `${requestOrigin(request)}/__docs_sso_callback`);
    return Response.redirect(target.toString(), 302);
  }
  if (path === '/__docs_sso_callback' && request.method === 'GET') {
    const access = url.searchParams.get('access') || '';
    if (!access) return Response.redirect(`${requestOrigin(request)}/__docs_access`, 302);
    try {
      const identity = await verifyPlatformSsoToken(access, env);
      const userId = await upsertSsoUser(env.DB, identity);
      return await createSsoSessionResponse(identity, userId, env, '/');
    } catch (err) {
      return new Response(err?.message || 'SSO không thành công', { status: 401 });
    }
  }
  if (path === '/api/auth/me' && request.method === 'GET') {
    const session = await getSession(request, env);
    return json(publicAuthMe(session));
  }
  if (path === '/api/auth/logout' && request.method === 'POST') {
    return new Response(JSON.stringify({ authenticated: false }), {
      status: 200,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'set-cookie': clearSessionCookie(),
      },
    });
  }

  // --- Internal Employee Email OTP (via CyberSMA Platform + IT Asset directory) ---
  if (path === '/api/public/info' && request.method === 'GET') {
    const ws = await resolveWorkspaceContext(request, env);
    if (!ws) return json({ error: 'Workspace Docs chưa được kích hoạt.' }, 404);
    if (ws.lifecycle !== 'active') return json({ error: `Docs đang ở trạng thái ${ws.lifecycle}.` }, 503);
    const settings = await env.DB.prepare(
      'SELECT site_title, workspace_slug FROM docs_workspace_settings WHERE workspace_id = ? LIMIT 1',
    ).bind(ws.workspaceId).first();
    return json({
      siteTitle: settings?.site_title || ws.siteTitle || 'IT Knowledge Base',
      workspaceSlug: settings?.workspace_slug || ws.workspaceSlug,
      authMode: 'employee_otp',
      mailConfigured: await isPlatformMailConfigured(env),
    });
  }
  if (path === '/api/public/auth/me' && request.method === 'GET') {
    const ws = await resolveWorkspaceContext(request, env);
    if (!ws) return json({ authenticated: false, employee: null });
    return json(publicEmployeeProfile(ws.employeeSession));
  }
  if (path === '/api/public/auth/otp/request' && request.method === 'POST') {
    const ws = await resolveWorkspaceContext(request, env);
    if (!ws) return json({ error: 'Workspace Docs chưa được kích hoạt.' }, 404);
    if (ws.lifecycle !== 'active') return json({ error: `Docs đang ở trạng thái ${ws.lifecycle}.` }, 503);
    const body = await readJson(request);
    const result = await requestEmployeeOtp(env, ws, body.email);
    const { status, ...payload } = result;
    if (result.ok) trackUsage(ctx, env, ws.workspaceId, startMs, 2, 2);
    return json(payload, status);
  }
  if (path === '/api/public/auth/otp/verify' && request.method === 'POST') {
    const ws = await resolveWorkspaceContext(request, env);
    if (!ws) return json({ error: 'Workspace Docs chưa được kích hoạt.' }, 404);
    if (ws.lifecycle !== 'active') return json({ error: `Docs đang ở trạng thái ${ws.lifecycle}.` }, 503);
    const body = await readJson(request);
    const result = await verifyEmployeeOtp(env, ws, body.email, body.code);
    if (!result.ok) {
      const { status, ...payload } = result;
      return json(payload, status);
    }
    trackUsage(ctx, env, ws.workspaceId, startMs, 2, 1);
    return json({ ok: true, employee: result.employee }, 200, { 'set-cookie': result.setCookie });
  }
  if (path === '/api/public/auth/logout' && request.method === 'POST') {
    return clearEmployeeSessionResponse();
  }

  // --- Workspace Settings ---
  if (path === '/api/settings' && request.method === 'PUT') {
    const auth = await requireEditor(request, env);
    if (auth.error) return auth.error;
    const body = await readJson(request);
    const siteTitle = String(body.siteTitle || 'IT Knowledge Base').trim().slice(0, 120);
    await env.DB.prepare(
      'UPDATE docs_workspace_settings SET site_title = ?, updated_at = ? WHERE workspace_id = ?',
    ).bind(siteTitle || 'IT Knowledge Base', Math.floor(Date.now() / 1000), auth.session.workspaceId).run();
    trackUsage(ctx, env, auth.session.workspaceId, startMs, 1, 1);
    return json({ ok: true, siteTitle });
  }

  // --- Tree & Search (internal-only: requires Agent SSO OR Employee OTP) ---
  if (path === '/api/tree' && request.method === 'GET') {
    const wsCtx = await resolveWorkspaceContext(request, env);
    if (!wsCtx) return json({ error: 'Workspace Docs chưa được kích hoạt.' }, 404);
    if (wsCtx.lifecycle !== 'active') return json({ error: `Docs đang ở trạng thái ${wsCtx.lifecycle}.` }, 503);
    if (!wsCtx.isAgent && !wsCtx.isEmployee) {
      return json({
        error: 'Vui lòng đăng nhập bằng OTP email công ty hoặc CyberSMA SSO.',
        errorCode: 'AUTH_REQUIRED',
      }, 401);
    }
    const includeInternal = wsCtx.isAgent;
    const visFolder = includeInternal ? '' : "AND visibility = 'public'";
    const visPage = includeInternal ? '' : "AND visibility = 'public' AND status = 'published'";
    const [settingsRes, foldersRes, pagesRes] = await env.DB.batch([
      env.DB.prepare('SELECT site_title, workspace_slug FROM docs_workspace_settings WHERE workspace_id = ? LIMIT 1').bind(wsCtx.workspaceId),
      env.DB.prepare(`SELECT id, name, slug, parent_id, visibility, sort_order FROM docs_folders WHERE workspace_id = ? ${visFolder} ORDER BY sort_order ASC, name ASC`).bind(wsCtx.workspaceId),
      env.DB.prepare(`SELECT id, folder_id, slug, title, summary, visibility, status, version, tags_json, asset_refs_json, updated_by, updated_at FROM docs_pages WHERE workspace_id = ? ${visPage} ORDER BY updated_at DESC LIMIT 200`).bind(wsCtx.workspaceId),
    ]);
    trackUsage(ctx, env, wsCtx.workspaceId, startMs, 15, 0);
    return json({
      siteTitle: settingsRes?.results?.[0]?.site_title || 'IT Knowledge Base',
      workspaceSlug: settingsRes?.results?.[0]?.workspace_slug || wsCtx.workspaceSlug,
      authenticated: wsCtx.isAuthenticated,
      canEdit: canEditDocs(wsCtx.session),
      folders: (foldersRes?.results || []).map(f => ({
        id: f.id,
        name: f.name,
        slug: f.slug,
        parentId: f.parent_id || null,
        visibility: f.visibility,
        sortOrder: Number(f.sort_order || 0),
      })),
      pages: (pagesRes?.results || []).map(mapPageSummary),
    });
  }

  if (path === '/api/search' && request.method === 'GET') {
    const wsCtx = await resolveWorkspaceContext(request, env);
    if (!wsCtx || wsCtx.lifecycle !== 'active') return json({ items: [] });
    if (!wsCtx.isAgent && !wsCtx.isEmployee) {
      return json({ error: 'Vui lòng đăng nhập bằng OTP email công ty hoặc CyberSMA SSO.', errorCode: 'AUTH_REQUIRED' }, 401);
    }
    const q = url.searchParams.get('q') || '';
    const items = await searchDocs(env.DB, wsCtx.workspaceId, q, {
      includeInternal: wsCtx.isAgent,
      limit: Number(url.searchParams.get('limit') || 20),
    });
    trackUsage(ctx, env, wsCtx.workspaceId, startMs, 10, 0);
    return json({ items });
  }

  // --- Folders CRUD ---
  if (path === '/api/folders' && request.method === 'POST') {
    const auth = await requireEditor(request, env);
    if (auth.error) return auth.error;
    const body = await readJson(request);
    const name = String(body.name || '').trim().slice(0, 100);
    if (!name) return json({ error: 'Tên thư mục không được để trống.' }, 400);
    const id = crypto.randomUUID();
    const baseSlug = slugify(body.slug || name);
    const visibility = body.visibility === 'public' ? 'public' : 'internal';
    const existing = await env.DB.prepare(
      'SELECT id FROM docs_folders WHERE workspace_id = ? AND slug = ? LIMIT 1',
    ).bind(auth.session.workspaceId, baseSlug).first();
    const finalSlug = existing ? `${baseSlug}-${id.slice(0, 4)}` : baseSlug;
    await env.DB.prepare(`INSERT INTO docs_folders
      (workspace_id, id, name, slug, parent_id, visibility, sort_order, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(auth.session.workspaceId, id, name, finalSlug, body.parentId || null, visibility, Number(body.sortOrder || 0), Math.floor(Date.now() / 1000))
      .run();
    trackUsage(ctx, env, auth.session.workspaceId, startMs, 2, 2);
    return json({ ok: true, id, name, slug: finalSlug, visibility }, 201);
  }
  const folderMatch = /^\/api\/folders\/([^/]+)$/.exec(path);
  if (folderMatch && request.method === 'DELETE') {
    const auth = await requireEditor(request, env);
    if (auth.error) return auth.error;
    const id = decodeURIComponent(folderMatch[1]);
    await env.DB.batch([
      env.DB.prepare('UPDATE docs_pages SET folder_id = NULL WHERE workspace_id = ? AND folder_id = ?').bind(auth.session.workspaceId, id),
      env.DB.prepare('UPDATE docs_files SET folder_id = NULL WHERE workspace_id = ? AND folder_id = ?').bind(auth.session.workspaceId, id),
      env.DB.prepare('DELETE FROM docs_folders WHERE workspace_id = ? AND id = ?').bind(auth.session.workspaceId, id),
    ]);
    trackUsage(ctx, env, auth.session.workspaceId, startMs, 2, 3);
    return json({ ok: true, deleted: true });
  }

  // --- Pages CRUD + Revisions ---
  if (path === '/api/pages' && request.method === 'POST') {
    const auth = await requireEditor(request, env);
    if (auth.error) return auth.error;
    const body = await readJson(request);
    const title = String(body.title || '').trim().slice(0, 200);
    if (!title) return json({ error: 'Tiêu đề tài liệu không được để trống.' }, 400);
    const id = crypto.randomUUID();
    const baseSlug = slugify(body.slug || title);
    const existing = await env.DB.prepare(
      'SELECT id FROM docs_pages WHERE workspace_id = ? AND slug = ? LIMIT 1',
    ).bind(auth.session.workspaceId, baseSlug).first();
    const finalSlug = existing ? `${baseSlug}-${id.slice(0, 5)}` : baseSlug;
    const contentMd = String(body.contentMd || '').slice(0, 100_000);
    const summary = String(body.summary || '').trim().slice(0, 300);
    const visibility = body.visibility === 'public' ? 'public' : 'internal';
    const status = body.status === 'draft' ? 'draft' : 'published';
    const tags = Array.isArray(body.tags) ? body.tags.map(t => String(t).trim()).filter(Boolean).slice(0, 12) : [];
    const assetRefs = Array.isArray(body.assetRefs) ? body.assetRefs.map(t => String(t).trim()).filter(Boolean).slice(0, 12) : [];
    const nowSec = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO docs_pages
        (workspace_id, id, folder_id, slug, title, summary, content_md, visibility, tags_json, asset_refs_json, status, version, updated_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`)
        .bind(
          auth.session.workspaceId, id, body.folderId || null, finalSlug, title, summary, contentMd,
          visibility, JSON.stringify(tags), JSON.stringify(assetRefs), status,
          auth.session.name || auth.session.email, nowSec, nowSec,
        ),
      env.DB.prepare(`INSERT INTO docs_page_revisions
        (workspace_id, id, page_id, version, title, content_md, edited_by, created_at)
        VALUES (?, ?, ?, 1, ?, ?, ?, ?)`)
        .bind(auth.session.workspaceId, crypto.randomUUID(), id, title, contentMd, auth.session.name || auth.session.email, nowSec),
    ]);
    trackUsage(ctx, env, auth.session.workspaceId, startMs, 2, 4);
    return json({ ok: true, id, slug: finalSlug, title, visibility, status, version: 1 }, 201);
  }

  const revMatch = /^\/api\/pages\/([^/]+)\/revisions$/.exec(path);
  if (revMatch && request.method === 'GET') {
    const auth = await requireEditor(request, env);
    if (auth.error) return auth.error;
    const key = decodeURIComponent(revMatch[1]);
    const page = await env.DB.prepare(
      'SELECT id FROM docs_pages WHERE workspace_id = ? AND (id = ? OR slug = ?) LIMIT 1',
    ).bind(auth.session.workspaceId, key, key).first();
    if (!page) return json({ error: 'Không tìm thấy trang.' }, 404);
    const res = await env.DB.prepare(
      'SELECT id, version, title, edited_by, created_at FROM docs_page_revisions WHERE workspace_id = ? AND page_id = ? ORDER BY version DESC LIMIT 20',
    ).bind(auth.session.workspaceId, page.id).all();
    return json({ revisions: res?.results || [] });
  }

  const restoreMatch = /^\/api\/pages\/([^/]+)\/revisions\/([^/]+)\/restore$/.exec(path);
  if (restoreMatch && request.method === 'POST') {
    const auth = await requireEditor(request, env);
    if (auth.error) return auth.error;
    const pageKey = decodeURIComponent(restoreMatch[1]);
    const revId = decodeURIComponent(restoreMatch[2]);
    const page = await env.DB.prepare(
      'SELECT id, version FROM docs_pages WHERE workspace_id = ? AND (id = ? OR slug = ?) LIMIT 1',
    ).bind(auth.session.workspaceId, pageKey, pageKey).first();
    if (!page) return json({ error: 'Không tìm thấy trang.' }, 404);
    const rev = await env.DB.prepare(
      'SELECT title, content_md FROM docs_page_revisions WHERE workspace_id = ? AND page_id = ? AND id = ? LIMIT 1',
    ).bind(auth.session.workspaceId, page.id, revId).first();
    if (!rev) return json({ error: 'Không tìm thấy phiên bản.' }, 404);
    const nextVersion = Number(page.version || 1) + 1;
    const nowSec = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare('UPDATE docs_pages SET title = ?, content_md = ?, version = ?, updated_by = ?, updated_at = ? WHERE workspace_id = ? AND id = ?')
        .bind(rev.title, rev.content_md, nextVersion, auth.session.name || auth.session.email, nowSec, auth.session.workspaceId, page.id),
      env.DB.prepare('INSERT INTO docs_page_revisions (workspace_id, id, page_id, version, title, content_md, edited_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(auth.session.workspaceId, crypto.randomUUID(), page.id, nextVersion, rev.title, rev.content_md, auth.session.name || auth.session.email, nowSec),
    ]);
    return json({ ok: true, id: page.id, version: nextVersion });
  }

  const pageMatch = /^\/api\/pages\/([^/]+)$/.exec(path);
  if (pageMatch) {
    const key = decodeURIComponent(pageMatch[1]);
    if (request.method === 'GET') {
      const wsCtx = await resolveWorkspaceContext(request, env);
      if (!wsCtx || wsCtx.lifecycle !== 'active') return json({ error: 'Không tìm thấy workspace Docs.' }, 404);
      if (!wsCtx.isAgent && !wsCtx.isEmployee) {
        return json({ error: 'Vui lòng đăng nhập bằng OTP email công ty hoặc CyberSMA SSO.', errorCode: 'AUTH_REQUIRED' }, 401);
      }
      const visClause = wsCtx.isAgent ? '' : "AND visibility = 'public' AND status = 'published'";
      const row = await env.DB.prepare(
        `SELECT * FROM docs_pages WHERE workspace_id = ? AND (id = ? OR slug = ?) ${visClause} LIMIT 1`,
      ).bind(wsCtx.workspaceId, key, key).first();
      if (!row) return json({ error: 'Không tìm thấy tài liệu.' }, 404);
      let attachments = [];
      if (wsCtx.isAuthenticated) {
        const filesRes = await env.DB.prepare(
          'SELECT * FROM docs_files WHERE workspace_id = ? AND page_id = ? ORDER BY updated_at DESC LIMIT 50',
        ).bind(wsCtx.workspaceId, row.id).all();
        attachments = (filesRes?.results || []).map(mapFileRow);
      }
      trackUsage(ctx, env, wsCtx.workspaceId, startMs, 2 + attachments.length, 0);
      return json({
        page: {
          ...mapPageSummary(row),
          contentMd: row.content_md || '',
          createdAt: Number(row.created_at || 0),
          attachments,
        },
      });
    }
    if (request.method === 'PUT') {
      const auth = await requireEditor(request, env);
      if (auth.error) return auth.error;
      const existing = await env.DB.prepare(
        'SELECT * FROM docs_pages WHERE workspace_id = ? AND (id = ? OR slug = ?) LIMIT 1',
      ).bind(auth.session.workspaceId, key, key).first();
      if (!existing) return json({ error: 'Không tìm thấy tài liệu.' }, 404);
      const body = await readJson(request);
      const title = String(body.title ?? existing.title).trim().slice(0, 200);
      const contentMd = String(body.contentMd ?? existing.content_md).slice(0, 100_000);
      const summary = String(body.summary ?? existing.summary).trim().slice(0, 300);
      const visibility = body.visibility ? (body.visibility === 'public' ? 'public' : 'internal') : existing.visibility;
      const status = body.status ? (body.status === 'draft' ? 'draft' : 'published') : existing.status;
      const folderId = body.folderId !== undefined ? (body.folderId || null) : existing.folder_id;
      const tags = Array.isArray(body.tags)
        ? body.tags.map(t => String(t).trim()).filter(Boolean).slice(0, 12)
        : parseJsonArray(existing.tags_json);
      const assetRefs = Array.isArray(body.assetRefs)
        ? body.assetRefs.map(t => String(t).trim()).filter(Boolean).slice(0, 12)
        : parseJsonArray(existing.asset_refs_json);
      const nextVersion = Number(existing.version || 1) + 1;
      const nowSec = Math.floor(Date.now() / 1000);
      await env.DB.batch([
        env.DB.prepare(`UPDATE docs_pages SET
          folder_id = ?, title = ?, summary = ?, content_md = ?, visibility = ?, tags_json = ?, asset_refs_json = ?,
          status = ?, version = ?, updated_by = ?, updated_at = ?
          WHERE workspace_id = ? AND id = ?`)
          .bind(
            folderId, title, summary, contentMd, visibility, JSON.stringify(tags), JSON.stringify(assetRefs),
            status, nextVersion, auth.session.name || auth.session.email, nowSec,
            auth.session.workspaceId, existing.id,
          ),
        env.DB.prepare(`INSERT INTO docs_page_revisions
          (workspace_id, id, page_id, version, title, content_md, edited_by, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
          .bind(auth.session.workspaceId, crypto.randomUUID(), existing.id, nextVersion, title, contentMd, auth.session.name || auth.session.email, nowSec),
      ]);
      trackUsage(ctx, env, auth.session.workspaceId, startMs, 2, 4);
      return json({ ok: true, id: existing.id, slug: existing.slug, version: nextVersion });
    }
    if (request.method === 'DELETE') {
      const auth = await requireEditor(request, env);
      if (auth.error) return auth.error;
      const existing = await env.DB.prepare(
        'SELECT id FROM docs_pages WHERE workspace_id = ? AND (id = ? OR slug = ?) LIMIT 1',
      ).bind(auth.session.workspaceId, key, key).first();
      if (!existing) return json({ error: 'Không tìm thấy tài liệu.' }, 404);
      await env.DB.batch([
        env.DB.prepare('UPDATE docs_files SET page_id = NULL WHERE workspace_id = ? AND page_id = ?').bind(auth.session.workspaceId, existing.id),
        env.DB.prepare('DELETE FROM docs_page_revisions WHERE workspace_id = ? AND page_id = ?').bind(auth.session.workspaceId, existing.id),
        env.DB.prepare('DELETE FROM docs_pages WHERE workspace_id = ? AND id = ?').bind(auth.session.workspaceId, existing.id),
      ]);
      trackUsage(ctx, env, auth.session.workspaceId, startMs, 2, 3);
      return json({ ok: true, deleted: true });
    }
  }

  // --- Internal Forms & Template Files (SSO required, strictly internal) ---
  if (path === '/api/files' && request.method === 'GET') {
    const auth = await requireAuthenticated(request, env);
    if (auth.error) return auth.error;
    const q = String(url.searchParams.get('q') || '').trim().toLowerCase();
    const folderId = String(url.searchParams.get('folderId') || '').trim();
    const pageId = String(url.searchParams.get('pageId') || '').trim();
    const categoryRaw = String(url.searchParams.get('category') || '').trim().toLowerCase();
    const clauses = ['workspace_id = ?'];
    const binds = [auth.session.workspaceId];
    if (folderId) {
      clauses.push('folder_id = ?');
      binds.push(folderId);
    }
    if (pageId) {
      clauses.push('page_id = ?');
      binds.push(pageId);
    }
    if (categoryRaw && ALLOWED_FILE_CATEGORIES.has(categoryRaw)) {
      clauses.push('category = ?');
      binds.push(categoryRaw);
    }
    if (q) {
      clauses.push('(lower(title) LIKE ? OR lower(description) LIKE ? OR lower(file_name) LIKE ? OR lower(tags_json) LIKE ?)');
      const like = `%${q}%`;
      binds.push(like, like, like, like);
    }
    const res = await env.DB.prepare(
      `SELECT * FROM docs_files WHERE ${clauses.join(' AND ')} ORDER BY updated_at DESC LIMIT 100`,
    ).bind(...binds).all();
    const files = (res?.results || []).map(mapFileRow);
    trackUsage(ctx, env, auth.session.workspaceId, startMs, Math.max(1, files.length), 0);
    return json({ files });
  }

  if (path === '/api/files' && request.method === 'POST') {
    const auth = await requireEditor(request, env);
    if (auth.error) return auth.error;
    if (!env.DOCS_FILES) {
      return json({ error: 'Kho lưu trữ file (R2 DOCS_FILES) chưa được cấu hình.' }, 503);
    }
    let form;
    try {
      form = await request.formData();
    } catch {
      return json({ error: 'Dữ liệu upload không hợp lệ (cần multipart/form-data).' }, 400);
    }
    const uploaded = form.get('file');
    if (!uploaded || typeof uploaded === 'string' || typeof uploaded.arrayBuffer !== 'function') {
      return json({ error: 'Vui lòng chọn file mẫu để tải lên.' }, 400);
    }
    const safeName = sanitizeFileName(uploaded.name);
    const ext = getFileExtension(safeName);
    if (!ALLOWED_FILE_EXTENSIONS.has(ext)) {
      return json({ error: `Định dạng file "${ext || '(không có đuôi)'}" không được hỗ trợ.` }, 400);
    }
    const bytes = await uploaded.arrayBuffer();
    if (bytes.byteLength <= 0) {
      return json({ error: 'File tải lên đang rỗng.' }, 400);
    }
    const unlimited = await sharedDocsUsage.isUnlimitedSaasLimits(env, auth.session.workspaceId);
    const maxFileBytes = unlimited ? 50 * 1024 * 1024 : MAX_FILE_BYTES;
    if (bytes.byteLength > maxFileBytes) {
      return json({ error: `File vượt quá giới hạn dung lượng ${unlimited ? 50 : 20} MB.` }, 400);
    }

    if (!unlimited) {
      const quota = await env.DB.prepare(
        'SELECT COUNT(*) AS file_count, COALESCE(SUM(size_bytes), 0) AS total_bytes FROM docs_files WHERE workspace_id = ?',
      ).bind(auth.session.workspaceId).first();
      const currentCount = Number(quota?.file_count || 0);
      const currentBytes = Number(quota?.total_bytes || 0);
      if (currentCount >= MAX_WORKSPACE_FILES) {
        return json({
          error: `Workspace đã đạt giới hạn ${MAX_WORKSPACE_FILES} file mẫu. Vui lòng xóa bớt file cũ hoặc cập nhật phiên bản trên file hiện có.`,
          errorCode: 'DOCS_FILES_COUNT_QUOTA_EXCEEDED',
        }, 429);
      }
      if (currentBytes + bytes.byteLength > MAX_WORKSPACE_STORAGE_BYTES) {
        return json({
          error: 'Workspace đã đạt giới hạn dung lượng 100 MB cho kho Biểu mẫu & File mẫu.',
          errorCode: 'DOCS_FILES_STORAGE_QUOTA_EXCEEDED',
        }, 429);
      }
    }

    const id = crypto.randomUUID();
    const defaultTitle = safeName.replace(/\.[^.]+$/, '') || safeName;
    const title = String(form.get('title') || defaultTitle).trim().slice(0, 200) || defaultTitle;
    const description = String(form.get('description') || '').trim().slice(0, 500);
    const category = normalizeFileCategory(form.get('category'));
    const folderId = String(form.get('folderId') || '').trim() || null;
    const pageId = String(form.get('pageId') || '').trim() || null;
    const tags = parseTagsInput(form.get('tags'));
    const mimeType = String(uploaded.type || 'application/octet-stream').trim().slice(0, 120) || 'application/octet-stream';
    const sha256 = await sha256HexBytes(bytes);
    const r2Key = buildR2Key(auth.session.workspaceId, id, 1, safeName);
    const nowSec = Math.floor(Date.now() / 1000);
    const uploadedBy = auth.session.name || auth.session.email || '';

    await env.DOCS_FILES.put(r2Key, bytes, {
      httpMetadata: { contentType: mimeType },
      customMetadata: {
        workspaceId: auth.session.workspaceId,
        fileId: id,
        version: '1',
      },
    });

    await env.DB.prepare(`INSERT INTO docs_files
      (workspace_id, id, folder_id, page_id, title, description, category, file_name, mime_type, size_bytes, r2_key, sha256, tags_json, version, download_count, uploaded_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?, ?)`)
      .bind(
        auth.session.workspaceId, id, folderId, pageId, title, description, category,
        safeName, mimeType, bytes.byteLength, r2Key, sha256, JSON.stringify(tags),
        uploadedBy, nowSec, nowSec,
      )
      .run();

    const row = {
      id,
      folder_id: folderId,
      page_id: pageId,
      title,
      description,
      category,
      file_name: safeName,
      mime_type: mimeType,
      size_bytes: bytes.byteLength,
      sha256,
      tags_json: JSON.stringify(tags),
      version: 1,
      download_count: 0,
      uploaded_by: uploadedBy,
      created_at: nowSec,
      updated_at: nowSec,
    };
    trackUsage(ctx, env, auth.session.workspaceId, startMs, 1, 1, bytes.byteLength);
    return json({ ok: true, file: mapFileRow(row) }, 201);
  }

  const fileDownloadMatch = /^\/api\/files\/([^/]+)\/download$/.exec(path);
  if (fileDownloadMatch && request.method === 'GET') {
    const auth = await requireAuthenticated(request, env);
    if (auth.error) return auth.error;
    if (!env.DOCS_FILES) {
      return json({ error: 'Kho lưu trữ file (R2 DOCS_FILES) chưa được cấu hình.' }, 503);
    }
    const id = decodeURIComponent(fileDownloadMatch[1]);
    const row = await env.DB.prepare(
      'SELECT * FROM docs_files WHERE workspace_id = ? AND id = ? LIMIT 1',
    ).bind(auth.session.workspaceId, id).first();
    if (!row) return json({ error: 'Không tìm thấy file mẫu.' }, 404);
    const obj = await env.DOCS_FILES.get(row.r2_key);
    if (!obj) return json({ error: 'Nội dung file không còn tồn tại trong kho lưu trữ.' }, 404);
    await env.DB.prepare(
      'UPDATE docs_files SET download_count = download_count + 1 WHERE workspace_id = ? AND id = ?',
    ).bind(auth.session.workspaceId, id).run();
    trackUsage(ctx, env, auth.session.workspaceId, startMs, 1, 1);
    const asciiName = asciiFallbackFileName(row.file_name);
    const encodedName = encodeURIComponent(row.file_name);
    return new Response(obj.body, {
      status: 200,
      headers: {
        'content-type': row.mime_type || 'application/octet-stream',
        'content-disposition': `attachment; filename="${asciiName}"; filename*=UTF-8''${encodedName}`,
        'x-content-type-options': 'nosniff',
        'cache-control': 'private, no-store',
      },
    });
  }

  const fileMatch = /^\/api\/files\/([^/]+)$/.exec(path);
  if (fileMatch) {
    const id = decodeURIComponent(fileMatch[1]);
    if (request.method === 'PUT') {
      const auth = await requireEditor(request, env);
      if (auth.error) return auth.error;
      const existing = await env.DB.prepare(
        'SELECT * FROM docs_files WHERE workspace_id = ? AND id = ? LIMIT 1',
      ).bind(auth.session.workspaceId, id).first();
      if (!existing) return json({ error: 'Không tìm thấy file mẫu.' }, 404);

      const contentType = String(request.headers.get('content-type') || '').toLowerCase();
      let title = existing.title;
      let description = existing.description || '';
      let category = normalizeFileCategory(existing.category);
      let folderId = existing.folder_id || null;
      let pageId = existing.page_id || null;
      let tags = parseJsonArray(existing.tags_json);
      let fileName = existing.file_name;
      let mimeType = existing.mime_type || 'application/octet-stream';
      let sizeBytes = Number(existing.size_bytes || 0);
      let r2Key = existing.r2_key;
      let sha256 = existing.sha256 || '';
      let version = Number(existing.version || 1);
      let uploadedBy = existing.uploaded_by || '';
      let addedStorageBytes = 0;

      if (contentType.includes('multipart/form-data')) {
        let form;
        try {
          form = await request.formData();
        } catch {
          return json({ error: 'Dữ liệu cập nhật không hợp lệ.' }, 400);
        }
        if (form.has('title')) title = String(form.get('title') || '').trim().slice(0, 200) || existing.title;
        if (form.has('description')) description = String(form.get('description') || '').trim().slice(0, 500);
        if (form.has('category')) category = normalizeFileCategory(form.get('category'));
        if (form.has('folderId')) folderId = String(form.get('folderId') || '').trim() || null;
        if (form.has('pageId')) pageId = String(form.get('pageId') || '').trim() || null;
        if (form.has('tags')) tags = parseTagsInput(form.get('tags'));

        const replacement = form.get('file');
        if (replacement && typeof replacement !== 'string' && typeof replacement.arrayBuffer === 'function' && replacement.size > 0) {
          if (!env.DOCS_FILES) {
            return json({ error: 'Kho lưu trữ file (R2 DOCS_FILES) chưa được cấu hình.' }, 503);
          }
          const safeName = sanitizeFileName(replacement.name);
          const ext = getFileExtension(safeName);
          if (!ALLOWED_FILE_EXTENSIONS.has(ext)) {
            return json({ error: `Định dạng file "${ext || '(không có đuôi)'}" không được hỗ trợ.` }, 400);
          }
          const bytes = await replacement.arrayBuffer();
          if (bytes.byteLength <= 0) return json({ error: 'File tải lên đang rỗng.' }, 400);
          if (bytes.byteLength > MAX_FILE_BYTES) return json({ error: 'File vượt quá giới hạn dung lượng 20 MB.' }, 400);

          const nextVersion = version + 1;
          const nextR2Key = buildR2Key(auth.session.workspaceId, existing.id, nextVersion, safeName);
          const nextMime = String(replacement.type || 'application/octet-stream').trim().slice(0, 120) || 'application/octet-stream';
          const nextSha = await sha256HexBytes(bytes);

          await env.DOCS_FILES.put(nextR2Key, bytes, {
            httpMetadata: { contentType: nextMime },
            customMetadata: {
              workspaceId: auth.session.workspaceId,
              fileId: existing.id,
              version: String(nextVersion),
            },
          });

          const oldR2Key = existing.r2_key;
          if (oldR2Key && oldR2Key !== nextR2Key) {
            try {
              await env.DOCS_FILES.delete(oldR2Key);
            } catch {
              // Best-effort cleanup of replaced object.
            }
          }

          fileName = safeName;
          mimeType = nextMime;
          addedStorageBytes = Math.max(0, bytes.byteLength - sizeBytes);
          sizeBytes = bytes.byteLength;
          r2Key = nextR2Key;
          sha256 = nextSha;
          version = nextVersion;
          uploadedBy = auth.session.name || auth.session.email || uploadedBy;
        }
      } else {
        const body = await readJson(request);
        if (body.title !== undefined) title = String(body.title || '').trim().slice(0, 200) || existing.title;
        if (body.description !== undefined) description = String(body.description || '').trim().slice(0, 500);
        if (body.category !== undefined) category = normalizeFileCategory(body.category);
        if (body.folderId !== undefined) folderId = String(body.folderId || '').trim() || null;
        if (body.pageId !== undefined) pageId = String(body.pageId || '').trim() || null;
        if (body.tags !== undefined) tags = parseTagsInput(body.tags);
      }

      const nowSec = Math.floor(Date.now() / 1000);
      await env.DB.prepare(`UPDATE docs_files SET
        folder_id = ?, page_id = ?, title = ?, description = ?, category = ?,
        file_name = ?, mime_type = ?, size_bytes = ?, r2_key = ?, sha256 = ?,
        tags_json = ?, version = ?, uploaded_by = ?, updated_at = ?
        WHERE workspace_id = ? AND id = ?`)
        .bind(
          folderId, pageId, title, description, category,
          fileName, mimeType, sizeBytes, r2Key, sha256,
          JSON.stringify(tags), version, uploadedBy, nowSec,
          auth.session.workspaceId, existing.id,
        )
        .run();

      const updatedRow = {
        ...existing,
        folder_id: folderId,
        page_id: pageId,
        title,
        description,
        category,
        file_name: fileName,
        mime_type: mimeType,
        size_bytes: sizeBytes,
        r2_key: r2Key,
        sha256,
        tags_json: JSON.stringify(tags),
        version,
        uploaded_by: uploadedBy,
        updated_at: nowSec,
      };
      trackUsage(ctx, env, auth.session.workspaceId, startMs, 1, 1, addedStorageBytes);
      return json({ ok: true, file: mapFileRow(updatedRow) });
    }

    if (request.method === 'DELETE') {
      const auth = await requireEditor(request, env);
      if (auth.error) return auth.error;
      const existing = await env.DB.prepare(
        'SELECT id, r2_key FROM docs_files WHERE workspace_id = ? AND id = ? LIMIT 1',
      ).bind(auth.session.workspaceId, id).first();
      if (!existing) return json({ error: 'Không tìm thấy file mẫu.' }, 404);
      await env.DB.prepare('DELETE FROM docs_files WHERE workspace_id = ? AND id = ?')
        .bind(auth.session.workspaceId, existing.id).run();
      if (env.DOCS_FILES && existing.r2_key) {
        try {
          await env.DOCS_FILES.delete(existing.r2_key);
        } catch {
          // Best-effort R2 deletion.
        }
      }
      trackUsage(ctx, env, auth.session.workspaceId, startMs, 1, 1);
      return json({ ok: true, deleted: true });
    }
  }

  if (path.startsWith('/api/')) return json({ error: 'Not found' }, 404);
  return env.ASSETS.fetch(request);
}

export default {
  fetch: handleRequest,
};
