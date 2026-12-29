const state = { me: null, folders: [], pages: [], currentPage: null, editingId: null };

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function toast(message) {
  const node = document.getElementById('toast');
  if (!node) return;
  node.textContent = message;
  node.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { node.hidden = true; }, 3200);
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers: options.body ? { 'content-type': 'application/json' } : undefined,
    ...options,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body;
}

function formatDate(unixSec) {
  if (!unixSec) return '';
  return new Date(Number(unixSec) * 1000).toLocaleString('vi-VN');
}

function appendInline(parent, text) {
  const regex = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\((https?:\/\/[^\s)]+)\))/g;
  let lastIndex = 0;
  let match;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parent.append(document.createTextNode(text.slice(lastIndex, match.index)));
    }
    const token = match[0];
    if (token.startsWith('`')) {
      parent.append(el('code', '', token.slice(1, -1)));
    } else if (token.startsWith('**')) {
      parent.append(el('strong', '', token.slice(2, -2)));
    } else if (token.startsWith('[')) {
      const labelEnd = token.indexOf('](');
      const label = token.slice(1, labelEnd);
      const href = match[2];
      const a = el('a', '', label);
      a.href = href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      parent.append(a);
    }
    lastIndex = match.index + token.length;
  }
  if (lastIndex < text.length) {
    parent.append(document.createTextNode(text.slice(lastIndex)));
  }
}

// XSS-safe Markdown renderer built strictly with DOM nodes.
function renderMarkdown(container, markdown) {
  container.replaceChildren();
  const lines = String(markdown || '').split(/\r?\n/);
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim().startsWith('```')) {
      const lang = line.trim().slice(3).trim().toLowerCase();
      const buf = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        buf.push(lines[i]);
        i += 1;
      }
      i += 1;
      if (lang === 'mermaid') {
        const box = el('div', 'mermaid-block');
        box.append(el('small', '', 'Mermaid Diagram'));
        const pre = el('pre');
        pre.append(el('code', '', buf.join('\n')));
        box.append(pre);
        container.append(box);
      } else {
        const pre = el('pre');
        pre.append(el('code', '', buf.join('\n')));
        container.append(pre);
      }
      continue;
    }
    if (/^###\s+/.test(line)) {
      const h = el('h3'); appendInline(h, line.replace(/^###\s+/, '')); container.append(h);
    } else if (/^##\s+/.test(line)) {
      const h = el('h2'); appendInline(h, line.replace(/^##\s+/, '')); container.append(h);
    } else if (/^#\s+/.test(line)) {
      const h = el('h1'); appendInline(h, line.replace(/^#\s+/, '')); container.append(h);
    } else if (/^>\s+/.test(line)) {
      const bq = el('blockquote'); appendInline(bq, line.replace(/^>\s+/, '')); container.append(bq);
    } else if (/^[-*]\s+/.test(line)) {
      const ul = el('ul');
      while (i < lines.length && /^[-*]\s+/.test(lines[i])) {
        const li = el('li'); appendInline(li, lines[i].replace(/^[-*]\s+/, '')); ul.append(li); i += 1;
      }
      container.append(ul);
      continue;
    } else if (line.trim() === '') {
      // skip blank line
    } else {
      const p = el('p'); appendInline(p, line); container.append(p);
    }
    i += 1;
  }
}

function showPanel(name) {
  document.getElementById('empty-state').hidden = name !== 'empty';
  document.getElementById('page-view').hidden = name !== 'page';
  document.getElementById('editor-view').hidden = name !== 'editor';
  document.getElementById('history-panel').hidden = name !== 'history';
}

function renderTree(filterPages = null) {
  const tree = document.getElementById('docs-tree');
  const pages = filterPages || state.pages;
  tree.replaceChildren();

  const makePageBtn = page => {
    const btn = el('button', `tree-item${state.currentPage?.id === page.id ? ' is-active' : ''}`);
    btn.type = 'button';
    btn.append(el('span', '', page.title));
    if (page.visibility === 'public') btn.append(el('span', 'badge public', 'Public'));
    else btn.append(el('span', 'badge internal', 'IT'));
    btn.addEventListener('click', () => openPage(page.slug));
    return btn;
  };

  if (filterPages) {
    if (!pages.length) { tree.append(el('p', 'muted', 'Không tìm thấy tài liệu phù hợp.')); return; }
    pages.forEach(p => tree.append(makePageBtn(p)));
    return;
  }

  for (const folder of state.folders) {
    const section = el('div', 'tree-folder');
    const head = el('div', 'tree-folder-head');
    head.append(el('span', '', folder.name));
    if (state.me?.canEdit) {
      const del = el('button', 'btn-ghost btn-sm', '×');
      del.title = 'Xóa thư mục';
      del.addEventListener('click', async () => {
        await api(`/api/folders/${encodeURIComponent(folder.id)}`, { method: 'DELETE' });
        await loadTree();
      });
      head.append(del);
    }
    section.append(head);
    const items = pages.filter(p => p.folderId === folder.id);
    if (!items.length) section.append(el('small', 'muted', '  (Trống)'));
    else items.forEach(p => section.append(makePageBtn(p)));
    tree.append(section);
  }

  const rootPages = pages.filter(p => !p.folderId);
  if (rootPages.length) {
    const section = el('div', 'tree-folder');
    section.append(el('div', 'tree-folder-head', 'Tài liệu'));
    rootPages.forEach(p => section.append(makePageBtn(p)));
    tree.append(section);
  }

  if (!state.folders.length && !pages.length) {
    tree.append(el('p', 'muted', state.me?.canEdit ? 'Chưa có tài liệu nào. Bấm "+ Trang mới" để bắt đầu.' : 'Chưa có tài liệu công khai.'));
  }

  // Highlights on empty state
  const grid = document.getElementById('public-highlights');
  grid.replaceChildren(...state.pages.slice(0, 6).map(page => {
    const card = el('button', 'doc-card');
    card.type = 'button';
    card.append(el('strong', '', page.title), el('small', '', page.summary || (page.visibility === 'public' ? 'Hướng dẫn công khai' : 'Tài liệu nội bộ IT')));
    card.addEventListener('click', () => openPage(page.slug));
    return card;
  }));

  // Update folder select in editor
  const select = document.getElementById('folder-select');
  select.replaceChildren(new Option('Không thuộc thư mục', ''));
  for (const folder of state.folders) select.append(new Option(folder.name, folder.id));
}

async function loadTree() {
  try {
    const data = await api('/api/tree');
    document.getElementById('site-title').textContent = data.siteTitle || 'IT Knowledge Base';
    if (data.workspaceSlug) document.getElementById('workspace-badge').textContent = `docs-${data.workspaceSlug}.cybersma.org`;
    state.folders = data.folders || [];
    state.pages = data.pages || [];
    renderTree();
  } catch (err) {
    toast(err.message);
  }
}

async function openPage(slugOrId) {
  try {
    const { page } = await api(`/api/pages/${encodeURIComponent(slugOrId)}`);
    state.currentPage = page;
    window.history.replaceState(null, '', `#page=${encodeURIComponent(page.slug)}`);
    document.getElementById('page-title').textContent = page.title;
    document.getElementById('page-summary').textContent = page.summary || '';
    document.getElementById('page-meta').textContent = `Phiên bản v${page.version} · Cập nhật ${formatDate(page.updatedAt)}${page.updatedBy ? ` bởi ${page.updatedBy}` : ''}`;

    const badges = document.getElementById('page-badges');
    badges.replaceChildren(
      el('span', `badge ${page.visibility}`, page.visibility === 'public' ? 'Công khai' : 'Nội bộ IT'),
      ...(page.status === 'draft' ? [el('span', 'badge draft', 'Nháp')] : []),
      ...(page.tags || []).map(tag => el('span', 'badge', `#${tag}`)),
    );

    const refs = document.getElementById('page-refs');
    if ((page.assetRefs || []).length) {
      refs.hidden = false;
      refs.replaceChildren(el('strong', '', 'Tham chiếu IT Asset:'), ...(page.assetRefs || []).map(ref => el('span', 'badge asset', ref)));
    } else {
      refs.hidden = true;
    }

    renderMarkdown(document.getElementById('page-body'), page.contentMd);
    document.getElementById('page-actions').hidden = !state.me?.canEdit;
    showPanel('page');
    renderTree();
  } catch (err) {
    toast(err.message);
  }
}

function openEditor(page = null) {
  state.editingId = page?.id || null;
  const form = document.getElementById('page-form');
  document.getElementById('editor-heading').textContent = page ? `Sửa: ${page.title}` : 'Tạo tài liệu mới';
  form.title.value = page?.title || '';
  form.summary.value = page?.summary || '';
  form.folderId.value = page?.folderId || '';
  form.visibility.value = page?.visibility || 'public';
  form.status.value = page?.status || 'published';
  form.tags.value = (page?.tags || []).join(', ');
  form.assetRefs.value = (page?.assetRefs || []).join(', ');
  form.contentMd.value = page?.contentMd || '';
  showPanel('editor');
}

function splitCsv(val) {
  return String(val || '').split(',').map(x => x.trim()).filter(Boolean);
}

async function savePage() {
  const form = document.getElementById('page-form');
  const payload = {
    title: form.title.value.trim(),
    summary: form.summary.value.trim(),
    folderId: form.folderId.value || null,
    visibility: form.visibility.value,
    status: form.status.value,
    tags: splitCsv(form.tags.value),
    assetRefs: splitCsv(form.assetRefs.value),
    contentMd: form.contentMd.value,
  };
  if (!payload.title) { toast('Vui lòng nhập tiêu đề tài liệu.'); return; }
  try {
    const res = state.editingId
      ? await api(`/api/pages/${encodeURIComponent(state.editingId)}`, { method: 'PUT', body: JSON.stringify(payload) })
      : await api('/api/pages', { method: 'POST', body: JSON.stringify(payload) });
    toast('Đã lưu tài liệu.');
    await loadTree();
    await openPage(res.slug || res.id);
  } catch (err) {
    toast(err.message);
  }
}

async function openHistory() {
  if (!state.currentPage) return;
  try {
    const { revisions } = await api(`/api/pages/${encodeURIComponent(state.currentPage.id)}/revisions`);
    const list = document.getElementById('history-list');
    list.replaceChildren(...revisions.map(rev => {
      const row = el('div', 'list-row');
      const info = el('div');
      info.append(el('strong', '', `v${rev.version} · ${rev.title}`), el('div', 'muted', `${formatDate(rev.created_at)} · ${rev.edited_by || 'System'}`));
      const restore = el('button', 'btn-ghost btn-sm', 'Khôi phục');
      restore.addEventListener('click', async () => {
        await api(`/api/pages/${encodeURIComponent(state.currentPage.id)}/revisions/${encodeURIComponent(rev.id)}/restore`, { method: 'POST' });
        toast(`Đã khôi phục về v${rev.version}.`);
        await loadTree();
        await openPage(state.currentPage.slug);
      });
      row.append(info, restore);
      return row;
    }));
    showPanel('history');
  } catch (err) {
    toast(err.message);
  }
}

function bindEvents() {
  let searchTimer;
  document.getElementById('search-input').addEventListener('input', event => {
    clearTimeout(searchTimer);
    const q = event.target.value.trim();
    if (!q) { renderTree(); return; }
    searchTimer = setTimeout(async () => {
      const { items } = await api(`/api/search?q=${encodeURIComponent(q)}`);
      renderTree(items);
    }, 200);
  });
  document.getElementById('new-page-btn').addEventListener('click', () => openEditor(null));
  document.getElementById('edit-page-btn').addEventListener('click', () => openEditor(state.currentPage));
  document.getElementById('cancel-edit-btn').addEventListener('click', () => showPanel(state.currentPage ? 'page' : 'empty'));
  document.getElementById('save-page-btn').addEventListener('click', savePage);
  document.getElementById('delete-page-btn').addEventListener('click', async () => {
    if (!state.currentPage || !window.confirm(`Xóa tài liệu "${state.currentPage.title}"?`)) return;
    await api(`/api/pages/${encodeURIComponent(state.currentPage.id)}`, { method: 'DELETE' });
    state.currentPage = null;
    toast('Đã xóa tài liệu.');
    await loadTree();
    showPanel('empty');
  });
  document.getElementById('history-btn').addEventListener('click', openHistory);
  document.getElementById('close-history-btn').addEventListener('click', () => showPanel('page'));
  document.getElementById('new-folder-btn').addEventListener('click', () => document.getElementById('folder-dialog').showModal());
  document.getElementById('cancel-folder-btn').addEventListener('click', () => document.getElementById('folder-dialog').close());
  document.getElementById('folder-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    try {
      await api('/api/folders', { method: 'POST', body: JSON.stringify({ name: form.name.value, visibility: form.visibility.value }) });
      form.reset();
      document.getElementById('folder-dialog').close();
      await loadTree();
      toast('Đã tạo thư mục.');
    } catch (err) {
      toast(err.message);
    }
  });
  document.getElementById('logout-btn').addEventListener('click', async () => {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
    window.location.reload();
  });
}

(async function init() {
  bindEvents();
  try {
    state.me = await api('/api/auth/me');
  } catch {
    state.me = { authenticated: false, canEdit: false };
  }
  if (state.me?.authenticated) {
    document.getElementById('auth-guest').hidden = true;
    document.getElementById('auth-user').hidden = false;
    document.getElementById('user-name').textContent = state.me.name || state.me.email;
    document.getElementById('user-role').textContent = state.me.role;
    document.getElementById('editor-actions').hidden = !state.me.canEdit;
  }
  await loadTree();
  const hashMatch = /#page=([^&]+)/.exec(window.location.hash || '');
  if (hashMatch) await openPage(decodeURIComponent(hashMatch[1]));
})();
