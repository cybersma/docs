import {
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  buildSessionCookie,
  readCookie,
  safeEqual,
  signSession,
  verifySessionToken,
} from './crypto.js';

export function mapWorkspaceRole(workspaceRole) {
  const role = String(workspaceRole || '').toLowerCase();
  if (role === 'owner' || role === 'admin') return 'SUPER_ADMIN';
  if (role === 'operator') return 'ADMIN';
  return 'VIEWER';
}

export function canEditDocs(session) {
  return Boolean(session && (session.role === 'SUPER_ADMIN' || session.role === 'ADMIN'));
}

export function requestOrigin(request) {
  const url = new URL(request.url);
  const forwardedHost = String(request.headers.get('x-forwarded-host') || '').split(',')[0].trim();
  if (forwardedHost && /^[a-z0-9.-]+(?::\d+)?$/i.test(forwardedHost)) {
    return `${url.protocol}//${forwardedHost.toLowerCase()}`;
  }
  return url.origin;
}

export function extractTenantDocsSlug(request) {
  const origin = requestOrigin(request);
  const labels = new URL(origin).hostname.toLowerCase().split('.');
  if (labels.length < 3) return null;
  const match = /^docs-([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(labels[0] || '');
  return match ? match[1] : null;
}

export function isPortalServiceAuthorized(request, env) {
  const expected = env.PORTAL_SERVICE_TOKEN || env.PLATFORM_SSO_SERVICE_TOKEN || '';
  const provided = request.headers.get('x-portal-service-token') || '';
  return Boolean(expected && safeEqual(provided, expected));
}

export async function getSession(request, env) {
  const secret = env.DOCS_SESSION_SECRET;
  if (!secret) return null;
  const token = readCookie(request, SESSION_COOKIE_NAME);
  const session = await verifySessionToken(token, secret);
  if (!session || session.typ === 'employee') return null;
  if (env.BYOC_WORKSPACE_ID) {
    if (session.workspaceId !== env.BYOC_WORKSPACE_ID) return null;
    return session;
  }
  const tenantSlug = extractTenantDocsSlug(request);
  if (tenantSlug && session.workspaceSlug && session.workspaceSlug.toLowerCase() !== tenantSlug) {
    return null;
  }
  return session;
}

export async function verifyPlatformSsoToken(rawToken, env) {
  const verifyUrl = env.PLATFORM_SSO_VERIFY_URL;
  const serviceToken = env.PLATFORM_SSO_SERVICE_TOKEN || env.PORTAL_SERVICE_TOKEN;
  if (!verifyUrl || !serviceToken) {
    throw new Error('SSO Platform chưa được cấu hình');
  }
  const fetcher = env.PLATFORM_SERVICE?.fetch
    ? (url, init) => env.PLATFORM_SERVICE.fetch(new Request(String(url), init))
    : fetch;
  const response = await fetcher(verifyUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-portal-service-token': serviceToken,
    },
    body: JSON.stringify({ token: rawToken }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body?.productCode !== 'docs') {
    throw new Error(body?.message || body?.error || 'SSO token không hợp lệ hoặc đã hết hạn');
  }
  const user = body.user || body;
  const email = String(user.email || body.email || '').trim().toLowerCase();
  const workspaceId = String(user.workspaceId || body.workspaceId || '').trim();
  const workspaceSlug = String(user.workspaceSlug || body.workspaceSlug || '').trim().toLowerCase();
  const workspaceRole = String(user.workspaceRole || body.workspaceRole || 'viewer').trim().toLowerCase();
  const userId = String(user.userId || body.userId || email).trim();
  const name = String(user.name || user.fullName || body.name || email).trim();
  if (!email || !workspaceId) throw new Error('SSO không cung cấp email/workspace');
  if (env.BYOC_WORKSPACE_ID && workspaceId !== env.BYOC_WORKSPACE_ID) {
    throw Object.assign(new Error('Phiên SSO không thuộc workspace BYOC này'), { status: 403 });
  }
  return { userId, email, name, workspaceId, workspaceSlug, workspaceRole };
}

export async function upsertSsoUser(db, identity, nowSec = Math.floor(Date.now() / 1000)) {
  const existingByEmail = await db.prepare(
    'SELECT id FROM docs_users WHERE workspace_id = ? AND lower(email) = lower(?) LIMIT 1',
  ).bind(identity.workspaceId, identity.email).first();
  const resolvedUserId = existingByEmail?.id || identity.userId;

  const statements = [
    db.prepare(`INSERT INTO docs_workspace_settings (workspace_id, workspace_slug, lifecycle_status, site_title, updated_at)
      VALUES (?, ?, 'active', 'IT Knowledge Base', ?)
      ON CONFLICT(workspace_id) DO UPDATE SET
        workspace_slug = CASE WHEN excluded.workspace_slug != '' THEN excluded.workspace_slug ELSE docs_workspace_settings.workspace_slug END,
        updated_at = excluded.updated_at`)
      .bind(identity.workspaceId, identity.workspaceSlug || '', nowSec),
    db.prepare(`INSERT INTO docs_users (workspace_id, id, email, name, workspace_role, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(workspace_id, id) DO UPDATE SET
        email = excluded.email,
        name = excluded.name,
        workspace_role = excluded.workspace_role,
        updated_at = excluded.updated_at`)
      .bind(identity.workspaceId, resolvedUserId, identity.email, identity.name, identity.workspaceRole, nowSec, nowSec),
  ];
  await db.batch(statements);
  return resolvedUserId;
}

export async function createSsoSessionResponse(identity, userId, env, redirectLocation = '/') {
  const secret = env.DOCS_SESSION_SECRET;
  if (!secret) throw new Error('DOCS_SESSION_SECRET chưa được cấu hình');
  const nowSec = Math.floor(Date.now() / 1000);
  const session = {
    userId,
    email: identity.email,
    name: identity.name,
    workspaceId: identity.workspaceId,
    workspaceSlug: identity.workspaceSlug || '',
    workspaceRole: identity.workspaceRole,
    role: mapWorkspaceRole(identity.workspaceRole),
    exp: nowSec + SESSION_TTL_SECONDS,
  };
  const token = await signSession(session, secret);
  return new Response(null, {
    status: 302,
    headers: {
      location: redirectLocation,
      'cache-control': 'no-store',
      'set-cookie': buildSessionCookie(token),
    },
  });
}

export function publicAuthMe(session) {
  if (!session) return { authenticated: false, canEdit: false };
  return {
    authenticated: true,
    userId: session.userId,
    email: session.email,
    name: session.name,
    workspaceId: session.workspaceId,
    workspaceSlug: session.workspaceSlug || '',
    workspaceRole: session.workspaceRole || 'viewer',
    role: session.role,
    canEdit: canEditDocs(session),
  };
}
