const state = {
  me: null,
  employee: null,
  demoMode: false,
  mailConfigured: true,
  otpEmail: '',
  otpCooldownTimer: null,
  otpCooldownLeft: 0,
  folders: [],
  pages: [],
  files: [],
  currentPage: null,
  editingId: null,
  editingFileId: null,
  activePanel: 'empty',
};

const CATEGORY_LABELS = {
  form: 'Biểu mẫu',
  template: 'File mẫu',
  policy: 'Quy định',
  script: 'Script / Config',
  other: 'Khác',
};

function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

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

// In-app accessible confirmation dialog (never use window.confirm/alert/prompt)
function showConfirmDialog({ title = 'Xác nhận thao tác', message = '', confirmLabel = 'Xác nhận', cancelLabel = 'Hủy', danger = true } = {}) {
  return new Promise(resolve => {
    const dialog = document.getElementById('confirm-dialog');
    const titleEl = document.getElementById('confirm-title');
    const msgEl = document.getElementById('confirm-message');
    const cancelBtn = document.getElementById('confirm-cancel-btn');
    const okBtn = document.getElementById('confirm-ok-btn');
    if (!dialog || !titleEl || !msgEl || !cancelBtn || !okBtn) {
      resolve(false);
      return;
    }

    titleEl.textContent = title;
    msgEl.textContent = message;
    cancelBtn.textContent = cancelLabel;
    okBtn.textContent = confirmLabel;
    okBtn.className = danger ? 'btn-danger' : 'btn-primary';

    const cleanup = result => {
      cancelBtn.removeEventListener('click', onCancel);
      okBtn.removeEventListener('click', onOk);
      dialog.removeEventListener('cancel', onCancel);
      if (dialog.open) dialog.close();
      resolve(result);
    };
    const onCancel = ev => {
      if (ev?.preventDefault) ev.preventDefault();
      cleanup(false);
    };
    const onOk = () => cleanup(true);

    cancelBtn.addEventListener('click', onCancel);
    okBtn.addEventListener('click', onOk);
    dialog.addEventListener('cancel', onCancel);
    dialog.showModal();
    cancelBtn.focus();
  });
}

async function api(path, options = {}) {
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  const headers = options.headers || (options.body && !isFormData ? { 'content-type': 'application/json' } : undefined);
  const res = await fetch(path, {
    credentials: 'same-origin',
    ...options,
    headers,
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
  state.activePanel = name;
  const shell = document.querySelector('.docs-shell');
  if (shell) shell.classList.toggle('is-auth-gate', name === 'otp');
  const otpGate = document.getElementById('otp-gate');
  if (otpGate) otpGate.hidden = name !== 'otp';
  document.getElementById('empty-state').hidden = name !== 'empty';
  document.getElementById('page-view').hidden = name !== 'page';
  document.getElementById('files-view').hidden = name !== 'files';
  document.getElementById('editor-view').hidden = name !== 'editor';
  document.getElementById('history-panel').hidden = name !== 'history';
  const filesBtn = document.getElementById('files-nav-btn');
  if (filesBtn) filesBtn.classList.toggle('is-active', name === 'files');
}

function startOtpCooldown(seconds = 60) {
  clearInterval(state.otpCooldownTimer);
  state.otpCooldownLeft = Math.max(0, Number(seconds || 0));
  const btn = document.getElementById('otp-resend-btn');
  const paint = () => {
    if (!btn) return;
    if (state.otpCooldownLeft > 0) {
      btn.disabled = true;
      btn.textContent = `Gửi lại (${state.otpCooldownLeft}s)`;
    } else {
      btn.disabled = false;
      btn.textContent = 'Gửi lại mã';
      clearInterval(state.otpCooldownTimer);
    }
  };
  paint();
  if (state.otpCooldownLeft > 0) {
    state.otpCooldownTimer = setInterval(() => {
      state.otpCooldownLeft -= 1;
      paint();
    }, 1000);
  }
}

async function doRequestOtp(email) {
  const btn = document.getElementById('otp-request-btn');
  const resendBtn = document.getElementById('otp-resend-btn');
  btn.disabled = true;
  resendBtn.disabled = true;
  try {
    const res = await api('/api/public/auth/otp/request', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
    state.otpEmail = email;
    document.getElementById('otp-request-form').hidden = true;
    document.getElementById('otp-verify-form').hidden = false;
    document.getElementById('otp-sent-info').textContent = `Đã gửi mã OTP 6 số tới ${res.email || email}. Hiệu lực ${Math.round((res.expiresInSeconds || 600) / 60)} phút.`;
    document.getElementById('otp-code-input').value = '';
    document.getElementById('otp-code-input').focus();
    startOtpCooldown(res.cooldownSeconds || 60);
    toast('Đã gửi mã OTP vào email công ty.');
  } catch (err) {
    toast(err.message);
  } finally {
    btn.disabled = false;
    if (state.otpCooldownLeft <= 0) resendBtn.disabled = false;
  }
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

  // Update folder & page selects in file upload dialog
  const fileFolderSelect = document.getElementById('file-folder-select');
  if (fileFolderSelect) {
    fileFolderSelect.replaceChildren(new Option('Không thuộc thư mục', ''));
    for (const folder of state.folders) fileFolderSelect.append(new Option(folder.name, folder.id));
  }
  const filePageSelect = document.getElementById('file-page-select');
  if (filePageSelect) {
    filePageSelect.replaceChildren(new Option('Không đính kèm SOP', ''));
    for (const page of state.pages) filePageSelect.append(new Option(page.title, page.id));
  }
}

function createFileRow(file, { showPageLink = true } = {}) {
  const row = el('div', 'file-row');
  const main = el('div', 'file-row-main');
  const titleLine = el('div', 'file-title-line');
  titleLine.append(
    el('strong', '', file.title),
    el('span', `badge cat-${file.category || 'other'}`, CATEGORY_LABELS[file.category] || 'Khác'),
    el('span', 'badge', `v${file.version || 1}`),
  );
  main.append(titleLine);

  if (file.description) {
    main.append(el('div', 'muted', file.description));
  }

  const meta = el('div', 'file-meta');
  meta.append(
    el('code', '', file.fileName),
    document.createTextNode(`· ${formatBytes(file.sizeBytes)} · ${file.downloadCount || 0} lượt tải`),
  );
  if (file.updatedAt) {
    meta.append(document.createTextNode(`· ${formatDate(file.updatedAt)}`));
  }
  if (showPageLink && file.pageId) {
    const linkedPage = state.pages.find(p => p.id === file.pageId);
    if (linkedPage) {
      meta.append(document.createTextNode('· SOP:'));
      const linkBtn = el('button', 'file-link-btn', linkedPage.title);
      linkBtn.type = 'button';
      linkBtn.addEventListener('click', () => openPage(linkedPage.slug));
      meta.append(linkBtn);
    }
  }
  main.append(meta);

  if ((file.tags || []).length) {
    const tagsBar = el('div', 'badges');
    file.tags.forEach(tag => tagsBar.append(el('span', 'badge', `#${tag}`)));
    main.append(tagsBar);
  }

  const actions = el('div', 'row-actions');
  const dl = el('a', 'btn-primary btn-sm', 'Tải xuống');
  dl.href = file.downloadUrl || `/api/files/${encodeURIComponent(file.id)}/download`;
  dl.setAttribute('download', file.fileName || '');
  dl.addEventListener('click', () => {
    setTimeout(() => {
      if (state.activePanel === 'files') loadFiles();
      else if (state.activePanel === 'page' && state.currentPage) openPage(state.currentPage.slug);
    }, 800);
  });
  actions.append(dl);

  if (state.me?.canEdit) {
    const editBtn = el('button', 'btn-ghost btn-sm', 'Cập nhật');
    editBtn.type = 'button';
    editBtn.addEventListener('click', () => openFileDialog({ file }));
    const delBtn = el('button', 'btn-danger btn-sm', 'Xóa');
    delBtn.type = 'button';
    delBtn.addEventListener('click', async () => {
      const confirmed = await showConfirmDialog({
        title: 'Xóa file mẫu?',
        message: `File mẫu "${file.title}" sẽ bị xóa khỏi kho tài liệu và không thể khôi phục.`,
        confirmLabel: 'Xóa file',
        cancelLabel: 'Hủy',
        danger: true,
      });
      if (!confirmed) return;
      try {
        await api(`/api/files/${encodeURIComponent(file.id)}`, { method: 'DELETE' });
        toast('Đã xóa file mẫu.');
        await loadFiles();
        if (state.activePanel === 'page' && state.currentPage) await openPage(state.currentPage.slug);
      } catch (err) {
        toast(err.message);
      }
    });
    actions.append(editBtn, delBtn);
  }

  row.append(main, actions);
  return row;
}

function renderPageAttachments(attachments = []) {
  const section = document.getElementById('page-attachments');
  const list = document.getElementById('page-attachments-list');
  const attachBtn = document.getElementById('attach-file-btn');
  if (!section || !list) return;
  if (!state.me?.authenticated) {
    section.hidden = true;
    return;
  }
  const canEdit = Boolean(state.me?.canEdit);
  if (attachBtn) attachBtn.hidden = !canEdit;
  if (!attachments.length && !canEdit) {
    section.hidden = true;
    return;
  }
  section.hidden = false;
  if (!attachments.length) {
    list.replaceChildren(el('p', 'muted', 'Chưa có biểu mẫu hoặc file mẫu nào đính kèm trang này.'));
    return;
  }
  list.replaceChildren(...attachments.map(file => createFileRow(file, { showPageLink: false })));
}

function renderFilesList() {
  const list = document.getElementById('files-list');
  if (!list) return;
  if (!state.files.length) {
    list.replaceChildren(el('p', 'muted', state.me?.canEdit ? 'Chưa có biểu mẫu/file mẫu phù hợp. Bấm "+ Tải file mẫu lên" để thêm.' : 'Chưa có biểu mẫu/file mẫu phù hợp.'));
    return;
  }
  list.replaceChildren(...state.files.map(file => createFileRow(file, { showPageLink: true })));
}

async function loadFiles() {
  if (!state.me?.authenticated) return;
  const q = (document.getElementById('files-search-input')?.value || '').trim();
  const category = document.getElementById('files-category-filter')?.value || '';
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (category) params.set('category', category);
  try {
    const queryStr = params.toString();
    const { files } = await api(`/api/files${queryStr ? `?${queryStr}` : ''}`);
    state.files = files || [];
    if (!q && !category) {
      const badge = document.getElementById('files-count-badge');
      if (badge) badge.textContent = String(state.files.length);
    }
    renderFilesList();
  } catch (err) {
    toast(err.message);
  }
}

function openFileDialog({ file = null, pageId = null } = {}) {
  state.editingFileId = file?.id || null;
  const form = document.getElementById('file-form');
  form.reset();
  document.getElementById('file-dialog-heading').textContent = file ? `Cập nhật: ${file.title}` : 'Tải file mẫu lên';
  document.getElementById('file-dialog-hint').textContent = file
    ? 'Để trống ô chọn file nếu chỉ sửa thông tin. Chọn file mới sẽ tăng phiên bản lên v' + (Number(file.version || 1) + 1) + '.'
    : 'Tối đa 20 MB. Hỗ trợ PDF, Office, CSV, TXT, MD, ZIP, YAML, JSON, script (.sh, .ps1, .bat), ảnh...';
  document.getElementById('submit-file-btn').textContent = file ? 'Lưu thay đổi' : 'Tải lên';
  form.title.value = file?.title || '';
  form.description.value = file?.description || '';
  form.category.value = file?.category || 'form';
  form.folderId.value = file?.folderId || '';
  form.pageId.value = file?.pageId || pageId || '';
  form.tags.value = (file?.tags || []).join(', ');
  document.getElementById('file-input').required = !file;
  document.getElementById('file-dialog').showModal();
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
    renderPageAttachments(page.attachments || []);
    const pageActions = document.getElementById('page-actions');
    const canEdit = Boolean(state.me?.canEdit);
    pageActions.hidden = !canEdit && !state.demoMode;
    document.getElementById('edit-page-btn').hidden = !canEdit;
    document.getElementById('delete-page-btn').hidden = !canEdit;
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
  form.visibility.value = page?.visibility || 'internal';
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
      row.append(info);
      if (state.me?.canEdit) {
        const restore = el('button', 'btn-ghost btn-sm', 'Khôi phục');
        restore.addEventListener('click', async () => {
          await api(`/api/pages/${encodeURIComponent(state.currentPage.id)}/revisions/${encodeURIComponent(rev.id)}/restore`, { method: 'POST' });
          toast(`Đã khôi phục về v${rev.version}.`);
          await loadTree();
          await openPage(state.currentPage.slug);
        });
        row.append(restore);
      }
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
    if (!state.currentPage) return;
    const confirmed = await showConfirmDialog({
      title: 'Xóa tài liệu?',
      message: `Tài liệu "${state.currentPage.title}" sẽ bị xóa vĩnh viễn và không thể khôi phục.`,
      confirmLabel: 'Xóa tài liệu',
      cancelLabel: 'Hủy',
      danger: true,
    });
    if (!confirmed) return;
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
  document.getElementById('files-nav-btn').addEventListener('click', async () => {
    window.history.replaceState(null, '', '#files');
    showPanel('files');
    await loadFiles();
  });
  let filesSearchTimer;
  document.getElementById('files-search-input').addEventListener('input', () => {
    clearTimeout(filesSearchTimer);
    filesSearchTimer = setTimeout(loadFiles, 200);
  });
  document.getElementById('files-category-filter').addEventListener('change', loadFiles);
  document.getElementById('upload-file-btn').addEventListener('click', () => openFileDialog({}));
  document.getElementById('attach-file-btn').addEventListener('click', () => openFileDialog({ pageId: state.currentPage?.id || null }));
  document.getElementById('cancel-file-btn').addEventListener('click', () => document.getElementById('file-dialog').close());
  document.getElementById('file-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const fileInput = document.getElementById('file-input');
    const selectedFile = fileInput.files?.[0] || null;
    if (!state.editingFileId && !selectedFile) {
      toast('Vui lòng chọn file mẫu để tải lên.');
      return;
    }
    const fd = new FormData();
    if (selectedFile) fd.append('file', selectedFile);
    fd.append('title', form.title.value.trim());
    fd.append('description', form.description.value.trim());
    fd.append('category', form.category.value);
    fd.append('folderId', form.folderId.value);
    fd.append('pageId', form.pageId.value);
    fd.append('tags', form.tags.value.trim());

    try {
      if (state.editingFileId) {
        await api(`/api/files/${encodeURIComponent(state.editingFileId)}`, { method: 'PUT', body: fd });
        toast('Đã cập nhật file mẫu.');
      } else {
        await api('/api/files', { method: 'POST', body: fd });
        toast('Đã tải file mẫu lên.');
      }
      document.getElementById('file-dialog').close();
      form.reset();
      await loadFiles();
      if (state.activePanel === 'page' && state.currentPage) await openPage(state.currentPage.slug);
    } catch (err) {
      toast(err.message);
    }
  });
  document.getElementById('otp-request-form')?.addEventListener('submit', event => {
    event.preventDefault();
    const email = document.getElementById('otp-email-input').value.trim().toLowerCase();
    if (email) doRequestOtp(email);
  });
  document.getElementById('otp-resend-btn')?.addEventListener('click', () => {
    if (state.otpEmail && state.otpCooldownLeft <= 0) doRequestOtp(state.otpEmail);
  });
  document.getElementById('otp-change-email-btn')?.addEventListener('click', () => {
    clearInterval(state.otpCooldownTimer);
    state.otpCooldownLeft = 0;
    document.getElementById('otp-verify-form').hidden = true;
    document.getElementById('otp-request-form').hidden = false;
    document.getElementById('otp-email-input').focus();
  });
  document.getElementById('otp-verify-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    const code = document.getElementById('otp-code-input').value.trim();
    const btn = document.getElementById('otp-verify-btn');
    btn.disabled = true;
    try {
      const res = await api('/api/public/auth/otp/verify', {
        method: 'POST',
        body: JSON.stringify({ email: state.otpEmail, code }),
      });
      state.employee = res.employee;
      clearInterval(state.otpCooldownTimer);
      toast(`Xin chào ${res.employee.fullName}!`);
      window.location.reload();
    } catch (err) {
      toast(err.message);
    } finally {
      btn.disabled = false;
    }
  });
  document.getElementById('emp-logout-btn')?.addEventListener('click', async () => {
    await fetch('/api/public/auth/logout', { method: 'POST', credentials: 'same-origin' });
    window.location.reload();
  });
  document.getElementById('logout-btn').addEventListener('click', async () => {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
    window.location.reload();
  });
}

(async function init() {
  bindEvents();
  try {
    const info = await api('/api/public/info');
    if (info.siteTitle) {
      document.getElementById('site-title').textContent = info.siteTitle;
      const otpSiteTitle = document.getElementById('otp-site-title');
      if (otpSiteTitle) otpSiteTitle.textContent = info.siteTitle;
    }
    if (info.workspaceSlug) {
      const badgeText = `docs-${info.workspaceSlug}.cybersma.org`;
      document.getElementById('workspace-badge').textContent = badgeText;
      const otpWorkspaceBadge = document.getElementById('otp-workspace-badge');
      if (otpWorkspaceBadge) otpWorkspaceBadge.textContent = badgeText;
    }
    state.mailConfigured = info.mailConfigured !== false;
  } catch { /* ignore when not yet provisioned */ }

  try {
    state.me = await api('/api/auth/me');
  } catch {
    state.me = { authenticated: false, canEdit: false };
  }
  if (state.me?.authenticated) {
    state.demoMode = Boolean(state.me.demoMode);
    if (state.demoMode) {
      document.getElementById('demo-banner').hidden = false;
      document.body.classList.add('has-demo-banner');
      document.getElementById('logout-btn').hidden = true;
      document.getElementById('demo-portal-link').hidden = false;
      document.getElementById('site-title').textContent = 'IT Knowledge Base (Demo)';
      document.getElementById('workspace-badge').textContent = 'docs-demo.cybersma.org';
    }
    document.getElementById('auth-employee').hidden = true;
    document.getElementById('auth-user').hidden = false;
    document.getElementById('user-name').textContent = state.me.name || state.me.email;
    document.getElementById('user-role').textContent = state.me.role;
    document.getElementById('editor-actions').hidden = !state.me.canEdit;
    document.getElementById('files-nav-btn').hidden = false;
    document.getElementById('upload-file-btn').hidden = !state.me.canEdit;
    showPanel('empty');
    await loadTree();
    await loadFiles();
    const hash = window.location.hash || '';
    if (hash === '#files') {
      showPanel('files');
    } else {
      const hashMatch = /#page=([^&]+)/.exec(hash);
      if (hashMatch) {
        await openPage(decodeURIComponent(hashMatch[1]));
      } else if (state.demoMode && state.pages.length) {
        const featured = state.pages.find(p => p.slug === 'quy-trinh-cap-phat-ban-giao-laptop') || state.pages[0];
        await openPage(featured.slug);
      }
    }
    return;
  }

  try {
    const empMe = await api('/api/public/auth/me');
    state.employee = empMe?.authenticated ? empMe.employee : null;
  } catch {
    state.employee = null;
  }

  if (state.employee) {
    document.getElementById('auth-employee').hidden = false;
    document.getElementById('emp-name').textContent = state.employee.fullName || state.employee.email;
    document.getElementById('emp-dept').textContent = state.employee.department
      ? `${state.employee.department} · OTP nội bộ`
      : 'Đã xác thực IT Asset';
    showPanel('empty');
    await loadTree();
    const hashMatch = /#page=([^&]+)/.exec(window.location.hash || '');
    if (hashMatch) await openPage(decodeURIComponent(hashMatch[1]));
    return;
  }

  // Unauthenticated: strictly show internal OTP login gate.
  document.getElementById('search-input').disabled = true;
  document.getElementById('otp-mail-warning').hidden = Boolean(state.mailConfigured);
  showPanel('otp');
})();
