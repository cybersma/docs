import test from 'node:test';
import assert from 'node:assert/strict';

import { mapWorkspaceRole } from '../src/auth.js';
import { buildSessionCookie, signSession } from '../src/crypto.js';
import { requestEmployeeOtp, verifyEmployeeOtp } from '../src/employee-auth.js';
import { handleRequest } from '../src/index.js';
import { destroyWorkspaceData, exportWorkspaceSnapshot, restoreWorkspaceSnapshot, setWorkspaceLifecycle } from '../src/lifecycle.js';

function createMemoryR2() {
  const objects = new Map();
  return {
    objects,
    async put(key, value, options = {}) {
      const bytes = value instanceof ArrayBuffer
        ? new Uint8Array(value.slice(0))
        : value instanceof Uint8Array
          ? new Uint8Array(value)
          : new TextEncoder().encode(String(value));
      objects.set(key, { bytes, options });
    },
    async get(key) {
      const hit = objects.get(key);
      if (!hit) return null;
      return {
        body: hit.bytes,
        size: hit.bytes.byteLength,
        httpMetadata: hit.options.httpMetadata || {},
        customMetadata: hit.options.customMetadata || {},
        async arrayBuffer() { return hit.bytes.buffer.slice(hit.bytes.byteOffset, hit.bytes.byteOffset + hit.bytes.byteLength); },
      };
    },
    async delete(keyOrKeys) {
      const keys = Array.isArray(keyOrKeys) ? keyOrKeys : [keyOrKeys];
      for (const k of keys) objects.delete(k);
    },
  };
}

function createMemoryD1() {
  const tables = new Map([
    ['docs_workspace_settings', []],
    ['docs_users', []],
    ['docs_folders', []],
    ['docs_pages', []],
    ['docs_page_revisions', []],
    ['docs_files', []],
    ['docs_otp_codes', []],
  ]);

  function exec(sql, bindings) {
    const q = sql.replace(/\s+/g, ' ').trim();
    if (q.startsWith('SELECT lifecycle_status FROM docs_workspace_settings')) {
      const row = tables.get('docs_workspace_settings').find(r => r.workspace_id === bindings[0]);
      return { results: row ? [{ lifecycle_status: row.lifecycle_status }] : [], meta: { changes: 0 } };
    }
    if (q.startsWith('SELECT workspace_id, workspace_slug, lifecycle_status, site_title FROM docs_workspace_settings')) {
      const row = tables.get('docs_workspace_settings').find(r => r.workspace_slug === bindings[0]);
      return { results: row ? [{ ...row }] : [], meta: { changes: 0 } };
    }
    if (q.startsWith('SELECT workspace_slug, site_title, lifecycle_status FROM docs_workspace_settings')) {
      const row = tables.get('docs_workspace_settings').find(r => r.workspace_id === bindings[0]);
      return { results: row ? [{ ...row }] : [], meta: { changes: 0 } };
    }
    if (q.startsWith('SELECT site_title, workspace_slug FROM docs_workspace_settings')) {
      const row = tables.get('docs_workspace_settings').find(r => r.workspace_id === bindings[0]);
      return { results: row ? [{ ...row }] : [], meta: { changes: 0 } };
    }
    if (q.startsWith('INSERT INTO docs_workspace_settings')) {
      const list = tables.get('docs_workspace_settings');
      const idx = list.findIndex(r => r.workspace_id === bindings[0]);
      const row = { workspace_id: bindings[0], workspace_slug: bindings[1] || '', lifecycle_status: bindings[2], site_title: 'IT Knowledge Base', updated_at: bindings[3] };
      if (idx >= 0) list[idx] = { ...list[idx], lifecycle_status: row.lifecycle_status, workspace_slug: row.workspace_slug || list[idx].workspace_slug };
      else list.push(row);
      return { results: [], meta: { changes: 1 } };
    }
    if (q.startsWith('INSERT INTO docs_pages')) {
      tables.get('docs_pages').push({
        workspace_id: bindings[0], id: bindings[1], folder_id: bindings[2], slug: bindings[3],
        title: bindings[4], summary: bindings[5], content_md: bindings[6], visibility: bindings[7],
        tags_json: bindings[8], asset_refs_json: bindings[9], status: bindings[10], version: 1,
        updated_by: bindings[11], created_at: bindings[12], updated_at: bindings[13],
      });
      return { results: [], meta: { changes: 1 } };
    }
    if (q.startsWith('INSERT INTO docs_page_revisions')) {
      tables.get('docs_page_revisions').push({
        workspace_id: bindings[0], id: bindings[1], page_id: bindings[2], version: 1,
        title: bindings[3], content_md: bindings[4], edited_by: bindings[5], created_at: bindings[6],
      });
      return { results: [], meta: { changes: 1 } };
    }
    if (q.startsWith('SELECT id FROM docs_pages WHERE workspace_id = ? AND slug = ?')) {
      const hit = tables.get('docs_pages').find(r => r.workspace_id === bindings[0] && r.slug === bindings[1]);
      return { results: hit ? [{ id: hit.id }] : [], meta: { changes: 0 } };
    }
    if (q.startsWith('SELECT * FROM docs_pages WHERE workspace_id = ? AND (id = ? OR slug = ?)')) {
      const ws = bindings[0];
      const key = bindings[1];
      const onlyPublic = q.includes("visibility = 'public'");
      const hit = tables.get('docs_pages').find(r =>
        r.workspace_id === ws
        && (r.id === key || r.slug === key)
        && (!onlyPublic || (r.visibility === 'public' && r.status === 'published')),
      );
      return { results: hit ? [{ ...hit }] : [], meta: { changes: 0 } };
    }
    if (q.startsWith('INSERT INTO docs_files')) {
      tables.get('docs_files').push({
        workspace_id: bindings[0], id: bindings[1], folder_id: bindings[2], page_id: bindings[3],
        title: bindings[4], description: bindings[5], category: bindings[6], file_name: bindings[7],
        mime_type: bindings[8], size_bytes: bindings[9], r2_key: bindings[10], sha256: bindings[11],
        tags_json: bindings[12], version: 1, download_count: 0, uploaded_by: bindings[13],
        created_at: bindings[14], updated_at: bindings[15],
      });
      return { results: [], meta: { changes: 1 } };
    }
    if (q.startsWith('SELECT COUNT(*) AS file_count')) {
      const wsRows = tables.get('docs_files').filter(r => r.workspace_id === bindings[0]);
      const totalBytes = wsRows.reduce((sum, r) => sum + Number(r.size_bytes || 0), 0);
      return { results: [{ file_count: wsRows.length, total_bytes: totalBytes }], meta: { changes: 0 } };
    }
    if (q.startsWith('SELECT r2_key FROM docs_files WHERE workspace_id = ?')) {
      return {
        results: tables.get('docs_files').filter(r => r.workspace_id === bindings[0]).map(r => ({ r2_key: r.r2_key })),
        meta: { changes: 0 },
      };
    }
    if (q.startsWith('SELECT id, r2_key FROM docs_files WHERE workspace_id = ? AND id = ?')) {
      const hit = tables.get('docs_files').find(r => r.workspace_id === bindings[0] && r.id === bindings[1]);
      return { results: hit ? [{ id: hit.id, r2_key: hit.r2_key }] : [], meta: { changes: 0 } };
    }
    if (q.startsWith('SELECT * FROM docs_files WHERE workspace_id = ? AND id = ?')) {
      const hit = tables.get('docs_files').find(r => r.workspace_id === bindings[0] && r.id === bindings[1]);
      return { results: hit ? [{ ...hit }] : [], meta: { changes: 0 } };
    }
    if (q.startsWith('SELECT * FROM docs_files WHERE workspace_id = ?')) {
      let rows = tables.get('docs_files').filter(r => r.workspace_id === bindings[0]);
      let idx = 1;
      if (q.includes('folder_id = ?')) { const val = bindings[idx++]; rows = rows.filter(r => r.folder_id === val); }
      if (q.includes('page_id = ?')) { const val = bindings[idx++]; rows = rows.filter(r => r.page_id === val); }
      if (q.includes('category = ?')) { const val = bindings[idx++]; rows = rows.filter(r => r.category === val); }
      if (q.includes('LIKE ?')) {
        const needle = String(bindings[idx] || '').replace(/%/g, '').toLowerCase();
        rows = rows.filter(r => `${r.title} ${r.description} ${r.file_name} ${r.tags_json}`.toLowerCase().includes(needle));
      }
      return { results: rows.map(r => ({ ...r })), meta: { changes: 0 } };
    }
    if (q.startsWith('UPDATE docs_files SET download_count = download_count + 1')) {
      const row = tables.get('docs_files').find(r => r.workspace_id === bindings[0] && r.id === bindings[1]);
      if (row) row.download_count += 1;
      return { results: [], meta: { changes: row ? 1 : 0 } };
    }
    if (q.startsWith('UPDATE docs_files SET folder_id = NULL')) {
      let changes = 0;
      for (const row of tables.get('docs_files')) {
        if (row.workspace_id === bindings[0] && row.folder_id === bindings[1]) { row.folder_id = null; changes += 1; }
      }
      return { results: [], meta: { changes } };
    }
    if (q.startsWith('UPDATE docs_files SET page_id = NULL')) {
      let changes = 0;
      for (const row of tables.get('docs_files')) {
        if (row.workspace_id === bindings[0] && row.page_id === bindings[1]) { row.page_id = null; changes += 1; }
      }
      return { results: [], meta: { changes } };
    }
    if (q.startsWith('UPDATE docs_files SET folder_id = ?, page_id = ?')) {
      const row = tables.get('docs_files').find(r => r.workspace_id === bindings[14] && r.id === bindings[15]);
      if (row) {
        Object.assign(row, {
          folder_id: bindings[0], page_id: bindings[1], title: bindings[2], description: bindings[3],
          category: bindings[4], file_name: bindings[5], mime_type: bindings[6], size_bytes: bindings[7],
          r2_key: bindings[8], sha256: bindings[9], tags_json: bindings[10], version: bindings[11],
          uploaded_by: bindings[12], updated_at: bindings[13],
        });
      }
      return { results: [], meta: { changes: row ? 1 : 0 } };
    }
    if (q.startsWith('DELETE FROM docs_files WHERE workspace_id = ? AND id = ?')) {
      const list = tables.get('docs_files');
      const kept = list.filter(r => !(r.workspace_id === bindings[0] && r.id === bindings[1]));
      tables.set('docs_files', kept);
      return { results: [], meta: { changes: list.length - kept.length } };
    }
    if (q.includes('FROM docs_pages WHERE workspace_id = ?') && q.includes('LIKE')) {
      const ws = bindings[0];
      const needle = String(bindings[1] || '').replace(/%/g, '').toLowerCase();
      const onlyPublic = q.includes("visibility = 'public'");
      const rows = tables.get('docs_pages').filter(r =>
        r.workspace_id === ws
        && (!onlyPublic || (r.visibility === 'public' && r.status === 'published'))
        && (`${r.title} ${r.summary} ${r.content_md} ${r.tags_json} ${r.asset_refs_json}`).toLowerCase().includes(needle),
      );
      return { results: rows.map(r => ({ ...r })), meta: { changes: 0 } };
    }
    if (q.includes('FROM docs_pages WHERE workspace_id = ?')) {
      const ws = bindings[0];
      const onlyPublic = q.includes("visibility = 'public'");
      return {
        results: tables.get('docs_pages').filter(r => r.workspace_id === ws && (!onlyPublic || (r.visibility === 'public' && r.status === 'published'))).map(r => ({ ...r })),
        meta: { changes: 0 },
      };
    }
    if (q.includes('FROM docs_folders WHERE workspace_id = ?')) {
      return { results: tables.get('docs_folders').filter(r => r.workspace_id === bindings[0]).map(r => ({ ...r })), meta: { changes: 0 } };
    }
    if (q.startsWith('SELECT id, created_at FROM docs_otp_codes WHERE workspace_id = ? AND email = ? AND created_at >= ?')) {
      const rows = tables.get('docs_otp_codes')
        .filter(r => r.workspace_id === bindings[0] && r.email === bindings[1] && Number(r.created_at) >= Number(bindings[2]))
        .sort((a, b) => Number(b.created_at) - Number(a.created_at));
      return { results: rows.map(r => ({ id: r.id, created_at: r.created_at })), meta: { changes: 0 } };
    }
    if (q.startsWith('UPDATE docs_otp_codes SET consumed_at = ? WHERE workspace_id = ? AND email = ? AND consumed_at IS NULL')) {
      let changes = 0;
      for (const r of tables.get('docs_otp_codes')) {
        if (r.workspace_id === bindings[1] && r.email === bindings[2] && r.consumed_at === null) { r.consumed_at = bindings[0]; changes += 1; }
      }
      return { results: [], meta: { changes } };
    }
    if (q.startsWith('INSERT INTO docs_otp_codes')) {
      tables.get('docs_otp_codes').push({
        workspace_id: bindings[0], id: bindings[1], email: bindings[2], code_hash: bindings[3],
        attempts: 0, expires_at: bindings[4], consumed_at: null, created_at: bindings[5],
      });
      return { results: [], meta: { changes: 1 } };
    }
    if (q.startsWith('SELECT * FROM docs_otp_codes WHERE workspace_id = ? AND email = ? AND consumed_at IS NULL')) {
      const rows = tables.get('docs_otp_codes')
        .filter(r => r.workspace_id === bindings[0] && r.email === bindings[1] && r.consumed_at === null)
        .sort((a, b) => Number(b.created_at) - Number(a.created_at));
      return { results: rows.length ? [{ ...rows[0] }] : [], meta: { changes: 0 } };
    }
    if (q.startsWith('UPDATE docs_otp_codes SET consumed_at = ? WHERE workspace_id = ? AND id = ?')) {
      const row = tables.get('docs_otp_codes').find(r => r.workspace_id === bindings[1] && r.id === bindings[2]);
      if (row) row.consumed_at = bindings[0];
      return { results: [], meta: { changes: row ? 1 : 0 } };
    }
    if (q.startsWith('UPDATE docs_otp_codes SET attempts = ?')) {
      const row = tables.get('docs_otp_codes').find(r => r.workspace_id === bindings[bindings.length - 2] && r.id === bindings[bindings.length - 1]);
      if (row) { row.attempts = bindings[0]; if (bindings.length === 4) row.consumed_at = bindings[1]; }
      return { results: [], meta: { changes: row ? 1 : 0 } };
    }
    const selectAll = q.match(/^SELECT \* FROM (\w+) WHERE workspace_id = \?$/);
    if (selectAll) {
      return { results: (tables.get(selectAll[1]) || []).filter(r => r.workspace_id === bindings[0]).map(r => ({ ...r })), meta: { changes: 0 } };
    }
    const deleteAll = q.match(/^DELETE FROM (\w+) WHERE workspace_id = \?$/);
    if (deleteAll) {
      const list = tables.get(deleteAll[1]) || [];
      const kept = list.filter(r => r.workspace_id !== bindings[0]);
      tables.set(deleteAll[1], kept);
      return { results: [], meta: { changes: list.length - kept.length } };
    }
    const genericInsert = q.match(/^INSERT INTO (\w+) \(([^)]+)\) VALUES/);
    if (genericInsert && tables.has(genericInsert[1])) {
      const cols = genericInsert[2].split(',').map(c => c.trim());
      tables.get(genericInsert[1]).push(Object.fromEntries(cols.map((c, i) => [c, bindings[i]])));
      return { results: [], meta: { changes: 1 } };
    }
    return { results: [], meta: { changes: 0 } };
  }

  return {
    prepare(sql) {
      let args = [];
      return {
        bind(...next) { args = next; return this; },
        async first() { return exec(sql, args).results[0] || null; },
        async all() { return exec(sql, args); },
        async run() { return exec(sql, args); },
        __exec: () => exec(sql, args),
      };
    },
    async batch(stmts) {
      return stmts.map(s => s.__exec());
    },
  };
}

function makeEnv(db, r2 = createMemoryR2()) {
  return {
    DB: db,
    DOCS_FILES: r2,
    ASSETS: { fetch: async () => new Response('docs asset') },
    DOCS_SESSION_SECRET: 'test-docs-secret-0123456789abcdef',
    PORTAL_SERVICE_TOKEN: 'docs-service-token',
    PLATFORM_SSO_SERVICE_TOKEN: 'docs-service-token',
  };
}

async function cookieFor(env, { workspaceId, workspaceSlug, workspaceRole }) {
  const token = await signSession({
    userId: 'u1', email: 'admin@cybersma.org', name: 'Admin',
    workspaceId, workspaceSlug, workspaceRole,
    role: mapWorkspaceRole(workspaceRole),
    exp: Math.floor(Date.now() / 1000) + 3600,
  }, env.DOCS_SESSION_SECRET);
  return buildSessionCookie(token).split(';')[0];
}

test('Docs separates public vs internal pages and serves cross-SaaS search API', async () => {
  const env = makeEnv(createMemoryD1());
  await setWorkspaceLifecycle(env.DB, 'ws_mkt', 'resume', 'mkt');
  const editorCookie = await cookieFor(env, { workspaceId: 'ws_mkt', workspaceSlug: 'mkt', workspaceRole: 'owner' });

  const pub = await handleRequest(new Request('https://docs-mkt.cybersma.org/api/pages', {
    method: 'POST',
    headers: { cookie: editorCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Hướng dẫn cài VPN', visibility: 'public', contentMd: '# VPN', assetRefs: ['FW-HCM-01'] }),
  }), env);
  assert.equal(pub.status, 201);

  const priv = await handleRequest(new Request('https://docs-mkt.cybersma.org/api/pages', {
    method: 'POST',
    headers: { cookie: editorCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Runbook khởi động lại Firewall', visibility: 'internal', contentMd: '# Secret SOP' }),
  }), env);
  assert.equal(priv.status, 201);

  // Anonymous visitor is strictly blocked (401 — internal-only Docs)
  const anonTree = await handleRequest(new Request('https://docs-mkt.cybersma.org/api/tree'), env);
  assert.equal(anonTree.status, 401);
  const anonSearch = await handleRequest(new Request('https://docs-mkt.cybersma.org/api/search?q=vpn'), env);
  assert.equal(anonSearch.status, 401);

  // Employee OTP flow via centralized PLATFORM_SERVICE (directory + mail)
  let capturedOtp = '';
  const platformEnv = {
    ...env,
    PLATFORM_SERVICE: {
      async fetch(req) {
        const u = new URL(req.url);
        if (u.pathname === '/api/internal/mail/status') {
          return new Response(JSON.stringify({ ok: true, configured: true, providers: ['m365_graph'] }), { status: 200 });
        }
        if (u.pathname === '/api/internal/it-asset/directory') {
          const q = (u.searchParams.get('q') || '').toLowerCase();
          const all = [
            { id: 'e1', employeeId: 'EMP01', username: 'anv', fullName: 'Nguyễn Văn A', email: 'a@company.com', department: 'MKT', status: 'ACTIVE' },
            { id: 'e2', employeeId: 'EMP02', username: 'old', fullName: 'Nghỉ việc', email: 'inactive@company.com', department: 'HR', status: 'INACTIVE' },
          ];
          return new Response(JSON.stringify({ ok: true, employees: all.filter(x => !q || x.email.includes(q)) }), { status: 200 });
        }
        if (u.pathname === '/api/internal/mail/send') {
          const body = JSON.parse(await req.text());
          assert.equal(body.product, 'docs');
          assert.equal(body.purpose, 'otp');
          capturedOtp = (String(body.subject).match(/\b(\d{6})\b/) || [])[1] || '';
          return new Response(JSON.stringify({ ok: true, provider: 'm365_graph' }), { status: 200 });
        }
        return new Response('not found', { status: 404 });
      },
    },
  };
  const ws = { workspaceId: 'ws_mkt', workspaceSlug: 'mkt', siteTitle: 'IT Knowledge Base' };
  assert.equal((await requestEmployeeOtp(platformEnv, ws, 'outsider@gmail.com')).status, 403);
  assert.equal((await requestEmployeeOtp(platformEnv, ws, 'inactive@company.com')).status, 403);
  const reqOtp = await requestEmployeeOtp(platformEnv, ws, 'a@company.com', { nowSec: 1_800_000_000 });
  assert.equal(reqOtp.ok, true);
  assert.match(capturedOtp, /^\d{6}$/);
  const verified = await verifyEmployeeOtp(platformEnv, ws, 'a@company.com', capturedOtp, { nowSec: 1_800_000_020 });
  assert.equal(verified.ok, true);
  const empCookie = verified.setCookie.split(';')[0];

  // Employee OTP session sees ONLY public+published page, CANNOT see internal runbook or files/editor APIs
  const empTree = await handleRequest(new Request('https://docs-mkt.cybersma.org/api/tree', { headers: { cookie: empCookie } }), platformEnv);
  assert.equal(empTree.status, 200);
  const empBody = await empTree.json();
  assert.equal(empBody.pages.length, 1);
  assert.equal(empBody.pages[0].visibility, 'public');
  assert.equal(empBody.canEdit, false);

  const empTryFiles = await handleRequest(new Request('https://docs-mkt.cybersma.org/api/files', { headers: { cookie: empCookie } }), platformEnv);
  assert.equal(empTryFiles.status, 401);
  const empTryCreate = await handleRequest(new Request('https://docs-mkt.cybersma.org/api/pages', {
    method: 'POST',
    headers: { cookie: empCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Should fail' }),
  }), platformEnv);
  assert.equal(empTryCreate.status, 401);

  // Authenticated agent sees BOTH pages
  const authTree = await handleRequest(new Request('https://docs-mkt.cybersma.org/api/tree', { headers: { cookie: editorCookie } }), env);
  assert.equal((await authTree.json()).pages.length, 2);

  // Desk cross-SaaS search endpoint (public vs all)
  const searchPub = await handleRequest(new Request('https://cybersma-docs.internal/api/integrations/portal/search?workspaceId=ws_mkt&q=vpn&visibility=public', {
    headers: { 'x-portal-service-token': 'docs-service-token' },
  }), env);
  assert.equal(searchPub.status, 200);
  const spBody = await searchPub.json();
  assert.equal(spBody.items.length, 1);
  assert.ok(spBody.items[0].url.startsWith('https://docs-mkt.cybersma.org/#page='));

  const searchAll = await handleRequest(new Request('https://cybersma-docs.internal/api/integrations/portal/search?workspaceId=ws_mkt&q=firewall&visibility=all', {
    headers: { 'x-portal-service-token': 'docs-service-token' },
  }), env);
  assert.equal((await searchAll.json()).items.length, 1);

  // Snapshot / destroy / restore
  const snap = await exportWorkspaceSnapshot(env.DB, 'ws_mkt');
  assert.equal(snap.counts.docs_pages, 2);
  const wiped = await destroyWorkspaceData(env.DB, 'ws_mkt');
  assert.ok(wiped.deletedRows >= 2);
  const restored = await restoreWorkspaceSnapshot(env.DB, 'ws_mkt', snap.snapshot);
  assert.equal(restored.restoredCounts.docs_pages, 2);
});

test('Internal forms & templates library enforces SSO, RBAC, versioning, safe download headers, and R2 cleanup', async () => {
  const db = createMemoryD1();
  const r2 = createMemoryR2();
  const env = makeEnv(db, r2);
  await setWorkspaceLifecycle(db, 'ws_a', 'resume', 'a');
  await setWorkspaceLifecycle(db, 'ws_b', 'resume', 'b');

  const editorA = await cookieFor(env, { workspaceId: 'ws_a', workspaceSlug: 'a', workspaceRole: 'owner' });
  const viewerA = await cookieFor(env, { workspaceId: 'ws_a', workspaceSlug: 'a', workspaceRole: 'viewer' });
  const editorB = await cookieFor(env, { workspaceId: 'ws_b', workspaceSlug: 'b', workspaceRole: 'owner' });

  // Health endpoint exposes matching release version
  const healthRes = await handleRequest(new Request('https://cybersma-docs.nguyenmanmkt.workers.dev/api/health'), env);
  assert.equal(healthRes.status, 200);
  const healthBody = await healthRes.json();
  assert.equal(healthBody.status, 'ok');
  assert.equal(healthBody.product, 'docs');
  assert.equal(healthBody.version, '0.2.0');

  // Anonymous access is strictly blocked (401)
  const anonList = await handleRequest(new Request('https://docs-a.cybersma.org/api/files'), env);
  assert.equal(anonList.status, 401);
  const anonDownload = await handleRequest(new Request('https://docs-a.cybersma.org/api/files/f1/download'), env);
  assert.equal(anonDownload.status, 401);

  // Create a page in ws_a to attach the template to
  const pageRes = await handleRequest(new Request('https://docs-a.cybersma.org/api/pages', {
    method: 'POST',
    headers: { cookie: editorA, 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Quy trình cấp laptop', visibility: 'internal', contentMd: '# Onboarding' }),
  }), env);
  assert.equal(pageRes.status, 201);
  const pageData = await pageRes.json();

  // Disallowed extensions (.exe, .html) return 400
  for (const badName of ['malware.exe', 'evil.html']) {
    const badForm = new FormData();
    badForm.append('file', new File(['bad'], badName, { type: 'application/octet-stream' }));
    const badRes = await handleRequest(new Request('https://docs-a.cybersma.org/api/files', {
      method: 'POST',
      headers: { cookie: editorA },
      body: badForm,
    }), env);
    assert.equal(badRes.status, 400);
  }

  // Editor uploads .docx template linked to page
  const form1 = new FormData();
  form1.append('file', new File(['docx-v1-content'], 'don-cap-laptop.docx', {
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  }));
  form1.append('title', 'Đơn đề nghị cấp laptop');
  form1.append('category', 'form');
  form1.append('pageId', pageData.id);
  form1.append('tags', 'hr, laptop');
  const uploadRes = await handleRequest(new Request('https://docs-a.cybersma.org/api/files', {
    method: 'POST',
    headers: { cookie: editorA },
    body: form1,
  }), env);
  assert.equal(uploadRes.status, 201);
  const { file: fileV1 } = await uploadRes.json();
  assert.equal(fileV1.version, 1);
  assert.equal(fileV1.category, 'form');
  assert.equal(fileV1.pageId, pageData.id);
  assert.deepEqual(fileV1.tags, ['hr', 'laptop']);
  assert.equal(r2.objects.size, 1);
  const v1R2Key = [...r2.objects.keys()][0];

  // Upload a file in ws_b to verify workspace isolation on destroy
  const formB = new FormData();
  formB.append('file', new File(['ws-b-file'], 'mau-b.pdf', { type: 'application/pdf' }));
  const uploadB = await handleRequest(new Request('https://docs-b.cybersma.org/api/files', {
    method: 'POST',
    headers: { cookie: editorB },
    body: formB,
  }), env);
  assert.equal(uploadB.status, 201);
  assert.equal(r2.objects.size, 2);

  // Page GET returns attachments for authenticated user
  const pageGet = await handleRequest(new Request(`https://docs-a.cybersma.org/api/pages/${pageData.slug}`, {
    headers: { cookie: editorA },
  }), env);
  assert.equal(pageGet.status, 200);
  const pageBody = await pageGet.json();
  assert.equal(pageBody.page.attachments.length, 1);
  assert.equal(pageBody.page.attachments[0].id, fileV1.id);

  // Viewer can list & download, receives 403 on upload/delete
  const viewerList = await handleRequest(new Request('https://docs-a.cybersma.org/api/files', {
    headers: { cookie: viewerA },
  }), env);
  assert.equal(viewerList.status, 200);
  assert.equal((await viewerList.json()).files.length, 1);

  const dlRes = await handleRequest(new Request(`https://docs-a.cybersma.org/api/files/${fileV1.id}/download`, {
    headers: { cookie: viewerA },
  }), env);
  assert.equal(dlRes.status, 200);
  assert.ok(dlRes.headers.get('content-disposition').startsWith('attachment;'));
  assert.equal(dlRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await dlRes.text(), 'docx-v1-content');

  // Verify downloadCount incremented
  const afterDl = await handleRequest(new Request('https://docs-a.cybersma.org/api/files', {
    headers: { cookie: viewerA },
  }), env);
  assert.equal((await afterDl.json()).files[0].downloadCount, 1);

  // Viewer cannot upload or delete
  const viewerUploadForm = new FormData();
  viewerUploadForm.append('file', new File(['x'], 'test.txt', { type: 'text/plain' }));
  const viewerUpload = await handleRequest(new Request('https://docs-a.cybersma.org/api/files', {
    method: 'POST',
    headers: { cookie: viewerA },
    body: viewerUploadForm,
  }), env);
  assert.equal(viewerUpload.status, 403);

  const viewerDel = await handleRequest(new Request(`https://docs-a.cybersma.org/api/files/${fileV1.id}`, {
    method: 'DELETE',
    headers: { cookie: viewerA },
  }), env);
  assert.equal(viewerDel.status, 403);

  // PUT with replacement file bumps version to 2 and removes old R2 key
  const form2 = new FormData();
  form2.append('file', new File(['docx-v2-content'], 'don-cap-laptop-v2.docx', {
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  }));
  form2.append('title', 'Đơn đề nghị cấp laptop (Mới)');
  const updateRes = await handleRequest(new Request(`https://docs-a.cybersma.org/api/files/${fileV1.id}`, {
    method: 'PUT',
    headers: { cookie: editorA },
    body: form2,
  }), env);
  assert.equal(updateRes.status, 200);
  const { file: fileV2 } = await updateRes.json();
  assert.equal(fileV2.version, 2);
  assert.equal(fileV2.title, 'Đơn đề nghị cấp laptop (Mới)');
  assert.equal(r2.objects.has(v1R2Key), false);
  assert.equal(r2.objects.size, 2);

  // destroyWorkspaceData deletes only ws_a rows and R2 objects, leaving ws_b intact
  const destroyed = await destroyWorkspaceData(db, 'ws_a', r2);
  assert.equal(destroyed.deletedFiles, 1);
  assert.equal(r2.objects.size, 1);
  const bFilesRes = await handleRequest(new Request('https://docs-b.cybersma.org/api/files', {
    headers: { cookie: editorB },
  }), env);
  assert.equal((await bFilesRes.json()).files.length, 1);
});

test('Dedicated docs-demo mode serves curated read-only content without touching D1 or R2', async () => {
  const throwingDb = {
    prepare() { throw new Error('Demo mode must not query D1'); },
    batch() { throw new Error('Demo mode must not batch D1'); },
  };
  const throwingR2 = {
    get() { throw new Error('Demo mode must not read R2'); },
    put() { throw new Error('Demo mode must not write R2'); },
    delete() { throw new Error('Demo mode must not delete R2'); },
  };
  const env = makeEnv(throwingDb, throwingR2);

  // Public info & auth/me return demoMode without requiring login
  const infoRes = await handleRequest(new Request('https://docs-demo.cybersma.org/api/public/info'), env);
  assert.equal(infoRes.status, 200);
  const info = await infoRes.json();
  assert.equal(info.demoMode, true);
  assert.equal(info.workspaceSlug, 'demo');

  const meRes = await handleRequest(new Request('https://docs-demo.cybersma.org/api/auth/me'), env);
  assert.equal(meRes.status, 200);
  const me = await meRes.json();
  assert.equal(me.authenticated, true);
  assert.equal(me.demoMode, true);
  assert.equal(me.canEdit, false);

  // Tree, search, page + attachments, revisions, files all work in memory
  const treeRes = await handleRequest(new Request('https://docs-demo.cybersma.org/api/tree'), env);
  assert.equal(treeRes.status, 200);
  const tree = await treeRes.json();
  assert.ok(tree.folders.length >= 4);
  assert.ok(tree.pages.length >= 6);

  const searchRes = await handleRequest(new Request('https://docs-demo.cybersma.org/api/search?q=firewall'), env);
  assert.equal(searchRes.status, 200);
  assert.equal((await searchRes.json()).items.length, 1);

  const pageRes = await handleRequest(new Request('https://docs-demo.cybersma.org/api/pages/quy-trinh-cap-phat-ban-giao-laptop'), env);
  assert.equal(pageRes.status, 200);
  const { page } = await pageRes.json();
  assert.ok(page.contentMd.includes('mermaid'));
  assert.ok(page.attachments.length >= 3);

  const revRes = await handleRequest(new Request('https://docs-demo.cybersma.org/api/pages/quy-trinh-cap-phat-ban-giao-laptop/revisions'), env);
  assert.equal(revRes.status, 200);
  assert.ok((await revRes.json()).revisions.length >= 2);

  const filesRes = await handleRequest(new Request('https://docs-demo.cybersma.org/api/files?category=form'), env);
  assert.equal(filesRes.status, 200);
  const { files } = await filesRes.json();
  assert.ok(files.length >= 2);

  // Download returns real sample content with safe headers
  const dlRes = await handleRequest(new Request(`https://docs-demo.cybersma.org${files[0].downloadUrl}`), env);
  assert.equal(dlRes.status, 200);
  assert.ok(dlRes.headers.get('content-disposition').startsWith('attachment;'));
  assert.equal(dlRes.headers.get('x-content-type-options'), 'nosniff');
  assert.ok((await dlRes.text()).length > 20);

  // SSO access route redirects cleanly back to demo home
  const ssoRes = await handleRequest(new Request('https://docs-demo.cybersma.org/__docs_access'), env);
  assert.equal(ssoRes.status, 302);
  assert.equal(ssoRes.headers.get('location'), 'https://docs-demo.cybersma.org/');

  // Mutations are strictly blocked (403 DEMO_READ_ONLY)
  for (const [method, urlPath] of [
    ['POST', '/api/pages'],
    ['PUT', '/api/pages/page-vpn'],
    ['DELETE', '/api/pages/page-vpn'],
    ['POST', '/api/folders'],
    ['POST', '/api/files'],
    ['POST', '/api/public/auth/otp/request'],
  ]) {
    const mutRes = await handleRequest(new Request(`https://docs-demo.cybersma.org${urlPath}`, { method }), env);
    assert.equal(mutRes.status, 403, `Expected 403 for ${method} ${urlPath}`);
    assert.equal((await mutRes.json()).errorCode, 'DEMO_READ_ONLY');
  }

  // Real tenant isolation remains intact (unauthenticated docs-mkt still returns 401)
  const mktRes = await handleRequest(new Request('https://docs-mkt.cybersma.org/api/files'), env);
  assert.equal(mktRes.status, 401);
});

test('sharedDocsUsage.isUnlimitedSaasLimits reads workspace flag from PLATFORM_SERVICE', async () => {
  const { sharedDocsUsage } = await import('../src/usage.js');
  const env = {
    PLATFORM_USAGE_STATUS_URL: 'https://cybersma.org/api/internal/usage/status',
    PORTAL_SERVICE_TOKEN: 'svc-tok',
    PLATFORM_SERVICE: {
      async fetch(req) {
        const wsId = new URL(req.url).searchParams.get('workspaceId');
        return new Response(JSON.stringify({ ok: true, status: 'normal', unlimitedSaasLimits: wsId === 'ws_docs_vip' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    },
  };
  assert.equal(await sharedDocsUsage.isUnlimitedSaasLimits(env, 'ws_docs_vip'), true);
  assert.equal(await sharedDocsUsage.isUnlimitedSaasLimits(env, 'ws_docs_std'), false);
});
