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
  destroyWorkspaceData,
  exportWorkspaceSnapshot,
  getWorkspaceLifecycle,
  restoreWorkspaceSnapshot,
  setWorkspaceLifecycle,
} from './lifecycle.js';
import { sharedDocsUsage } from './usage.js';

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function healthResponse() {
  return json({
    status: 'ok',
    product: 'docs',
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

function trackUsage(ctx, env, workspaceId, startMs, readRows = 1, writeRows = 0) {
  sharedDocsUsage.record(workspaceId, {
    requests: 1,
    cpuMs: Math.max(1, Date.now() - startMs),
    d1ReadRows: readRows,
    d1WriteRows: writeRows,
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
      isAuthenticated: true,
    };
  }
  const slug = extractTenantDocsSlug(request);
  if (!slug) return null;
  const row = await env.DB.prepare(
    'SELECT workspace_id, workspace_slug, lifecycle_status, site_title FROM docs_workspace_settings WHERE lower(workspace_slug) = lower(?) LIMIT 1',
  ).bind(slug).first();
  if (!row) return null;
  return {
    workspaceId: row.workspace_id,
    workspaceSlug: row.workspace_slug,
    lifecycle: row.lifecycle_status || 'active',
    siteTitle: row.site_title || 'IT Knowledge Base',
    session: null,
    isAuthenticated: false,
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
        return json(await destroyWorkspaceData(env.DB, workspaceId));
      }
      if (path === '/api/integrations/portal/restore' && request.method === 'POST') {
        return json(await restoreWorkspaceSnapshot(env.DB, workspaceId, body.snapshot));
      }
    } catch (err) {
      return json({ error: err?.message || 'Portal operation failed' }, err?.status || 400);
    }
    return json({ error: 'Not found' }, 404);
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

  // --- Tree & Search (public sees only public+published; authenticated sees all) ---
  if (path === '/api/tree' && request.method === 'GET') {
    const wsCtx = await resolveWorkspaceContext(request, env);
    if (!wsCtx) return json({ error: 'Workspace Docs chưa được kích hoạt.' }, 404);
    if (wsCtx.lifecycle !== 'active') return json({ error: `Docs đang ở trạng thái ${wsCtx.lifecycle}.` }, 503);
    const includeInternal = wsCtx.isAuthenticated;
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
    const q = url.searchParams.get('q') || '';
    const items = await searchDocs(env.DB, wsCtx.workspaceId, q, {
      includeInternal: wsCtx.isAuthenticated,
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
      env.DB.prepare('DELETE FROM docs_folders WHERE workspace_id = ? AND id = ?').bind(auth.session.workspaceId, id),
    ]);
    trackUsage(ctx, env, auth.session.workspaceId, startMs, 2, 2);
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
      const visClause = wsCtx.isAuthenticated ? '' : "AND visibility = 'public' AND status = 'published'";
      const row = await env.DB.prepare(
        `SELECT * FROM docs_pages WHERE workspace_id = ? AND (id = ? OR slug = ?) ${visClause} LIMIT 1`,
      ).bind(wsCtx.workspaceId, key, key).first();
      if (!row) return json({ error: 'Không tìm thấy tài liệu.' }, 404);
      trackUsage(ctx, env, wsCtx.workspaceId, startMs, 2, 0);
      return json({
        page: {
          ...mapPageSummary(row),
          contentMd: row.content_md || '',
          createdAt: Number(row.created_at || 0),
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
        env.DB.prepare('DELETE FROM docs_page_revisions WHERE workspace_id = ? AND page_id = ?').bind(auth.session.workspaceId, existing.id),
        env.DB.prepare('DELETE FROM docs_pages WHERE workspace_id = ? AND id = ?').bind(auth.session.workspaceId, existing.id),
      ]);
      trackUsage(ctx, env, auth.session.workspaceId, startMs, 2, 2);
      return json({ ok: true, deleted: true });
    }
  }

  if (path.startsWith('/api/')) return json({ error: 'Not found' }, 404);
  return env.ASSETS.fetch(request);
}

export default {
  fetch: handleRequest,
};
