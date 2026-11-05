/* TexForge web UI - plain JavaScript, no build step. Talks to the same /api used by the CLI and VS Code extension. */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const TEXT_EXT = new Set(['tex', 'ltx', 'bib', 'sty', 'cls', 'clo', 'bst', 'bbx', 'cbx', 'lbx', 'def', 'cfg', 'fd', 'dtx', 'ins', 'ist', 'txt', 'md', 'csv', 'tsv', 'json', 'tikz', 'pgf', 'svg', 'bbl', 'ldf']);
  const IMAGE_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp' };
  const FALLBACK_MAIN = '\\documentclass{article}\n\\begin{document}\nHello, TexForge!\n\\end{document}\n';

  const state = {
    name: 'Untitled project',
    files: new Map(), // path -> { text } | { base64 }
    active: null,
    main: '',
    engine: 'auto',
    config: { engines: ['pdflatex', 'xelatex', 'lualatex'], shellEscapeAllowed: false, limits: { maxFiles: 500, maxFileBytes: 20971520, maxTotalBytes: 41943040 } },
    token: '',
    compiling: false,
    lastResult: null,
  };

  // ---------- small utilities ----------
  const ext = (p) => { const b = p.split('/').pop(); const i = b.lastIndexOf('.'); return i <= 0 ? '' : b.slice(i + 1).toLowerCase(); };
  const isText = (p) => TEXT_EXT.has(ext(p));
  const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

  function toast(msg, ms = 3500) {
    const el = $('toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toast.t);
    toast.t = setTimeout(() => { el.hidden = true; }, ms);
  }
  function setStatus(msg) { $('status').textContent = msg; }

  function bytesToBase64(bytes) {
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    return btoa(bin);
  }
  function base64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  }
  function entryFromBytes(path, bytes) {
    if (isText(path)) {
      try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) }; } catch (e) { /* binary */ }
    }
    return { base64: bytesToBase64(bytes) };
  }

  function normalisePath(p) {
    const parts = String(p).replace(/\\/g, '/').split('/').filter((s) => s && s !== '.');
    if (!parts.length || parts.some((s) => s === '..')) return null;
    return parts.join('/');
  }

  // ---------- persistence (IndexedDB, so images and big projects survive reloads) ----------
  const store = {
    open() {
      return new Promise((resolve, reject) => {
        if (!window.indexedDB) return reject(new Error('IndexedDB unavailable'));
        const req = indexedDB.open('texforge', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('kv');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    },
    async get(key) {
      const db = await this.open();
      return new Promise((resolve, reject) => {
        const r = db.transaction('kv').objectStore('kv').get(key);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    },
    async set(key, value) {
      const db = await this.open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    },
  };

  const saveNow = async () => {
    try {
      await store.set('project', {
        name: state.name, active: state.active, main: state.main, engine: state.engine,
        files: [...state.files.entries()].map(([path, v]) => ({ path, ...v })),
      });
      $('saveState').textContent = 'saved locally';
    } catch (e) {
      $('saveState').textContent = 'not saved (browser storage unavailable)';
    }
  };
  const saveSoon = debounce(saveNow, 700);
  function markDirty() { $('saveState').textContent = 'editing...'; saveSoon(); }

  // ---------- editor (CodeMirror 5 if the CDN loaded, plain textarea otherwise) ----------
  let editor;
  function createEditor() {
    const host = $('editorHost');
    if (window.CodeMirror) {
      const dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
      const cm = window.CodeMirror(host, {
        value: '', mode: 'stex', lineNumbers: true, lineWrapping: true, indentUnit: 2, tabSize: 2,
        theme: dark ? 'material-darker' : 'default',
        extraKeys: {
          'Ctrl-Enter': () => compile(), 'Cmd-Enter': () => compile(),
          'Ctrl-S': () => { saveNow(); toast('Saved locally'); }, 'Cmd-S': () => { saveNow(); toast('Saved locally'); },
        },
      });
      return {
        getValue: () => cm.getValue(),
        setValue: (v) => cm.setValue(v),
        onChange: (fn) => cm.on('change', (_i, change) => { if (change.origin !== 'setValue') fn(); }),
        focus: () => cm.focus(),
        goto: (line) => { const l = Math.max(0, line - 1); cm.setCursor({ line: l, ch: 0 }); cm.scrollIntoView({ line: l, ch: 0 }, 120); cm.focus(); },
        markLines: (lines) => {
          for (let i = 0; i < cm.lineCount(); i += 1) cm.removeLineClass(i, 'background', 'cm-error-line');
          lines.forEach((n) => { if (n >= 1 && n <= cm.lineCount()) cm.addLineClass(n - 1, 'background', 'cm-error-line'); });
        },
        show: () => cm.refresh(),
      };
    }
    const ta = document.createElement('textarea');
    ta.className = 'fallback';
    ta.spellcheck = false;
    host.appendChild(ta);
    ta.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); compile(); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveNow(); toast('Saved locally'); }
    });
    return {
      getValue: () => ta.value,
      setValue: (v) => { ta.value = v; },
      onChange: (fn) => ta.addEventListener('input', fn),
      focus: () => ta.focus(),
      goto: (line) => {
        const lines = ta.value.split('\n');
        let pos = 0;
        for (let i = 0; i < Math.min(line - 1, lines.length); i += 1) pos += lines[i].length + 1;
        ta.focus(); ta.setSelectionRange(pos, pos);
      },
      markLines: () => {},
      show: () => {},
    };
  }

  // ---------- project / file operations ----------
  function sortedPaths() {
    return [...state.files.keys()].sort((a, b) => {
      const da = a.includes('/'), db = b.includes('/');
      if (da !== db) return da ? 1 : -1;
      return a.localeCompare(b);
    });
  }

  function texFiles() { return sortedPaths().filter((p) => ['tex', 'ltx'].includes(ext(p))); }

  function renderMainSelect() {
    const sel = $('mainFile');
    const current = state.main && state.files.has(state.main) ? state.main : '';
    state.main = current;
    sel.textContent = '';
    const auto = document.createElement('option');
    auto.value = ''; auto.textContent = 'Auto-detect';
    sel.appendChild(auto);
    texFiles().forEach((p) => {
      const o = document.createElement('option');
      o.value = p; o.textContent = p;
      sel.appendChild(o);
    });
    sel.value = current;
  }

  function renderFileList() {
    const ul = $('fileList');
    ul.textContent = '';
    sortedPaths().forEach((path) => {
      const li = document.createElement('li');
      if (path === state.active) li.className = 'active';
      const name = document.createElement('span');
      name.className = 'name'; name.textContent = path; name.title = path;
      li.appendChild(name);
      if (path === state.main) {
        const tag = document.createElement('span');
        tag.className = 'main-tag'; tag.textContent = 'main';
        li.appendChild(tag);
      }
      const actions = document.createElement('span');
      actions.className = 'row-actions';
      const mk = (label, title, fn) => {
        const b = document.createElement('button');
        b.textContent = label; b.title = title;
        b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
        return b;
      };
      actions.appendChild(mk('rename', 'Rename', () => renameFile(path)));
      actions.appendChild(mk('delete', 'Delete', () => deleteFile(path)));
      li.appendChild(actions);
      li.addEventListener('click', () => openFile(path));
      ul.appendChild(li);
    });
  }

  let loadingFile = false;
  function openFile(path) {
    if (!state.files.has(path)) return;
    state.active = path;
    $('activeName').textContent = path;
    const entry = state.files.get(path);
    const binary = $('binaryView');
    if (typeof entry.text === 'string') {
      binary.hidden = true;
      $('editorHost').hidden = false;
      loadingFile = true;
      editor.setValue(entry.text);
      loadingFile = false;
      editor.show();
    } else {
      $('editorHost').hidden = true;
      binary.hidden = false;
      binary.textContent = '';
      const mime = IMAGE_MIME[ext(path)];
      const msg = document.createElement('div');
      msg.textContent = `${path} is a binary file (${Math.round((entry.base64.length * 3) / 4 / 1024)} KB) and cannot be edited here.`;
      if (mime) {
        const img = document.createElement('img');
        img.alt = path;
        img.src = `data:${mime};base64,${entry.base64}`;
        binary.appendChild(img);
      }
      binary.appendChild(msg);
    }
    renderFileList();
  }

  function addFile(path, entry, { open = false } = {}) {
    const p = normalisePath(path);
    if (!p) { toast(`Skipped invalid path: ${path}`); return null; }
    if (/(^|\/)\.?latexmkrc$/i.test(p)) { toast('latexmkrc files are not allowed (they can run code).'); return null; }
    state.files.set(p, entry);
    if (open) openFile(p);
    return p;
  }

  function newFile() {
    const name = prompt('New file name (use folders like chapters/intro.tex):', 'new.tex');
    if (!name) return;
    const p = addFile(name, { text: '' }, { open: true });
    if (p) { renderMainSelect(); renderFileList(); markDirty(); }
  }

  function renameFile(path) {
    const next = prompt('Rename to:', path);
    if (!next || next === path) return;
    const p = normalisePath(next);
    if (!p) return toast('Invalid file name');
    if (state.files.has(p)) return toast('A file with that name already exists');
    const entry = state.files.get(path);
    if (state.active === path && typeof entry.text === 'string') entry.text = editor.getValue();
    state.files.delete(path);
    state.files.set(p, entry);
    if (state.main === path) state.main = p;
    if (state.active === path) state.active = p;
    renderMainSelect(); openFile(p); markDirty();
  }

  function deleteFile(path) {
    if (!confirm(`Delete ${path}?`)) return;
    state.files.delete(path);
    if (state.main === path) state.main = '';
    if (state.active === path) {
      state.active = texFiles()[0] || sortedPaths()[0] || null;
    }
    renderMainSelect();
    if (state.active) openFile(state.active); else { editor.setValue(''); $('activeName').textContent = '-'; renderFileList(); }
    markDirty();
  }

  function replaceProject(name, files, main, engine) {
    state.name = name || 'Untitled project';
    state.files = new Map();
    files.forEach((f) => {
      const entry = typeof f.text === 'string' ? { text: f.text } : { base64: f.base64 };
      state.files.set(f.path, entry);
    });
    state.main = main && state.files.has(main) ? main : '';
    state.engine = engine || 'auto';
    $('projectName').value = state.name;
    $('engine').value = state.engine;
    state.lastResult = null;
    clearOutput();
    renderMainSelect();
    const first = state.main || texFiles()[0] || sortedPaths()[0];
    if (first) openFile(first); else renderFileList();
    markDirty();
  }

  function syncActiveText() {
    if (state.active && state.files.has(state.active)) {
      const entry = state.files.get(state.active);
      if (typeof entry.text === 'string') entry.text = editor.getValue();
    }
  }

  // ---------- importing uploads ----------
  async function importZip(file) {
    if (!window.JSZip) throw new Error('Zip support could not be loaded (offline?). Upload the files individually instead.');
    const zip = await window.JSZip.loadAsync(file);
    const entries = [];
    zip.forEach((relPath, zobj) => { if (!zobj.dir) entries.push([relPath, zobj]); });
    const usable = entries.filter(([p]) => !p.startsWith('__MACOSX/') && !p.split('/').pop().startsWith('._') && p.split('/').pop() !== '.DS_Store');
    const tops = new Set(usable.map(([p]) => p.split('/')[0]));
    const strip = tops.size === 1 && usable.every(([p]) => p.includes('/')) ? `${[...tops][0]}/` : '';
    const out = [];
    for (const [p, zobj] of usable) {
      const rel = strip ? p.slice(strip.length) : p;
      out.push({ path: rel, ...entryFromBytes(rel, await zobj.async('uint8array')) });
    }
    return { files: out, name: file.name.replace(/\.zip$/i, '') };
  }

  async function filesFromFileList(list) {
    const arr = [...list];
    const rels = arr.map((f) => f.webkitRelativePath || f.name);
    const tops = new Set(rels.map((r) => r.split('/')[0]));
    const strip = tops.size === 1 && rels.every((r) => r.includes('/')) ? `${[...tops][0]}/` : '';
    const out = [];
    for (let i = 0; i < arr.length; i += 1) {
      const rel = strip ? rels[i].slice(strip.length) : rels[i];
      out.push({ path: rel, ...entryFromBytes(rel, new Uint8Array(await arr[i].arrayBuffer())) });
    }
    return out;
  }

  async function readDroppedItems(items) {
    const files = [];
    const walk = async (entry, prefix) => {
      if (entry.isFile) {
        const file = await new Promise((res, rej) => entry.file(res, rej));
        files.push({ file, rel: prefix + entry.name });
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        let batch;
        do {
          batch = await new Promise((res, rej) => reader.readEntries(res, rej));
          for (const child of batch) await walk(child, `${prefix}${entry.name}/`);
        } while (batch.length);
      }
    };
    for (const it of items) {
      const entry = it.webkitGetAsEntry && it.webkitGetAsEntry();
      if (entry) await walk(entry, '');
    }
    return files;
  }

  async function importIncoming(fileEntries, suggestedName) {
    const incoming = fileEntries.filter((f) => normalisePath(f.path));
    if (!incoming.length) return toast('Nothing to import');
    const total = incoming.reduce((n, f) => n + (f.text ? new Blob([f.text]).size : Math.floor((f.base64.length * 3) / 4)), 0);
    if (incoming.length > state.config.limits.maxFiles || total > state.config.limits.maxTotalBytes) {
      return toast('That upload is larger than this server accepts for one project.');
    }
    let replace = state.files.size === 0;
    if (!replace) {
      replace = confirm('Replace the current project with the uploaded files?\n\nOK = replace, Cancel = add them to the current project.');
    }
    syncActiveText();
    if (replace) {
      const guess = core_detectMain(incoming);
      replaceProject(suggestedName || state.name, incoming, guess, 'auto');
    } else {
      incoming.forEach((f) => addFile(f.path, typeof f.text === 'string' ? { text: f.text } : { base64: f.base64 }));
      renderMainSelect(); renderFileList(); markDirty();
    }
    toast(`Imported ${incoming.length} file(s)`);
  }

  // Mirrors detectMainFile() in src/core/files.js (kept small on purpose).
  function core_detectMain(files) {
    let best = null, bestScore = -Infinity;
    files.forEach((f) => {
      if (!['tex', 'ltx'].includes(ext(f.path)) || typeof f.text !== 'string') return;
      const body = f.text.split(/\r?\n/).filter((l) => !/^\s*%/.test(l)).join('\n');
      if (!/\\documentclass/.test(body)) return;
      let s = 100;
      if (/\\begin\{document\}/.test(body)) s += 50;
      s -= (f.path.split('/').length - 1) * 10;
      if (f.path.split('/').pop().toLowerCase() === 'main.tex') s += 30;
      if (s > bestScore) { best = f.path; bestScore = s; }
    });
    return best || '';
  }

  async function handleImport(promiseFactory) {
    try { setStatus('Importing...'); await promiseFactory(); } catch (e) { toast(e.message || String(e), 6000); } finally { setStatus('Ready'); }
  }

  // ---------- server API ----------
  async function api(route, options = {}) {
    const headers = { ...(options.body ? { 'Content-Type': 'application/json' } : {}) };
    if (state.token) headers.Authorization = `Bearer ${state.token}`;
    const res = await fetch(route, { ...options, headers });
    if (res.status === 401) {
      await askToken();
      throw new Error('This server requires an access token.');
    }
    return res;
  }

  function askToken() {
    return new Promise((resolve) => {
      const dlg = $('tokenDialog');
      $('tokenSave').onclick = () => {
        state.token = $('tokenInput').value.trim();
        try { localStorage.setItem('texforge.token', state.token); } catch (e) { /* ignore */ }
        dlg.close(); resolve();
      };
      dlg.addEventListener('close', () => resolve(), { once: true });
      dlg.showModal();
    });
  }

  // ---------- output panel ----------
  function selectTab(name) {
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
    ['pdf', 'problems', 'log'].forEach((n) => { $(`tab-${n}`).hidden = n !== name; });
  }

  function clearOutput() {
    $('pdfFrame').hidden = true; $('pdfFrame').removeAttribute('src');
    $('pdfEmpty').hidden = false;
    $('pdfDownload').hidden = true; $('pdfOpen').hidden = true;
    $('problemList').textContent = ''; $('logView').textContent = '';
    $('problemCount').hidden = true;
    editor.markLines([]);
  }

  function renderResult(result) {
    state.lastResult = result;
    const list = $('problemList');
    list.textContent = '';
    const shown = result.diagnostics.filter((d) => d.severity !== 'info');
    shown.forEach((d) => {
      const li = document.createElement('li');
      const head = document.createElement('div');
      const sev = document.createElement('span');
      sev.className = `sev ${d.severity}`; sev.textContent = d.severity;
      const msg = document.createElement('span');
      msg.textContent = d.count > 1 ? `${d.message} (x${d.count})` : d.message;
      head.append(sev, msg);
      li.appendChild(head);
      if (d.file) {
        const where = document.createElement('div');
        where.className = 'where'; where.textContent = `${d.file}${d.line ? `:${d.line}` : ''}`;
        li.appendChild(where);
      }
      if (d.context) {
        const ctx = document.createElement('div');
        ctx.className = 'ctx'; ctx.textContent = d.context;
        li.appendChild(ctx);
      }
      if (d.hint) {
        const h = document.createElement('div');
        h.className = 'hintline'; h.textContent = d.hint;
        li.appendChild(h);
      }
      if (d.file && state.files.has(d.file)) {
        li.addEventListener('click', () => { openFile(d.file); if (d.line) editor.goto(d.line); });
      }
      list.appendChild(li);
    });
    if (!shown.length) {
      const li = document.createElement('li');
      li.textContent = 'No errors or warnings.';
      list.appendChild(li);
    }
    const errors = shown.filter((d) => d.severity === 'error').length;
    const badge = $('problemCount');
    badge.hidden = errors === 0; badge.textContent = String(errors);
    $('logView').textContent = result.log || '';

    if (result.pdfUrl) {
      const url = `${result.pdfUrl}?t=${Date.now()}`;
      const frame = $('pdfFrame');
      frame.src = url; frame.hidden = false;
      $('pdfEmpty').hidden = true;
      $('pdfDownload').href = url; $('pdfDownload').download = `${(result.main || 'document').replace(/\.[^./]+$/, '')}.pdf`;
      $('pdfOpen').href = url;
      $('pdfDownload').hidden = false; $('pdfOpen').hidden = false;
    } else {
      $('pdfFrame').hidden = true; $('pdfEmpty').hidden = false;
      $('pdfEmpty').textContent = 'No PDF was produced. See the Problems tab.';
      $('pdfDownload').hidden = true; $('pdfOpen').hidden = true;
    }
    const lines = shown.filter((d) => d.severity === 'error' && d.file === state.active && d.line).map((d) => d.line);
    editor.markLines(lines);
    if (errors && !result.hasPdf) selectTab('problems'); else selectTab('pdf');
  }

  // ---------- compile ----------
  async function compile() {
    if (state.compiling) return;
    syncActiveText();
    if (!state.files.size) return toast('The project has no files.');
    state.compiling = true;
    const btn = $('btnCompile');
    btn.disabled = true; btn.textContent = 'Compiling...';
    setStatus('Compiling...');
    try {
      const files = [...state.files.entries()].map(([path, v]) => ({ path, ...v }));
      const body = {
        files, main: state.main || undefined, engine: state.engine === 'auto' ? undefined : state.engine,
        shellEscape: state.config.shellEscapeAllowed && $('shellEscape').checked,
      };
      const res = await api('/api/compile', { method: 'POST', body: JSON.stringify(body) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Server returned ${res.status}`);
      renderResult(data);
      const errs = data.diagnostics.filter((d) => d.severity === 'error').length;
      setStatus(data.ok ? `Compiled ${data.main} with ${data.engine} in ${(data.durationMs / 1000).toFixed(1)} s` : `${errs} error(s) in ${data.main} (${data.engine})`);
    } catch (e) {
      setStatus('Compile failed');
      toast(e.message || String(e), 7000);
    } finally {
      state.compiling = false;
      btn.disabled = false; btn.textContent = 'Compile';
    }
  }

  // ---------- templates ----------
  async function openTemplates() {
    const dlg = $('templateDialog');
    const grid = $('templateGrid');
    grid.textContent = 'Loading...';
    dlg.showModal();
    try {
      const res = await api('/api/templates');
      const list = await res.json();
      grid.textContent = '';
      list.forEach((t) => {
        const card = document.createElement('button');
        card.className = 'template-card';
        const b = document.createElement('b'); b.textContent = t.name;
        const s = document.createElement('span'); s.textContent = `${t.description} (${t.engine})`;
        card.append(b, s);
        card.addEventListener('click', async () => {
          if (state.files.size && !confirm('Replace the current project with this template?')) return;
          try {
            const r = await api(`/api/templates/${encodeURIComponent(t.id)}`);
            const tpl = await r.json();
            replaceProject(tpl.meta.name, tpl.files, tpl.meta.main, tpl.meta.engine);
            dlg.close();
          } catch (e) { toast(e.message); }
        });
        grid.appendChild(card);
      });
    } catch (e) {
      grid.textContent = e.message || 'Could not load templates';
    }
  }

  // ---------- download project ----------
  async function downloadZip() {
    if (!window.JSZip) return toast('Zip support could not be loaded (offline?).');
    syncActiveText();
    const zip = new window.JSZip();
    state.files.forEach((v, path) => {
      if (typeof v.text === 'string') zip.file(path, v.text);
      else zip.file(path, base64ToBytes(v.base64));
    });
    const blob = await zip.generateAsync({ type: 'blob' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${state.name.replace(/[^\w.-]+/g, '_') || 'project'}.zip`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  // ---------- wiring ----------
  function wireEvents() {
    $('btnCompile').addEventListener('click', compile);
    $('btnNewFile').addEventListener('click', newFile);
    $('btnTemplates').addEventListener('click', openTemplates);
    $('btnDownload').addEventListener('click', downloadZip);
    $('projectName').addEventListener('input', (e) => { state.name = e.target.value; markDirty(); });
    $('engine').addEventListener('change', (e) => { state.engine = e.target.value; markDirty(); });
    $('mainFile').addEventListener('change', (e) => { state.main = e.target.value; renderFileList(); markDirty(); });
    document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => selectTab(t.dataset.tab)));
    document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));

    editor.onChange(() => {
      if (loadingFile || !state.active) return;
      const entry = state.files.get(state.active);
      if (entry && typeof entry.text === 'string') { entry.text = editor.getValue(); markDirty(); }
    });

    // Upload menu
    const menu = $('uploadMenu');
    $('btnUpload').addEventListener('click', (e) => {
      const r = e.currentTarget.getBoundingClientRect();
      menu.style.top = `${r.bottom + 4}px`; menu.style.left = `${Math.max(8, r.left)}px`;
      menu.hidden = !menu.hidden;
      e.stopPropagation();
    });
    document.addEventListener('click', () => { menu.hidden = true; });
    menu.addEventListener('click', (e) => {
      const pick = e.target.dataset && e.target.dataset.pick;
      if (pick === 'files') $('fileInput').click();
      if (pick === 'folder') $('folderInput').click();
      if (pick === 'zip') $('zipInput').click();
    });
    $('fileInput').addEventListener('change', (e) => handleImport(async () => importIncoming(await filesFromFileList(e.target.files))).then(() => { e.target.value = ''; }));
    $('folderInput').addEventListener('change', (e) => handleImport(async () => importIncoming(await filesFromFileList(e.target.files))).then(() => { e.target.value = ''; }));
    $('zipInput').addEventListener('change', (e) => handleImport(async () => {
      const { files, name } = await importZip(e.target.files[0]);
      await importIncoming(files, name);
    }).then(() => { e.target.value = ''; }));

    // Drag and drop
    let depth = 0;
    window.addEventListener('dragenter', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { depth += 1; document.body.classList.add('dragging'); } });
    window.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) document.body.classList.remove('dragging'); });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => {
      e.preventDefault(); depth = 0; document.body.classList.remove('dragging');
      const dt = e.dataTransfer;
      if (!dt) return;
      handleImport(async () => {
        const items = [...(dt.items || [])];
        const hasDirs = items.some((i) => i.webkitGetAsEntry && i.webkitGetAsEntry() && i.webkitGetAsEntry().isDirectory);
        const zips = [...dt.files].filter((f) => /\.zip$/i.test(f.name));
        if (zips.length === 1 && dt.files.length === 1) {
          const { files, name } = await importZip(zips[0]);
          return importIncoming(files, name);
        }
        if (hasDirs) {
          const found = await readDroppedItems(items);
          const out = [];
          for (const { file, rel } of found) out.push({ path: rel, ...entryFromBytes(rel, new Uint8Array(await file.arrayBuffer())) });
          return importIncoming(out);
        }
        return importIncoming(await filesFromFileList(dt.files));
      });
    });

    window.addEventListener('beforeunload', () => { syncActiveText(); });
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); compile(); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveNow(); toast('Saved locally'); }
    });
  }

  // ---------- boot ----------
  async function boot() {
    editor = createEditor();
    wireEvents();
    try { state.token = localStorage.getItem('texforge.token') || ''; } catch (e) { /* ignore */ }

    try {
      const res = await api('/api/config');
      if (res.ok) {
        state.config = await res.json();
        $('serverInfo').textContent = `TexForge ${state.config.version} | ${state.config.engines.join(', ')} | timeout ${state.config.compileTimeoutSeconds}s`;
        Array.from($('engine').options).forEach((o) => { if (o.value !== 'auto') o.disabled = !state.config.engines.includes(o.value); });
        $('shellEscapeWrap').hidden = !state.config.shellEscapeAllowed;
      }
    } catch (e) {
      setStatus(e.message);
    }

    let restored = null;
    try { restored = await store.get('project'); } catch (e) { /* storage unavailable */ }
    if (restored && restored.files && restored.files.length) {
      state.name = restored.name || 'Untitled project';
      restored.files.forEach((f) => state.files.set(f.path, typeof f.text === 'string' ? { text: f.text } : { base64: f.base64 }));
      state.main = restored.main || '';
      state.engine = restored.engine || 'auto';
      $('projectName').value = state.name;
      $('engine').value = state.engine;
      renderMainSelect();
      openFile(restored.active && state.files.has(restored.active) ? restored.active : (state.main || texFiles()[0] || sortedPaths()[0]));
    } else {
      try {
        const r = await api('/api/templates/article-basic');
        if (!r.ok) throw new Error('no template');
        const tpl = await r.json();
        replaceProject('My first project', tpl.files, tpl.meta.main, 'auto');
      } catch (e) {
        replaceProject('My first project', [{ path: 'main.tex', text: FALLBACK_MAIN }], 'main.tex', 'auto');
      }
    }
    setStatus('Ready. Press Compile (Ctrl/Cmd + Enter).');
  }

  boot();
})();
