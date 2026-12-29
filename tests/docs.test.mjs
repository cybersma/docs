import test from 'node:test';
import assert from 'node:assert/strict';

import { mapWorkspaceRole } from '../src/auth.js';
import { buildSessionCookie, signSession } from '../src/crypto.js';
import { handleRequest } from '../src/index.js';
import { destroyWorkspaceData, exportWorkspaceSnapshot, restoreWorkspaceSnapshot, setWorkspaceLifecycle } from '../src/lifecycle.js';

function createMemoryD1() {
  const tables = new Map([
    ['docs_workspace_settings', []],
    ['docs_users', []],
    ['docs_folders', []],
    ['docs_pages', []],
    ['docs_page_revisions', []],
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

function makeEnv(db) {
  return {
    DB: db,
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

  // Anonymous visitor on docs-mkt sees ONLY public page
  const anonTree = await handleRequest(new Request('https://docs-mkt.cybersma.org/api/tree'), env);
  assert.equal(anonTree.status, 200);
  const anonBody = await anonTree.json();
  assert.equal(anonBody.pages.length, 1);
  assert.equal(anonBody.pages[0].visibility, 'public');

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
