/* TexForge web UI - plain JavaScript, no build step. Uses the same HTTP + WebSocket API as the CLI and VS Code extension. */
(function () {
  'use strict';

  const OT = window.TexForgeOT;
  const $ = (id) => document.getElementById(id);
  const CDN = 'https://cdnjs.cloudflare.com/ajax/libs';
  const TEXT_EXT = new Set(['tex', 'ltx', 'bib', 'sty', 'cls', 'clo', 'bst', 'bbx', 'cbx', 'lbx', 'def', 'cfg', 'fd', 'dtx', 'ins', 'ist', 'txt', 'md', 'csv', 'tsv', 'json', 'tikz', 'pgf', 'svg', 'bbl', 'ldf']);
  const IMAGE_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp' };

  const state = {
    config: null, user: null, pendingJoin: null,
    project: null, files: new Map(), active: null,
    ws: null, connId: null, wantOpen: new Set(), sessions: new Map(), users: new Map(), reconnectTimer: null, retry: 0, closing: false,
    uploadTarget: 'project', lastResult: null, compiling: false,
  };
  let editor = null;

  // ---------- helpers ----------
  const ext = (p) => { const b = p.split('/').pop(); const i = b.lastIndexOf('.'); return i <= 0 ? '' : b.slice(i + 1).toLowerCase(); };
  const isText = (p) => TEXT_EXT.has(ext(p));
  const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  const el = (tag, props = {}, ...kids) => {
    const e = document.createElement(tag);
    Object.entries(props).forEach(([k, v]) => { if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e[k] = v; });
    kids.flat().forEach((k) => e.append(k));
    return e;
  };
  function toast(msg, ms = 3500) {
    const t = $('toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(toast.t);
    toast.t = setTimeout(() => { t.hidden = true; }, ms);
  }
  const setStatus = (m) => { $('status').textContent = m; };
  const show = (view) => { ['authView', 'dashView', 'editorView'].forEach((v) => { $(v).hidden = v !== view; }); };

  function bytesToBase64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  function base64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  }
  function entryFromBytes(path, bytes) {
    if (isText(path)) { try { return { path, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) }; } catch (e) { /* binary */ } }
    return { path, base64: bytesToBase64(bytes) };
  }
  const normalisePath = (p) => {
    const parts = String(p).replace(/\\/g, '/').split('/').filter((s) => s && s !== '.');
    return !parts.length || parts.some((s) => s === '..') ? null : parts.join('/');
  };

  // ---------- loading third-party assets (local copy first, CDN fallback) ----------
  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src; s.onload = resolve; s.onerror = () => reject(new Error(`failed: ${src}`));
      document.head.appendChild(s);
    });
  }
  function loadCss(href) {
    return new Promise((resolve, reject) => {
      const l = document.createElement('link');
      l.rel = 'stylesheet'; l.href = href; l.onload = resolve; l.onerror = () => reject(new Error(`failed: ${href}`));
      document.head.appendChild(l);
    });
  }
  async function loadAsset(localPath, cdnPath, isCss) {
    const load = isCss ? loadCss : loadScript;
    try { await load(`vendor/${localPath}`); return true; } catch (e) { /* fall through to the CDN */ }
    try { await load(`${CDN}/${cdnPath}`); return true; } catch (e) { return false; }
  }
  async function loadLibraries() {
    await Promise.all([
      loadAsset('codemirror.min.css', 'codemirror/5.65.16/codemirror.min.css', true),
      loadAsset('material-darker.min.css', 'codemirror/5.65.16/theme/material-darker.min.css', true),
    ]);
    const cm = await loadAsset('codemirror.min.js', 'codemirror/5.65.16/codemirror.min.js');
    if (cm) await loadAsset('stex.min.js', 'codemirror/5.65.16/mode/stex/stex.min.js');
  }

  // ---------- HTTP ----------
  async function api(method, route, body) {
    const res = await fetch(route, {
      method, credentials: 'same-origin',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    let data = null;
    try { data = await res.json(); } catch (e) { /* empty */ }
    if (!res.ok) {
      if (res.status === 401 && !route.startsWith('/api/auth/')) { state.user = null; showAuth(); }
      throw new Error((data && data.error) || `${res.status} ${res.statusText}`);
    }
    return data;
  }

  async function apiRaw(route, buffer) {
    const res = await fetch(route, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/zip' }, body: buffer });
    let data = null;
    try { data = await res.json(); } catch (e) { /* empty */ }
    if (!res.ok) throw new Error((data && data.error) || `${res.status} ${res.statusText}`);
    return data;
  }
  function downloadUrl(url) {
    const a = el('a', { href: url });
    document.body.append(a); a.click(); a.remove();
  }

  // ---------- accounts ----------
  let authMode = 'login';
  function showAuth() {
    closeSocket();
    show('authView');
    $('registerTab').hidden = state.config && state.config.signupOpen === false && !(state.config.firstUser);
    $('joinNote').hidden = !state.pendingJoin;
    $('authError').hidden = true;
  }
  function setAuthMode(mode) {
    authMode = mode;
    document.querySelectorAll('[data-auth]').forEach((t) => t.classList.toggle('active', t.dataset.auth === mode));
    $('authSubmit').textContent = mode === 'login' ? 'Sign in' : 'Create account';
    $('authPass').autocomplete = mode === 'login' ? 'current-password' : 'new-password';
  }
  async function submitAuth() {
    $('authError').hidden = true;
    try {
      const r = await api('POST', `/api/auth/${authMode}`, { username: $('authUser').value, password: $('authPass').value });
      state.user = r.user;
      $('authPass').value = '';
      route();
    } catch (e) {
      $('authError').textContent = e.message; $('authError').hidden = false;
    }
  }
  async function logout() {
    try { await api('POST', '/api/auth/logout', {}); } catch (e) { /* ignore */ }
    state.user = null; location.hash = ''; showAuth();
  }

  // ---------- routing ----------
  async function route() {
    const hash = location.hash;
    const join = /^#join=([a-f0-9]+)/.exec(hash);
    if (join) state.pendingJoin = join[1];
    if (!state.user) return showAuth();
    $('userBadge').textContent = state.user.username;
    if (state.pendingJoin) {
      const token = state.pendingJoin;
      state.pendingJoin = null;
      try {
        const p = await api('POST', '/api/share/join', { token });
        location.hash = `#/p/${p.id}`;
        return undefined;
      } catch (e) { toast(e.message, 6000); location.hash = ''; }
    }
    const m = /^#\/p\/([a-f0-9]+)/.exec(location.hash);
    if (m) return openProject(m[1]);
    return showDashboard();
  }

  // ---------- dashboard ----------
  async function showDashboard() {
    closeSocket();
    state.project = null;
    show('dashView');
    const list = await api('GET', '/api/projects');
    const grid = $('projectGrid');
    grid.textContent = '';
    $('projectEmpty').hidden = list.length > 0;
    list.forEach((p) => {
      const actions = el('div', { class: 'actions' });
      if (p.role === 'owner') {
        actions.append(
          el('button', { class: 'btn small', textContent: 'Rename', onclick: async (e) => { e.stopPropagation(); const n = prompt('Project name:', p.name); if (n) { await api('PATCH', `/api/projects/${p.id}`, { name: n }); showDashboard(); } } }),
          el('button', { class: 'btn small', textContent: 'Delete', onclick: async (e) => { e.stopPropagation(); if (confirm(`Delete "${p.name}" and all its files for everyone?`)) { await api('DELETE', `/api/projects/${p.id}`); showDashboard(); } } }),
        );
      } else {
        actions.append(el('button', { class: 'btn small', textContent: 'Leave', onclick: async (e) => { e.stopPropagation(); if (confirm(`Leave "${p.name}"?`)) { await api('DELETE', `/api/projects/${p.id}/members/${state.user.id}`); showDashboard(); } } }));
      }
      actions.append(el('button', { class: 'btn small', textContent: 'Copy', title: 'Make your own copy (use any shared project as a template)', onclick: (e) => { e.stopPropagation(); copyProject(p.id, p.name).catch((err) => toast(err.message)); } }));
      grid.append(el('div', { class: 'project-card', onclick: () => { location.hash = `#/p/${p.id}`; } },
        el('h3', { textContent: p.name, title: p.name }),
        el('div', { class: 'meta', textContent: `${p.role === 'owner' ? 'Owned by you' : `${p.owner ? p.owner.username : 'someone'} - you can ${p.role === 'editor' ? 'edit' : 'view'}`} - ${p.memberCount} ${p.memberCount === 1 ? 'person' : 'people'}` }),
        el('div', { class: 'meta', textContent: `Updated ${new Date(p.updated).toLocaleString()}` }),
        actions));
    });
  }

  async function openNewDialog() {
    $('newName').value = '';
    $('newDialog').showModal();
    const grid = $('templateGrid');
    if (grid.childElementCount) return;
    const list = await api('GET', '/api/templates');
    list.forEach((t) => grid.append(el('button', {
      class: 'template-card',
      onclick: async () => { const p = await api('POST', '/api/projects', { name: $('newName').value || t.name, template: t.id }); $('newDialog').close(); location.hash = `#/p/${p.id}`; },
    }, el('b', { textContent: t.name }), el('span', { textContent: `${t.description} (${t.engine})` }))));
  }

  async function createFromEntries(entries, suggestedName) {
    const p = await api('POST', '/api/projects', { name: $('newName').value || suggestedName || 'Imported project', files: entries });
    $('newDialog').close();
    location.hash = `#/p/${p.id}`;
  }

  // ---------- editor setup ----------
  function ensureEditor() {
    if (editor) return editor;
    const host = $('editorHost');
    if (!window.CodeMirror) {
      host.append(el('div', { class: 'empty', textContent: 'The code editor library could not be loaded. Connect to the internet once or vendor it (see docs/web-ui.md).' }));
      editor = { fake: true, swapDoc() {}, setOption() {}, refresh() {}, getCursorDoc: () => null };
      return editor;
    }
    const dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    editor = window.CodeMirror(host, {
      value: '', mode: 'stex', lineNumbers: true, lineWrapping: true, indentUnit: 2, tabSize: 2, theme: dark ? 'material-darker' : 'default',
      extraKeys: { 'Ctrl-Enter': () => compile(), 'Cmd-Enter': () => compile(), 'Ctrl-S': () => toast('Changes are saved automatically'), 'Cmd-S': () => toast('Changes are saved automatically') },
    });
    editor.on('cursorActivity', debounce(sendPresence, 150));
    return editor;
  }

  function applyOpToDoc(doc, op) {
    const run = () => {
      op.forEach((c) => {
        if (c.i != null) { const pos = doc.posFromIndex(c.p); doc.replaceRange(c.i, pos, pos, 'remote'); }
        else doc.replaceRange('', doc.posFromIndex(c.p), doc.posFromIndex(c.p + c.d.length), 'remote');
      });
    };
    if (editor && editor.operation && doc === editor.getDoc()) editor.operation(run); else run();
  }

  // ---------- project view ----------
  async function openProject(id) {
    let details;
    try { details = await api('GET', `/api/projects/${id}`); } catch (e) { toast(e.message, 6000); location.hash = ''; return; }
    closeSocket();
    state.project = details;
    state.files = new Map(details.files.map((f) => [f.path, f]));
    state.sessions = new Map();
    state.users = new Map();
    state.active = null;
    state.lastResult = null;
    show('editorView');
    ensureEditor();
    const viewer = details.role === 'viewer';
    editor.setOption('readOnly', viewer ? 'nocursor' : false);
    $('projectTitle').textContent = details.name;
    $('roleBadge').textContent = details.role === 'owner' ? 'owner' : details.role === 'editor' ? 'can edit' : 'view only';
    $('btnShare').hidden = false;
    ['btnUpload', 'btnNewFile'].forEach((b) => { $(b).hidden = viewer; });
    $('engine').value = details.engine || 'auto';
    $('engine').disabled = viewer; $('mainFile').disabled = viewer;
    Array.from($('engine').options).forEach((o) => { if (o.value !== 'auto') o.disabled = !state.config.engines.includes(o.value); });
    clearOutput();
    renderMainSelect();
    renderFileList();
    connect();
    if (details.lastBuild && details.lastBuild.ok) showPdf(`/api/projects/${details.id}/build/pdf?v=${Date.parse(details.lastBuild.at)}`, details.main);
    const first = details.main && state.files.has(details.main) ? details.main : [...state.files.keys()].find((p) => /\.tex$/i.test(p)) || [...state.files.keys()][0];
    if (first) openFile(first);
    setStatus('Ready. Changes are saved automatically. Press Compile (Ctrl/Cmd + Enter).');
  }

  function sortedPaths() {
    return [...state.files.keys()].sort((a, b) => {
      const da = a.includes('/'); const db = b.includes('/');
      return da !== db ? (da ? 1 : -1) : a.localeCompare(b);
    });
  }
  const texFiles = () => sortedPaths().filter((p) => /\.(tex|ltx)$/i.test(p));

  function renderMainSelect() {
    const sel = $('mainFile');
    sel.textContent = '';
    sel.append(el('option', { value: '', textContent: 'Auto-detect' }));
    texFiles().forEach((p) => sel.append(el('option', { value: p, textContent: p })));
    sel.value = state.project.main && state.files.has(state.project.main) ? state.project.main : '';
  }

  function renderFileList() {
    const ul = $('fileList');
    ul.textContent = '';
    const canEdit = state.project.role !== 'viewer';
    sortedPaths().forEach((path) => {
      const li = el('li', { class: path === state.active ? 'active' : '', onclick: () => openFile(path) },
        el('span', { class: 'name', textContent: path, title: path }));
      if (path === state.project.main) li.append(el('span', { class: 'main-tag', textContent: 'main' }));
      if (canEdit) {
        li.append(el('span', { class: 'row-actions' },
          el('button', { textContent: 'rename', onclick: (e) => { e.stopPropagation(); renameFile(path); } }),
          el('button', { textContent: 'delete', onclick: (e) => { e.stopPropagation(); deleteFile(path); } })));
      }
      ul.append(li);
    });
  }

  // ---------- realtime connection ----------
  function wsUrl() { return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`; }
  function wsSend(obj) { if (state.ws && state.ws.readyState === 1) state.ws.send(JSON.stringify(obj)); }
  function closeSocket() {
    state.closing = true;
    clearTimeout(state.reconnectTimer);
    if (state.ws) { try { state.ws.close(); } catch (e) { /* ignore */ } }
    state.ws = null; state.connId = null;
  }

  function connect() {
    if (!state.project) return;
    state.closing = false;
    const ws = new WebSocket(wsUrl());
    state.ws = ws;
    $('connState').textContent = 'Connecting...';
    ws.onopen = () => wsSend({ t: 'join', project: state.project.id });
    ws.onmessage = (ev) => { let m; try { m = JSON.parse(ev.data); } catch (e) { return; } handleMessage(m); };
    ws.onclose = () => {
      if (state.closing || state.ws !== ws) return;
      $('connState').textContent = 'Disconnected - reconnecting... (your edits are kept)';
      state.users.clear(); renderPresence();
      state.retry += 1;
      state.reconnectTimer = setTimeout(connect, Math.min(10000, 500 * (2 ** Math.min(state.retry, 5))));
    };
  }

  function handleMessage(m) {
    switch (m.t) {
      case 'joined':
        state.retry = 0; state.connId = m.conn; state.role = m.role;
        $('connState').textContent = 'Connected';
        m.users.forEach((u) => state.users.set(u.conn, u));
        renderPresence();
        state.sessions.forEach((_s, path) => wsSend({ t: 'open', path }));
        state.wantOpen.forEach((path) => wsSend({ t: 'open', path }));
        break;
      case 'user-joined': state.users.set(m.conn, { conn: m.conn, user: m.user, role: m.role }); renderPresence(); break;
      case 'user-left': state.users.delete(m.conn); clearRemoteMark(m.conn); renderPresence(); break;
      case 'doc': onDoc(m); break;
      case 'open-failed': state.wantOpen.delete(m.path); toast(m.message); break;
      case 'ack': { const s = state.sessions.get(m.path); if (s) { s.ot.ack(m.version); updateSaveState(); scheduleAuto(); } break; }
      case 'op': { const s = state.sessions.get(m.path); if (s) { s.ot.remote(m.op, m.version); updateSaveState(); scheduleAuto(); } break; }
      case 'resync': { const s = state.sessions.get(m.path); if (s) { s.ot.resync(m.version, m.text); toast('Your editor was re-synchronised with the server.'); } break; }
      case 'doc-closed': closeSession(m.path); break;
      case 'presence': onPresence(m); break;
      case 'tree': refreshTree(m); break;
      case 'project': state.project.main = m.main; state.project.engine = m.engine; $('engine').value = m.engine || 'auto'; renderMainSelect(); renderFileList(); break;
      case 'project-deleted': toast('This project was deleted by its owner.', 6000); location.hash = ''; break;
      case 'compiled': onCompiledByOther(m); break;
      case 'error': toast(m.message, 5000); break;
      default: break;
    }
  }

  // ---------- documents ----------
  function onDoc(m) {
    state.wantOpen.delete(m.path);
    const existing = state.sessions.get(m.path);
    if (existing) { existing.ot.reconnect(m.version, m.text); updateSaveState(); return; }
    if (!window.CodeMirror) return;
    const doc = window.CodeMirror.Doc(m.text, 'stex');
    const s = { path: m.path, doc, marks: new Map() };
    s.ot = OT.createSession({
      version: m.version, text: m.text,
      send: (version, op) => wsSend({ t: 'op', path: m.path, version, op }),
      getText: () => doc.getValue(),
      applyRemote: (op) => applyOpToDoc(doc, op),
    });
    doc.on('change', (_d, ch) => {
      if (ch.origin === 'remote') return;
      const idx = doc.indexFromPos(ch.from);
      const removed = ch.removed.join('\n');
      const inserted = ch.text.join('\n');
      const op = [];
      if (removed) op.push({ d: removed, p: idx });
      if (inserted) op.push({ i: inserted, p: idx });
      if (op.length) { s.ot.local(op); updateSaveState(); }
    });
    state.sessions.set(m.path, s);
    if (state.active === m.path) activateSession(s);
  }

  function activateSession(s) {
    $('binaryView').hidden = true;
    $('editorHost').hidden = false;
    editor.swapDoc(s.doc);
    editor.refresh();
    editor.focus();
    state.users.forEach((u) => { if (u.presence) onPresence({ conn: u.conn, user: u.user, ...u.presence }); });
    updateSaveState();
  }

  function closeSession(path) {
    const s = state.sessions.get(path);
    if (!s) return;
    state.sessions.delete(path);
    if (state.active === path) {
      state.active = null;
      const next = state.files.has(path) ? path : texFiles()[0];
      if (next && next !== path) openFile(next);
    }
  }

  function updateSaveState() {
    const s = state.sessions.get(state.active);
    $('saveState').textContent = !s ? '' : s.ot.pending ? 'saving...' : (state.project.role === 'viewer' ? 'view only' : 'all changes saved');
  }

  async function openFile(path) {
    if (!state.files.has(path)) return;
    state.active = path;
    $('activeName').textContent = path;
    renderFileList();
    const info = state.files.get(path);
    if (!info.text) return showBinary(path);
    const s = state.sessions.get(path);
    if (s) return activateSession(s);
    state.wantOpen.add(path);
    wsSend({ t: 'open', path });
    return undefined;
  }

  async function showBinary(path) {
    $('editorHost').hidden = true;
    const view = $('binaryView');
    view.hidden = false; view.textContent = '';
    const mime = IMAGE_MIME[ext(path)];
    try {
      const f = await api('GET', `/api/projects/${state.project.id}/file?path=${encodeURIComponent(path)}`);
      if (mime && f.base64) view.append(el('img', { alt: path, src: `data:${mime};base64,${f.base64}` }));
      if (ext(path) === 'pdf' && f.base64) {
        const url = URL.createObjectURL(new Blob([Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0))], { type: 'application/pdf' }));
        view.append(el('iframe', { src: url, title: path, className: 'asset-pdf' }));
      }
      view.append(el('div', { textContent: `${path} is a binary file (${Math.round((state.files.get(path).size || 0) / 1024)} KB) and cannot be edited here.` }));
    } catch (e) { view.append(el('div', { textContent: e.message })); }
  }

  // ---------- collaborator cursors ----------
  function clearRemoteMark(conn) {
    state.sessions.forEach((s) => { const mk = s.marks.get(conn); if (mk) { mk.clear(); s.marks.delete(conn); } });
  }
  function onPresence(m) {
    const known = state.users.get(m.conn) || { conn: m.conn, user: m.user };
    known.presence = { path: m.path, anchor: m.anchor, head: m.head };
    state.users.set(m.conn, known);
    clearRemoteMark(m.conn);
    const s = state.sessions.get(m.path);
    if (!s || !m.user) return;
    const pos = s.doc.posFromIndex(Math.min(m.head, s.doc.getValue().length));
    const color = m.user.color || '#e6194b';
    const widget = el('span', { class: 'remote-cursor' }, el('span', { class: 'name', textContent: m.user.username }));
    widget.style.borderColor = color; widget.firstChild.style.background = color;
    s.marks.set(m.conn, s.doc.setBookmark(pos, { widget, insertLeft: true }));
  }
  function sendPresence() {
    if (!state.active || !editor || editor.fake || !state.sessions.has(state.active)) return;
    const doc = editor.getDoc();
    wsSend({ t: 'presence', path: state.active, anchor: doc.indexFromPos(doc.getCursor('anchor')), head: doc.indexFromPos(doc.getCursor('head')) });
  }
  function renderPresence() {
    const box = $('presence');
    box.textContent = '';
    const seen = new Set();
    state.users.forEach((u) => {
      if (!u.user || seen.has(u.user.id)) return;
      seen.add(u.user.id);
      const a = el('div', { class: 'avatar', textContent: u.user.username.slice(0, 1).toUpperCase(), title: u.user.username });
      a.style.background = u.user.color;
      box.append(a);
    });
  }

  // ---------- files ----------
  async function refreshTree(ev) {
    try {
      const list = await api('GET', `/api/projects/${state.project.id}/files`);
      state.files = new Map(list.map((f) => [f.path, f]));
      if (ev && ev.event === 'renamed') { const s = state.sessions.get(ev.path); if (s) closeSession(ev.path); if (state.active === ev.path) openFile(ev.to); }
      if (ev && ev.event === 'deleted') closeSession(ev.path);
      if (state.active && !state.files.has(state.active)) { state.active = null; const n = texFiles()[0]; if (n) openFile(n); }
      renderMainSelect(); renderFileList();
    } catch (e) { /* ignore */ }
  }
  async function newFile() {
    const name = prompt('New file name (folders allowed, e.g. chapters/intro.tex):', 'new.tex');
    const p = name && normalisePath(name);
    if (!p) return;
    await api('PUT', `/api/projects/${state.project.id}/file`, { path: p, text: '' });
    await refreshTree();
    openFile(p);
  }
  async function renameFile(path) {
    const next = prompt('Rename to:', path);
    const p = next && normalisePath(next);
    if (!p || p === path) return;
    try { await api('POST', `/api/projects/${state.project.id}/rename`, { from: path, to: p }); } catch (e) { toast(e.message); }
  }
  async function deleteFile(path) {
    if (!confirm(`Delete ${path}?`)) return;
    try { await api('DELETE', `/api/projects/${state.project.id}/file?path=${encodeURIComponent(path)}`); } catch (e) { toast(e.message); }
  }

  // ---------- importing ----------
  /** Zip files are unpacked by the server (so templates import the same way from the web, CLI and VS Code). */
  async function uploadZip(file, forNewProject) {
    const buffer = await file.arrayBuffer();
    if (forNewProject) {
      const name = encodeURIComponent($('newName').value || file.name.replace(/\.zip$/i, ''));
      const p = await apiRaw(`/api/projects/import-zip?name=${name}`, buffer);
      $('newDialog').close();
      if (p.skipped && p.skipped.length) toast(`Skipped: ${p.skipped.join(', ')}`, 6000);
      location.hash = `#/p/${p.id}`;
      return;
    }
    if (!state.project || state.project.role === 'viewer') throw new Error('You have view-only access.');
    const r = await apiRaw(`/api/projects/${state.project.id}/import-zip`, buffer);
    await refreshTree();
    const detail = await api('GET', `/api/projects/${state.project.id}`);
    state.project.main = detail.main; renderMainSelect(); renderFileList();
    toast(`Imported ${r.imported} file(s)${r.skipped && r.skipped.length ? `, skipped ${r.skipped.length}` : ''}`);
  }
  async function entriesFromFileList(list) {
    const arr = [...list];
    const rels = arr.map((f) => f.webkitRelativePath || f.name);
    const tops = new Set(rels.map((r) => r.split('/')[0]));
    const strip = tops.size === 1 && rels.every((r) => r.includes('/')) ? `${[...tops][0]}/` : '';
    const out = [];
    for (let i = 0; i < arr.length; i += 1) { const rel = strip ? rels[i].slice(strip.length) : rels[i]; out.push(entryFromBytes(rel, new Uint8Array(await arr[i].arrayBuffer()))); }
    return out;
  }
  async function readDropped(items) {
    const found = [];
    const walk = async (entry, prefix) => {
      if (entry.isFile) found.push({ file: await new Promise((res, rej) => entry.file(res, rej)), rel: prefix + entry.name });
      else if (entry.isDirectory) {
        const reader = entry.createReader();
        let batch;
        do { batch = await new Promise((res, rej) => reader.readEntries(res, rej)); for (const c of batch) await walk(c, `${prefix}${entry.name}/`); } while (batch.length);
      }
    };
    for (const it of items) { const e = it.webkitGetAsEntry && it.webkitGetAsEntry(); if (e) await walk(e, ''); }
    const out = [];
    for (const { file, rel } of found) out.push(entryFromBytes(rel, new Uint8Array(await file.arrayBuffer())));
    return out;
  }
  async function deliverImport(entries, name) {
    const clean = entries.filter((e) => normalisePath(e.path));
    if (!clean.length) return toast('Nothing to import');
    if (state.uploadTarget === 'new') return createFromEntries(clean, name);
    if (!state.project || state.project.role === 'viewer') return toast('You have view-only access.');
    const r = await api('POST', `/api/projects/${state.project.id}/import`, { files: clean });
    await refreshTree();
    toast(`Imported ${r.imported} file(s)`);
    const detail = await api('GET', `/api/projects/${state.project.id}`);
    state.project.main = detail.main; renderMainSelect(); renderFileList();
    return undefined;
  }
  async function guarded(fn) { try { setStatus('Importing...'); await fn(); } catch (e) { toast(e.message || String(e), 6000); } finally { setStatus('Ready'); } }

  // ---------- compile ----------
  function selectTab(name) {
    document.querySelectorAll('.tab[data-tab]').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
    ['pdf', 'problems', 'log'].forEach((n) => { $(`tab-${n}`).hidden = n !== name; });
  }
  function clearOutput() {
    $('pdfFrame').hidden = true; $('pdfFrame').removeAttribute('src'); $('pdfEmpty').hidden = false;
    $('pdfEmpty').textContent = 'Press Compile to build your PDF.';
    $('pdfDownload').hidden = true; $('pdfOpen').hidden = true;
    $('problemList').textContent = ''; $('logView').textContent = ''; $('problemCount').hidden = true;
  }
  function showPdf(url, main) {
    $('pdfFrame').src = url; $('pdfFrame').hidden = false; $('pdfEmpty').hidden = true;
    $('pdfDownload').href = url; $('pdfDownload').download = `${(main || 'document').replace(/\.[^./]+$/, '')}.pdf`;
    $('pdfOpen').href = url; $('pdfDownload').hidden = false; $('pdfOpen').hidden = false;
  }
  function renderResult(r) {
    const list = $('problemList');
    list.textContent = '';
    const shown = r.diagnostics.filter((d) => d.severity !== 'info');
    shown.forEach((d) => {
      const li = el('li', {}, el('div', {}, el('span', { class: `sev ${d.severity}`, textContent: d.severity }), el('span', { textContent: d.count > 1 ? `${d.message} (x${d.count})` : d.message })));
      if (d.file) li.append(el('div', { class: 'where', textContent: `${d.file}${d.line ? `:${d.line}` : ''}` }));
      if (d.context) li.append(el('div', { class: 'ctx', textContent: d.context }));
      if (d.hint) li.append(el('div', { class: 'hintline', textContent: d.hint }));
      if (d.file && state.files.has(d.file)) li.addEventListener('click', () => gotoLine(d.file, d.line));
      list.append(li);
    });
    if (!shown.length) list.append(el('li', { textContent: 'No errors or warnings.' }));
    const errors = shown.filter((d) => d.severity === 'error').length;
    $('problemCount').hidden = errors === 0; $('problemCount').textContent = String(errors);
    $('logView').textContent = r.log || '';
    if (r.pdfUrl) showPdf(r.pdfUrl, r.main);
    else { $('pdfFrame').hidden = true; $('pdfEmpty').hidden = false; $('pdfEmpty').textContent = 'No PDF was produced. See the Problems tab.'; }
    selectTab(errors && !r.hasPdf ? 'problems' : 'pdf');
  }
  async function gotoLine(path, line) {
    await openFile(path);
    const go = () => { if (line && editor && !editor.fake) { editor.setCursor({ line: Math.max(0, line - 1), ch: 0 }); editor.focus(); } };
    if (state.sessions.has(path)) go(); else setTimeout(go, 400);
  }
  async function compile() {
    if (state.compiling || !state.project) return;
    state.compiling = true;
    const btn = $('btnCompile');
    btn.disabled = true; btn.textContent = 'Compiling...'; $('btnStop').hidden = false;
    setStatus('Compiling...');
    try {
      const r = await api('POST', `/api/projects/${state.project.id}/compile`, { main: state.project.main || undefined, engine: $('engine').value === 'auto' ? undefined : $('engine').value });
      renderResult(r);
      const errs = r.diagnostics.filter((d) => d.severity === 'error').length;
      if (r.cancelled) setStatus('Compile stopped'); else setStatus(r.ok ? `Compiled ${r.main} with ${r.engine} in ${(r.durationMs / 1000).toFixed(1)} s` : `${errs} error(s) in ${r.main} (${r.engine})`);
    } catch (e) { setStatus('Compile failed'); toast(e.message, 7000); } finally { state.compiling = false; btn.disabled = false; btn.textContent = 'Compile'; $('btnStop').hidden = true; }
  }
  function onCompiledByOther(m) {
    if (m.by && m.by.id === (state.user && state.user.id)) return;
    toast(`${m.by ? m.by.username : 'Someone'} compiled the project${m.ok ? '' : ` (${m.errors} error(s))`}`);
    if (m.ok) showPdf(`/api/projects/${state.project.id}/build/pdf?v=${Date.parse(m.at)}`, state.project.main);
  }

  // ---------- sharing ----------
  async function openShare() {
    const d = await api('GET', `/api/projects/${state.project.id}`);
    state.project = { ...state.project, ...d };
    const isOwner = d.role === 'owner';
    $('ownerTools').hidden = !isOwner;
    const ml = $('memberList');
    ml.textContent = '';
    d.members.forEach((m) => {
      const li = el('li', {}, el('div', { class: 'avatar', textContent: m.user.username.slice(0, 1).toUpperCase() }), el('span', { class: 'grow', textContent: m.user.username }));
      li.firstChild.style.background = m.user.color;
      if (m.role === 'owner' || !isOwner) li.append(el('span', { class: 'muted', textContent: m.role }));
      else {
        const sel = el('select', {}, el('option', { value: 'editor', textContent: 'Can edit' }), el('option', { value: 'viewer', textContent: 'Can view' }));
        sel.value = m.role;
        sel.addEventListener('change', async () => { await api('POST', `/api/projects/${d.id}/members`, { username: m.user.username, role: sel.value }); });
        li.append(sel, el('button', { class: 'btn small', textContent: 'Remove', onclick: async () => { await api('DELETE', `/api/projects/${d.id}/members/${m.user.id}`); openShare(); } }));
      }
      ml.append(li);
    });
    const ll = $('linkList');
    ll.textContent = '';
    d.shareLinks.forEach((l) => {
      const url = `${location.origin}/#join=${l.token}`;
      ll.append(el('li', {}, el('span', { class: 'grow', textContent: `${l.role === 'editor' ? 'Edit' : 'View'} link: ${url}`, title: url }),
        el('button', { class: 'btn small', textContent: 'Copy', onclick: async () => { try { await navigator.clipboard.writeText(url); toast('Link copied'); } catch (e) { prompt('Copy this link:', url); } } }),
        el('button', { class: 'btn small', textContent: 'Revoke', onclick: async () => { await api('DELETE', `/api/projects/${d.id}/share/${l.token}`); openShare(); } })));
    });
    if (!$('shareDialog').open) $('shareDialog').showModal();
  }

  // ---------- download, copy, maintenance ----------
  async function copyProject(id, name) {
    const n = prompt('Name for the copy:', `${name} (copy)`);
    if (!n) return;
    const p = await api('POST', `/api/projects/${id}/copy`, { name: n });
    toast('Copied. Opening your copy...');
    location.hash = `#/p/${p.id}`;
  }
  async function moreAction(kind) {
    const id = state.project.id;
    try {
      if (kind === 'sources') downloadUrl(`/api/projects/${id}/archive.zip`);
      else if (kind === 'outputs') downloadUrl(`/api/projects/${id}/build/outputs.zip`);
      else if (kind === 'copy') await copyProject(id, state.project.name);
      else if (kind === 'clear') {
        if (state.project.role === 'viewer') return toast('You have view-only access.');
        if (!confirm('Delete the build cache? The next compile starts from scratch (fixes stale-file problems).')) return;
        await api('POST', `/api/projects/${id}/clear-cache`, {});
        clearOutput();
        toast('Build cache cleared.');
      }
    } catch (e) { toast(e.message, 6000); }
    return undefined;
  }
  async function stopCompile() {
    try { await api('POST', `/api/projects/${state.project.id}/compile/cancel`, {}); } catch (e) { toast(e.message); }
  }
  const scheduleAuto = debounce(() => { if ($('autoCompile').checked && !state.compiling && state.project && !$('editorView').hidden) compile(); }, 2500);

  // ---------- wiring ----------
  function wire() {
    document.querySelectorAll('[data-auth]').forEach((t) => t.addEventListener('click', () => setAuthMode(t.dataset.auth)));
    $('authSubmit').addEventListener('click', submitAuth);
    ['authUser', 'authPass'].forEach((id) => $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') submitAuth(); }));
    $('btnLogout').addEventListener('click', logout);
    $('btnNewProject').addEventListener('click', openNewDialog);
    $('btnJoin').addEventListener('click', () => { const m = /([a-f0-9]{20,})\s*$/.exec($('joinInput').value); if (m) { state.pendingJoin = m[1]; route(); } else toast('That does not look like a share link.'); });
    $('newBlank').addEventListener('click', async () => { const p = await api('POST', '/api/projects', { name: $('newName').value || 'Untitled project' }); $('newDialog').close(); location.hash = `#/p/${p.id}`; });
    $('newZip').addEventListener('click', () => { state.uploadTarget = 'new'; $('zipInput').click(); });
    $('btnBack').addEventListener('click', () => { location.hash = ''; });
    $('btnShare').addEventListener('click', openShare);
    $('btnInvite').addEventListener('click', async () => { try { await api('POST', `/api/projects/${state.project.id}/members`, { username: $('inviteUser').value, role: $('inviteRole').value }); $('inviteUser').value = ''; openShare(); } catch (e) { toast(e.message); } });
    document.querySelectorAll('[data-link]').forEach((b) => b.addEventListener('click', async () => { await api('POST', `/api/projects/${state.project.id}/share`, { role: b.dataset.link }); openShare(); }));
    $('btnCompile').addEventListener('click', compile);
    $('btnNewFile').addEventListener('click', newFile);
    $('btnStop').addEventListener('click', stopCompile);
    try { $('autoCompile').checked = localStorage.getItem('texforge.auto') === '1'; } catch (e) { /* ignore */ }
    $('autoCompile').addEventListener('change', (e) => { try { localStorage.setItem('texforge.auto', e.target.checked ? '1' : '0'); } catch (err) { /* ignore */ } if (e.target.checked) scheduleAuto(); });
    const more = $('moreMenu');
    $('btnMore').addEventListener('click', (e) => { const r = e.currentTarget.getBoundingClientRect(); more.style.top = `${r.bottom + 4}px`; more.style.left = `${Math.max(8, r.left - 160)}px`; more.hidden = !more.hidden; e.stopPropagation(); });
    more.addEventListener('click', (e) => { const k = e.target.dataset && e.target.dataset.more; if (k) moreAction(k); });
    document.addEventListener('click', () => { more.hidden = true; });
    $('engine').addEventListener('change', async (e) => { try { await api('PATCH', `/api/projects/${state.project.id}`, { engine: e.target.value }); } catch (err) { toast(err.message); } });
    $('mainFile').addEventListener('change', async (e) => { try { await api('PATCH', `/api/projects/${state.project.id}`, { main: e.target.value }); } catch (err) { toast(err.message); } });
    document.querySelectorAll('.tab[data-tab]').forEach((t) => t.addEventListener('click', () => selectTab(t.dataset.tab)));
    document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));
    window.addEventListener('hashchange', route);

    const menu = $('uploadMenu');
    $('btnUpload').addEventListener('click', (e) => { const r = e.currentTarget.getBoundingClientRect(); menu.style.top = `${r.bottom + 4}px`; menu.style.left = `${Math.max(8, r.left - 120)}px`; menu.hidden = !menu.hidden; e.stopPropagation(); });
    document.addEventListener('click', () => { menu.hidden = true; });
    menu.addEventListener('click', (e) => { const pick = e.target.dataset && e.target.dataset.pick; if (!pick) return; state.uploadTarget = 'project'; $({ files: 'fileInput', folder: 'folderInput', zip: 'zipInput' }[pick]).click(); });
    const done = (e) => { e.target.value = ''; };
    $('fileInput').addEventListener('change', (e) => guarded(async () => deliverImport(await entriesFromFileList(e.target.files))).then(() => done(e)));
    $('folderInput').addEventListener('change', (e) => guarded(async () => deliverImport(await entriesFromFileList(e.target.files))).then(() => done(e)));
    $('zipInput').addEventListener('change', (e) => guarded(async () => uploadZip(e.target.files[0], state.uploadTarget === 'new')).then(() => done(e)));

    let depth = 0;
    window.addEventListener('dragenter', (e) => { if (!$('editorView').hidden && e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { depth += 1; document.body.classList.add('dragging'); } });
    window.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) document.body.classList.remove('dragging'); });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => {
      e.preventDefault(); depth = 0; document.body.classList.remove('dragging');
      if ($('editorView').hidden || !e.dataTransfer) return;
      const dt = e.dataTransfer;
      state.uploadTarget = 'project';
      guarded(async () => {
        const items = [...(dt.items || [])];
        const hasDirs = items.some((i) => i.webkitGetAsEntry && i.webkitGetAsEntry() && i.webkitGetAsEntry().isDirectory);
        const zips = [...dt.files].filter((f) => /\.zip$/i.test(f.name));
        if (zips.length === 1 && dt.files.length === 1) return uploadZip(zips[0], false);
        if (hasDirs) return deliverImport(await readDropped(items));
        return deliverImport(await entriesFromFileList(dt.files));
      });
    });
    document.addEventListener('keydown', (e) => {
      if ($('editorView').hidden) return;
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); compile(); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); toast('Changes are saved automatically'); }
    });
  }

  async function boot() {
    wire();
    await loadLibraries();
    try {
      state.config = await api('GET', '/api/config');
      const status = await api('GET', '/api/auth/status');
      state.user = status.user;
      state.config.firstUser = status.signupOpen && !state.config.signupOpen;
      state.config.signupOpen = status.signupOpen;
    } catch (e) { document.body.textContent = `Cannot reach the TexForge server: ${e.message}`; return; }
    setAuthMode(state.config.signupOpen && !state.user ? 'login' : 'login');
    route();
  }

  boot();
}());
