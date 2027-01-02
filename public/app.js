const COLLAPSED_STORAGE_KEY = 'cybersma_docs_collapsed_folders';
function loadCollapsedFolders() {
  try {
    const raw = JSON.parse(localStorage.getItem(COLLAPSED_STORAGE_KEY) || '[]');
    return new Set(Array.isArray(raw) ? raw : []);
  } catch {
    return new Set();
  }
}
function saveCollapsedFolders(set) {
  try {
    localStorage.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify([...set]));
  } catch { /* ignore storage errors */ }
}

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
  collapsedFolders: loadCollapsedFolders(),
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
function slugifyHeading(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'section';
}

function parseMermaidFlowchart(codeText) {
  const rawLines = String(codeText || '').split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('%%'));
  if (!rawLines.length) return null;
  const header = rawLines[0].match(/^(?:flowchart|graph)\s+(LR|RL|TD|TB)\b/i);
  if (!header) return null;
  const dir = header[1].toUpperCase();
  const horizontal = dir === 'LR' || dir === 'RL';
  const nodes = new Map();
  const edges = [];

  const parseNodeToken = (token) => {
    const t = String(token || '').trim();
    let m = t.match(/^([A-Za-z0-9_-]+)\s*\{\s*"?([^"}]+)"?\s*\}$/);
    if (m) return { id: m[1], label: m[2].trim(), shape: 'diamond' };
    m = t.match(/^([A-Za-z0-9_-]+)\s*\(\s*"?([^")]+)"?\s*\)$/);
    if (m) return { id: m[1], label: m[2].trim(), shape: 'round' };
    m = t.match(/^([A-Za-z0-9_-]+)\s*\[\s*"?([^"\]]+)"?\s*\]$/);
    if (m) return { id: m[1], label: m[2].trim(), shape: 'rect' };
    m = t.match(/^([A-Za-z0-9_-]+)$/);
    if (m) return { id: m[1], label: m[1], shape: 'rect' };
    return null;
  };
  const upsertNode = (token) => {
    const parsed = parseNodeToken(token);
    if (!parsed) return null;
    if (!nodes.has(parsed.id)) {
      nodes.set(parsed.id, parsed);
    } else if (parsed.label !== parsed.id) {
      nodes.get(parsed.id).label = parsed.label;
      nodes.get(parsed.id).shape = parsed.shape;
    }
    return parsed.id;
  };

  for (let i = 1; i < rawLines.length; i += 1) {
    const line = rawLines[i];
    const edgeMatch = line.match(/^(.+?)\s*(?:--\s*"?([^"-]+?)"?\s*-->|-->\s*\|([^|]+)\||-->)\s*(.+)$/);
    if (edgeMatch) {
      const fromId = upsertNode(edgeMatch[1]);
      const toId = upsertNode(edgeMatch[4]);
      const edgeLabel = (edgeMatch[2] || edgeMatch[3] || '').trim();
      if (fromId && toId) edges.push({ from: fromId, to: toId, label: edgeLabel });
    } else {
      upsertNode(line);
    }
  }
  if (!nodes.size || !edges.length) return null;
  return { dir, horizontal, nodes: [...nodes.values()], edges };
}

function renderMermaidFlowchartSvg(codeText) {
  const graph = parseMermaidFlowchart(codeText);
  if (!graph) return null;
  const ns = 'http://www.w3.org/2000/svg';
  const mk = (tag, attrs = {}) => {
    const node = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    return node;
  };

  const nodeMap = new Map(graph.nodes.map(n => [n.id, n]));
  const indeg = new Map(graph.nodes.map(n => [n.id, 0]));
  const adj = new Map(graph.nodes.map(n => [n.id, []]));
  graph.edges.forEach(e => {
    adj.get(e.from)?.push(e.to);
    indeg.set(e.to, (indeg.get(e.to) || 0) + 1);
  });

  // Assign topological layers
  const layer = new Map();
  const queue = [];
  graph.nodes.forEach(n => {
    if ((indeg.get(n.id) || 0) === 0) { layer.set(n.id, 0); queue.push(n.id); }
  });
  if (!queue.length) { layer.set(graph.nodes[0].id, 0); queue.push(graph.nodes[0].id); }
  while (queue.length) {
    const u = queue.shift();
    const nextL = (layer.get(u) || 0) + 1;
    (adj.get(u) || []).forEach(v => {
      if (!layer.has(v) || layer.get(v) < nextL) layer.set(v, nextL);
      indeg.set(v, (indeg.get(v) || 1) - 1);
      if (indeg.get(v) === 0) queue.push(v);
    });
  }
  graph.nodes.forEach(n => { if (!layer.has(n.id)) layer.set(n.id, 0); });

  const layers = [];
  graph.nodes.forEach(n => {
    const l = layer.get(n.id);
    if (!layers[l]) layers[l] = [];
    layers[l].push(n);
  });

  const wrapLabel = (label, maxChars = 22) => {
    const words = String(label).split(/\s+/);
    const out = [];
    let cur = '';
    words.forEach(w => {
      if (!cur) cur = w;
      else if (`${cur} ${w}`.length <= maxChars) cur = `${cur} ${w}`;
      else { out.push(cur); cur = w; }
    });
    if (cur) out.push(cur);
    return out.slice(0, 3);
  };

  const dims = new Map();
  graph.nodes.forEach(n => {
    const lines = wrapLabel(n.label, n.shape === 'diamond' ? 16 : 20);
    const maxLen = Math.max(...lines.map(l => l.length), 6);
    const w = Math.max(132, Math.min(220, maxLen * 7.6 + 32));
    const h = Math.max(n.shape === 'diamond' ? 68 : 48, lines.length * 17 + (n.shape === 'diamond' ? 28 : 22));
    dims.set(n.id, { w, h, lines });
  });

  const pad = 28;
  const layerGap = graph.horizontal ? 54 : 52;
  const crossGap = 24;
  const pos = new Map();
  let totalW = 0;
  let totalH = 0;

  if (graph.horizontal) {
    let x = pad;
    let maxColH = 0;
    const colSizes = layers.map(col => {
      const colW = Math.max(...col.map(n => dims.get(n.id).w));
      const colH = col.reduce((s, n) => s + dims.get(n.id).h, 0) + Math.max(0, col.length - 1) * crossGap;
      maxColH = Math.max(maxColH, colH);
      return { colW, colH };
    });
    layers.forEach((col, ci) => {
      const { colW, colH } = colSizes[ci];
      let y = pad + (maxColH - colH) / 2;
      col.forEach(n => {
        const d = dims.get(n.id);
        pos.set(n.id, { x: x + (colW - d.w) / 2, y, ...d });
        y += d.h + crossGap;
      });
      x += colW + layerGap;
    });
    totalW = x - layerGap + pad;
    totalH = maxColH + pad * 2;
  } else {
    let y = pad;
    let maxRowW = 0;
    const rowSizes = layers.map(row => {
      const rowH = Math.max(...row.map(n => dims.get(n.id).h));
      const rowW = row.reduce((s, n) => s + dims.get(n.id).w, 0) + Math.max(0, row.length - 1) * crossGap;
      maxRowW = Math.max(maxRowW, rowW);
      return { rowW, rowH };
    });
    layers.forEach((row, ri) => {
      const { rowW, rowH } = rowSizes[ri];
      let x = pad + (maxRowW - rowW) / 2;
      row.forEach(n => {
        const d = dims.get(n.id);
        pos.set(n.id, { x, y: y + (rowH - d.h) / 2, ...d });
        x += d.w + crossGap;
      });
      y += rowH + layerGap;
    });
    totalW = maxRowW + pad * 2;
    totalH = y - layerGap + pad;
  }

  const svg = mk('svg', {
    class: 'mermaid-svg',
    viewBox: `0 0 ${Math.ceil(totalW)} ${Math.ceil(totalH)}`,
    width: Math.ceil(totalW),
    height: Math.ceil(totalH),
    role: 'img',
    'aria-label': 'Sơ đồ quy trình',
  });
  const defs = mk('defs');
  const marker = mk('marker', {
    id: `m-arrow-${Math.random().toString(36).slice(2, 7)}`,
    viewBox: '0 0 10 10',
    refX: '9',
    refY: '5',
    markerWidth: '6.5',
    markerHeight: '6.5',
    orient: 'auto-start-reverse',
  });
  marker.append(mk('path', { d: 'M 0 1 L 10 5 L 0 9 z', fill: '#f6821f' }));
  defs.append(marker);
  svg.append(defs);
  const markerUrl = `url(#${marker.getAttribute('id')})`;

  // Draw edges
  graph.edges.forEach(e => {
    const a = pos.get(e.from);
    const b = pos.get(e.to);
    if (!a || !b) return;
    let dPath;
    let lx;
    let ly;
    if (graph.horizontal) {
      const x1 = a.x + a.w;
      const y1 = a.y + a.h / 2;
      const x2 = b.x - 2;
      const y2 = b.y + b.h / 2;
      const mx = (x1 + x2) / 2;
      dPath = `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`;
      lx = mx; ly = (y1 + y2) / 2 - 7;
    } else {
      const x1 = a.x + a.w / 2;
      const y1 = a.y + a.h;
      const x2 = b.x + b.w / 2;
      const y2 = b.y - 2;
      const my = (y1 + y2) / 2;
      dPath = `M ${x1} ${y1} C ${x1} ${my}, ${x2} ${my}, ${x2} ${y2}`;
      lx = (x1 + x2) / 2; ly = my - 4;
    }
    svg.append(mk('path', { d: dPath, fill: 'none', stroke: '#f6821f', 'stroke-width': '2', 'marker-end': markerUrl }));
    if (e.label) {
      const lw = e.label.length * 6.8 + 14;
      svg.append(mk('rect', { x: lx - lw / 2, y: ly - 10, width: lw, height: 18, rx: 9, fill: '#fff7ef', stroke: '#f3c08e', 'stroke-width': '1' }));
      const txt = mk('text', { x: lx, y: ly + 2.5, 'text-anchor': 'middle', class: 'mermaid-edge-label' });
      txt.textContent = e.label;
      svg.append(txt);
    }
  });

  // Draw nodes
  graph.nodes.forEach(n => {
    const p = pos.get(n.id);
    if (!p) return;
    const isDecision = n.shape === 'diamond';
    if (isDecision) {
      const cx = p.x + p.w / 2;
      const cy = p.y + p.h / 2;
      const pts = `${cx},${p.y} ${p.x + p.w},${cy} ${cx},${p.y + p.h} ${p.x},${cy}`;
      svg.append(mk('polygon', { points: pts, class: 'mermaid-node is-decision' }));
    } else {
      svg.append(mk('rect', { x: p.x, y: p.y, width: p.w, height: p.h, rx: n.shape === 'round' ? p.h / 2 : 9, class: 'mermaid-node' }));
    }
    const cx = p.x + p.w / 2;
    const startY = p.y + p.h / 2 - ((p.lines.length - 1) * 16.5) / 2 + 4.5;
    p.lines.forEach((lineText, idx) => {
      const txt = mk('text', { x: cx, y: startY + idx * 16.5, 'text-anchor': 'middle', class: 'mermaid-node-label' });
      txt.textContent = lineText;
      svg.append(txt);
    });
  });

  return svg;
}

function makeCodeBlock(lang, codeText, { isMermaid = false } = {}) {
  const box = el('div', isMermaid ? 'mermaid-block' : 'code-block');
  const head = el('div', 'code-block-head');
  const actions = el('div', 'code-block-actions');
  const svg = isMermaid ? renderMermaidFlowchartSvg(codeText) : null;
  head.append(el('span', '', isMermaid ? (svg ? 'Sơ đồ quy trình' : 'Mermaid Diagram') : (lang || 'Code')));
  const pre = el('pre');
  pre.append(el('code', '', codeText));
  if (svg) {
    const canvas = el('div', 'mermaid-canvas');
    canvas.append(svg);
    pre.hidden = true;
    const toggleBtn = el('button', 'code-copy-btn', 'Xem mã');
    toggleBtn.type = 'button';
    toggleBtn.addEventListener('click', () => {
      const showCode = pre.hidden;
      pre.hidden = !showCode;
      canvas.hidden = showCode;
      toggleBtn.textContent = showCode ? 'Xem sơ đồ' : 'Xem mã';
    });
    actions.append(toggleBtn);
    box.append(head, canvas, pre);
  } else {
    box.append(head, pre);
  }
  const copyBtn = el('button', 'code-copy-btn', 'Sao chép');
  copyBtn.type = 'button';
  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(codeText);
      copyBtn.textContent = 'Đã chép';
      setTimeout(() => { copyBtn.textContent = 'Sao chép'; }, 1600);
    } catch {
      toast('Không thể sao chép tự động.');
    }
  });
  actions.append(copyBtn);
  head.append(actions);
  return box;
}

function renderMarkdown(container, markdown) {
  container.replaceChildren();
  const headings = [];
  const usedIds = new Set();
  const lines = String(markdown || '').split(/\r?\n/);
  let i = 0;

  const registerHeading = (tag, rawText) => {
    const h = el(tag);
    appendInline(h, rawText);
    const base = slugifyHeading(h.textContent);
    let id = base;
    let n = 2;
    while (usedIds.has(id)) { id = `${base}-${n++}`; }
    usedIds.add(id);
    h.id = id;
    if (tag === 'h2' || tag === 'h3') {
      headings.push({ id, level: tag === 'h2' ? 2 : 3, text: h.textContent });
    }
    return h;
  };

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
      container.append(makeCodeBlock(lang, buf.join('\n'), { isMermaid: lang === 'mermaid' }));
      continue;
    }
    if (/^---+$/.test(line.trim())) {
      container.append(el('hr'));
    } else if (/^###\s+/.test(line)) {
      container.append(registerHeading('h3', line.replace(/^###\s+/, '')));
    } else if (/^##\s+/.test(line)) {
      container.append(registerHeading('h2', line.replace(/^##\s+/, '')));
    } else if (/^#\s+/.test(line)) {
      container.append(registerHeading('h1', line.replace(/^#\s+/, '')));
    } else if (/^>\s+/.test(line)) {
      const bq = el('blockquote'); appendInline(bq, line.replace(/^>\s+/, '')); container.append(bq);
    } else if (/^[-*]\s+/.test(line)) {
      const ul = el('ul');
      while (i < lines.length && /^[-*]\s+/.test(lines[i])) {
        const li = el('li'); appendInline(li, lines[i].replace(/^[-*]\s+/, '')); ul.append(li); i += 1;
      }
      container.append(ul);
      continue;
    } else if (/^\d+\.\s+/.test(line)) {
      const ol = el('ol');
      while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
        const li = el('li'); appendInline(li, lines[i].replace(/^\d+\.\s+/, '')); ol.append(li); i += 1;
      }
      container.append(ol);
      continue;
    } else if (line.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
      const parseRow = raw => raw.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
      const wrap = el('div', 'md-table-wrap');
      const table = el('table', 'md-table');
      const thead = el('thead');
      const headTr = el('tr');
      parseRow(line).forEach(cell => { const th = el('th'); appendInline(th, cell); headTr.append(th); });
      thead.append(headTr);
      table.append(thead);
      i += 2;
      const tbody = el('tbody');
      while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
        const tr = el('tr');
        parseRow(lines[i]).forEach(cell => { const td = el('td'); appendInline(td, cell); tr.append(td); });
        tbody.append(tr);
        i += 1;
      }
      table.append(tbody);
      wrap.append(table);
      container.append(wrap);
      continue;
    } else if (line.trim() === '') {
      // skip blank line
    } else {
      const p = el('p'); appendInline(p, line); container.append(p);
    }
    i += 1;
  }
  return headings;
}

function renderToc(headings = []) {
  const layout = document.getElementById('page-view');
  const card = document.getElementById('page-toc-card');
  const nav = document.getElementById('page-toc');
  if (!layout || !card || !nav) return;
  if (headings.length < 2) {
    card.hidden = true;
    layout.classList.add('no-toc');
    nav.replaceChildren();
    return;
  }
  card.hidden = false;
  layout.classList.remove('no-toc');
  nav.replaceChildren(...headings.map(item => {
    const a = el('a', `toc-link level-${item.level}`, item.text);
    a.href = `#${item.id}`;
    return a;
  }));
}

function setMobileDrawerOpen(open) {
  const sidebar = document.getElementById('docs-sidebar');
  const backdrop = document.getElementById('sidebar-backdrop');
  const menuBtn = document.getElementById('mobile-menu-btn');
  if (!sidebar || !backdrop) return;
  sidebar.classList.toggle('is-open', Boolean(open));
  backdrop.hidden = !open;
  if (menuBtn) menuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function fileExtensionLabel(fileName) {
  const parts = String(fileName || '').split('.');
  if (parts.length < 2) return 'FILE';
  return parts.pop().toUpperCase().slice(0, 4);
}

function showPanel(name) {
  state.activePanel = name;
  document.body.classList.toggle('is-auth-gate', name === 'otp');
  const shell = document.querySelector('.docs-shell');
  if (shell) shell.classList.toggle('is-auth-gate', name === 'otp');
  const otpGate = document.getElementById('otp-gate');
  if (otpGate) otpGate.hidden = name !== 'otp';
  document.getElementById('empty-state').hidden = name !== 'empty';
  document.getElementById('page-view').hidden = name !== 'page';
  document.getElementById('files-view').hidden = name !== 'files';
  document.getElementById('editor-view').hidden = name !== 'editor';
  document.getElementById('history-panel').hidden = name !== 'history';
  const docsBtn = document.getElementById('docs-nav-btn');
  const filesBtn = document.getElementById('files-nav-btn');
  const treeEl = document.getElementById('docs-tree');
  const treeLabel = document.getElementById('docs-tree-section-label');
  const filesNote = document.getElementById('sidebar-files-note');
  const isFiles = name === 'files';
  if (filesBtn) {
    filesBtn.classList.toggle('is-active', isFiles);
    filesBtn.setAttribute('aria-selected', String(isFiles));
  }
  if (docsBtn) {
    docsBtn.classList.toggle('is-active', !isFiles);
    docsBtn.setAttribute('aria-selected', String(!isFiles));
  }
  if (treeEl) treeEl.hidden = isFiles;
  if (treeLabel) treeLabel.hidden = isFiles;
  if (filesNote) filesNote.hidden = !isFiles;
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

function folderCategoryMeta(name) {
  const n = String(name || '').toLowerCase();
  if (n.includes('runbook') || n.includes('sự cố') || n.includes('su co') || n.includes('incident')) {
    return { cls: 'is-runbook', path: 'M13 2 3 14h9l-1 8 10-12h-9l1-8Z' };
  }
  if (n.includes('sop') || n.includes('vận hành') || n.includes('van hanh')) {
    return { cls: 'is-sop', path: 'M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M9 5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2M9 5h6M9 12h6M9 16h4' };
  }
  if (n.includes('biểu mẫu') || n.includes('bieu mau') || n.includes('quy định') || n.includes('quy dinh') || n.includes('policy')) {
    return { cls: 'is-policy', path: 'M12 3 4 6v6c0 5 3.4 8.2 8 9 4.6-.8 8-4 8-9V6l-8-3Z' };
  }
  return { cls: 'is-guide', path: 'M4 19.5A2.5 2.5 0 0 1 6.5 17H20M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z' };
}

function makeFolderIcon(name) {
  const meta = folderCategoryMeta(name);
  const wrap = el('span', `tree-folder-icon ${meta.cls}`);
  wrap.setAttribute('aria-hidden', 'true');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', meta.path);
  svg.append(p);
  wrap.append(svg);
  return wrap;
}

function makeChevronIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('class', 'tree-folder-chevron');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', 'm4 6 4 4 4-4');
  svg.append(p);
  return svg;
}

function getAllFolderKeys() {
  const keys = state.folders.map(f => f.id);
  if (state.pages.some(p => !p.folderId)) keys.push('__root__');
  return keys;
}

function syncCollapseAllButton() {
  const btn = document.getElementById('toggle-all-folders-btn');
  if (!btn) return;
  const keys = getAllFolderKeys();
  btn.hidden = keys.length === 0;
  const allCollapsed = keys.length > 0 && keys.every(k => state.collapsedFolders.has(k));
  btn.textContent = allCollapsed ? 'Mở tất cả' : 'Thu gọn';
}

function renderTree(filterPages = null) {
  const tree = document.getElementById('docs-tree');
  const pages = filterPages || state.pages;
  const docsCountBadge = document.getElementById('docs-count-badge');
  if (docsCountBadge) docsCountBadge.textContent = String(state.pages.length);
  tree.replaceChildren();

  const makePageBtn = page => {
    const btn = el('button', `tree-item${state.currentPage?.id === page.id ? ' is-active' : ''}`);
    btn.type = 'button';
    btn.title = page.title;
    btn.append(el('span', 'tree-item-title', page.title));
    const meta = el('span', 'tree-item-meta');
    if (page.visibility === 'public') meta.append(el('span', 'tree-vis-tag is-public', 'Public · Nhân viên'));
    else meta.append(el('span', 'tree-vis-tag is-internal', 'Nội bộ IT'));
    btn.append(meta);
    btn.addEventListener('click', () => {
      setMobileDrawerOpen(false);
      openPage(page.slug);
    });
    return btn;
  };

  if (filterPages) {
    if (!pages.length) { tree.append(el('p', 'muted tree-empty', 'Không tìm thấy tài liệu phù hợp.')); return; }
    pages.forEach(p => tree.append(makePageBtn(p)));
    return;
  }

  const buildFolderSection = (folderKey, name, items, folderObj = null) => {
    const section = el('div', 'tree-folder');
    const isCollapsed = state.collapsedFolders.has(folderKey);
    const head = el('div', 'tree-folder-head');
    const toggle = el('button', 'tree-folder-toggle');
    toggle.type = 'button';
    toggle.setAttribute('aria-expanded', String(!isCollapsed));
    const label = el('span', 'tree-folder-label');
    if (folderObj) label.append(makeFolderIcon(name));
    label.append(el('span', '', name));
    const end = el('span', 'tree-folder-end');
    end.append(el('span', 'tree-folder-count', items.length), makeChevronIcon());
    toggle.append(label, end);
    head.append(toggle);

    const listWrap = el('div', 'tree-folder-items');
    listWrap.hidden = isCollapsed;
    if (!items.length) listWrap.append(el('small', 'muted tree-empty', '(Trống)'));
    else items.forEach(p => listWrap.append(makePageBtn(p)));

    toggle.addEventListener('click', () => {
      const nextCollapsed = !state.collapsedFolders.has(folderKey);
      if (nextCollapsed) state.collapsedFolders.add(folderKey);
      else state.collapsedFolders.delete(folderKey);
      saveCollapsedFolders(state.collapsedFolders);
      toggle.setAttribute('aria-expanded', String(!nextCollapsed));
      listWrap.hidden = nextCollapsed;
      syncCollapseAllButton();
    });

    if (folderObj && state.me?.canEdit) {
      const del = el('button', 'btn-ghost btn-sm', '×');
      del.type = 'button';
      del.title = 'Xóa thư mục';
      del.addEventListener('click', async () => {
        const confirmed = await showConfirmDialog({
          title: 'Xóa thư mục?',
          message: `Thư mục "${name}" sẽ bị xóa. Các tài liệu bên trong sẽ được giữ lại ở mục Tài liệu.`,
          confirmLabel: 'Xóa thư mục',
          cancelLabel: 'Hủy',
          danger: true,
        });
        if (!confirmed) return;
        await api(`/api/folders/${encodeURIComponent(folderObj.id)}`, { method: 'DELETE' });
        await loadTree();
      });
      head.append(del);
    }

    section.append(head, listWrap);
    return section;
  };

  for (const folder of state.folders) {
    const items = pages.filter(p => p.folderId === folder.id);
    tree.append(buildFolderSection(folder.id, folder.name, items, folder));
  }

  const rootPages = pages.filter(p => !p.folderId);
  if (rootPages.length) {
    tree.append(buildFolderSection('__root__', 'Tài liệu', rootPages, null));
  }

  if (!state.folders.length && !pages.length) {
    tree.append(el('p', 'muted tree-empty', state.me?.canEdit ? 'Chưa có tài liệu nào. Bấm "+ Trang mới" để bắt đầu.' : 'Chưa có tài liệu công khai.'));
  }

  syncCollapseAllButton();

  // Home stats strip
  const stats = document.getElementById('home-stats');
  if (stats) {
    const pubCount = state.pages.filter(p => p.visibility === 'public').length;
    const stat = (labelText, value) => {
      const box = el('div', 'home-stat');
      box.append(el('small', '', labelText), el('strong', '', value));
      return box;
    };
    stats.replaceChildren(
      stat('Tổng tài liệu', state.pages.length),
      stat('Thư mục', state.folders.length),
      stat('File mẫu', state.files.length),
      stat('Công khai', pubCount),
    );
  }

  // Highlights on empty state
  const grid = document.getElementById('public-highlights');
  grid.replaceChildren(...state.pages.slice(0, 6).map(page => {
    const card = el('button', 'doc-card');
    card.type = 'button';
    const top = el('div', 'badges');
    top.append(el('span', `badge ${page.visibility}`, page.visibility === 'public' ? 'Công khai' : 'Nội bộ IT'));
    card.append(
      top,
      el('strong', '', page.title),
      el('small', '', page.summary || (page.visibility === 'public' ? 'Hướng dẫn công khai' : 'Tài liệu nội bộ IT')),
      el('div', 'doc-card-foot', page.updatedAt ? `Cập nhật ${formatDate(page.updatedAt)}` : `Phiên bản v${page.version || 1}`),
    );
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
  const extBadge = el('div', `file-ext cat-${file.category || 'other'}`, fileExtensionLabel(file.fileName));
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

  row.append(extBadge, main, actions);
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
      if (state.activePanel === 'empty') renderTree();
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
    const siteTitle = data.siteTitle || 'IT Knowledge Base';
    document.getElementById('site-title').textContent = siteTitle;
    const mobTitle = document.getElementById('mobile-site-title');
    if (mobTitle) mobTitle.textContent = siteTitle;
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

    const folder = state.folders.find(f => f.id === page.folderId);
    const breadcrumb = document.getElementById('page-breadcrumb');
    if (breadcrumb) {
      if (folder) {
        breadcrumb.textContent = `${folder.name}  /  ${page.title}`;
        breadcrumb.hidden = false;
      } else {
        breadcrumb.hidden = true;
      }
    }

    const headings = renderMarkdown(document.getElementById('page-body'), page.contentMd);
    renderToc(headings);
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
  document.getElementById('toggle-all-folders-btn')?.addEventListener('click', () => {
    const keys = getAllFolderKeys();
    const allCollapsed = keys.length > 0 && keys.every(k => state.collapsedFolders.has(k));
    if (allCollapsed) state.collapsedFolders.clear();
    else keys.forEach(k => state.collapsedFolders.add(k));
    saveCollapsedFolders(state.collapsedFolders);
    renderTree();
  });
  document.getElementById('docs-nav-btn')?.addEventListener('click', () => {
    setMobileDrawerOpen(false);
    if (state.currentPage) {
      window.history.replaceState(null, '', `#page=${encodeURIComponent(state.currentPage.slug)}`);
      showPanel('page');
    } else {
      window.history.replaceState(null, '', '#');
      showPanel('empty');
    }
  });
  document.getElementById('files-nav-btn').addEventListener('click', async () => {
    setMobileDrawerOpen(false);
    window.history.replaceState(null, '', '#files');
    showPanel('files');
    await loadFiles();
  });
  document.getElementById('mobile-menu-btn')?.addEventListener('click', () => setMobileDrawerOpen(true));
  document.getElementById('mobile-close-btn')?.addEventListener('click', () => setMobileDrawerOpen(false));
  document.getElementById('sidebar-backdrop')?.addEventListener('click', () => setMobileDrawerOpen(false));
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
      const mobTitle = document.getElementById('mobile-site-title');
      if (mobTitle) mobTitle.textContent = 'IT Knowledge Base (Demo)';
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
