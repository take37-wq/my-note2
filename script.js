'use strict';
const KEY = 'mac-notes-v1';
const $ = s => document.querySelector(s);
const app = $('#app'), main = $('main'), list = $('#list'), editor = $('#editor'),
  titleInput = $('#title'), search = $('#search'), dialog = $('#dialog');
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
const escapeHTML = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const fmtDate = t => new Date(t).toLocaleString('ja-JP', { dateStyle: 'short', timeStyle: 'short' });

let state, selectedId = null, view = 'all', dirty = false, saveTimer, listTimer;

/* ---------- 安全なHTML(許可リスト方式) ---------- */
const Sanitizer = {
  allowed: new Set('P DIV BR B STRONG I EM U S STRIKE H1 H2 H3 UL OL LI A'.split(' ')),
  drop: new Set('SCRIPT STYLE IFRAME OBJECT EMBED TEMPLATE SVG MATH NOSCRIPT HEAD TITLE'.split(' ')),
  clean(html) {
    const doc = new DOMParser().parseFromString(html, 'text/html'); // 実行されない文書
    const out = document.implementation.createHTMLDocument('').body;
    const walk = (from, to) => from.childNodes.forEach(node => {
      if (node.nodeType === 3) return to.append(node.textContent);
      const tag = node.nodeName.toUpperCase();
      if (node.nodeType !== 1 || this.drop.has(tag)) return;
      if (!this.allowed.has(tag)) return walk(node, to);
      const el = out.ownerDocument.createElement(tag);
      const href = node.getAttribute('href');
      if (tag === 'A' && /^(https?:|mailto:)/i.test(href || '')) el.setAttribute('href', href);
      if (tag === 'UL' && node.classList.contains('checklist')) el.className = 'checklist';
      if (tag === 'LI' && node.dataset.checked === 'true') el.dataset.checked = 'true';
      walk(node, el);
      to.append(el);
    });
    walk(doc.body, out);
    return out.innerHTML;
  },
  textCache: new Map(),
  text(html) {
    if (!this.textCache.has(html)) {
      const spaced = html.replace(/<br>|<\/(div|p|li|h\d)>/g, '$& ');
      this.textCache.set(html, new DOMParser().parseFromString(spaced, 'text/html').body.textContent);
    }
    return this.textCache.get(html);
  }
};

/* ---------- 保存・読み込み ---------- */
const StorageManager = {
  validate(d) {
    const str = v => typeof v === 'string', num = v => Number.isFinite(v);
    const ok = d && Array.isArray(d.notes) && Array.isArray(d.folders) &&
      d.folders.every(f => f && str(f.id) && str(f.name) && num(f.createdAt) && num(f.order)) &&
      d.notes.every(n => n && str(n.id) && str(n.title) && str(n.body) && (n.folderId === null || str(n.folderId)) &&
        typeof n.pinned === 'boolean' && typeof n.deleted === 'boolean' && num(n.createdAt) && num(n.updatedAt) &&
        (n.deletedAt === null || num(n.deletedAt))) &&
      new Set(d.notes.map(n => n.id)).size === d.notes.length &&
      new Set(d.folders.map(f => f.id)).size === d.folders.length;
    if (!ok) throw new Error('データ構造が正しくありません');
    const s = d.settings || {};
    return {
      notes: d.notes.map(({ id, title, body, folderId, pinned, deleted, createdAt, updatedAt, deletedAt }) =>
        ({ id, title, body: Sanitizer.clean(body), folderId, pinned, deleted, createdAt, updatedAt, deletedAt })),
      folders: d.folders.map(({ id, name, createdAt, order }) => ({ id, name, createdAt, order })),
      settings: { theme: ['light', 'dark'].includes(s.theme) ? s.theme : null, sidebarHidden: s.sidebarHidden === true }
    };
  },
  sample() {
    const now = Date.now();
    const notes = [
      ['ようこそ', '<div>これは通常のメモです。入力内容は自動保存されます。</div>'],
      ['買い物', '<ul><li>牛乳</li><li>パン</li></ul>'],
      ['やること', '<ul class="checklist"><li data-checked="true">アプリを開く</li><li>メモを書く</li></ul>'],
      ['会議メモ', '<h2>議題</h2><div>次回の予定を決める</div>']
    ].map(([title, body], i) => ({ id: uid(), title, body, folderId: null, pinned: i === 0, deleted: false, createdAt: now - i, updatedAt: now - i, deletedAt: null }));
    return { notes, folders: [], settings: { theme: null, sidebarHidden: false } };
  },
  load() {
    let raw = null;
    try {
      raw = localStorage.getItem(KEY);
      if (raw) return this.validate(JSON.parse(raw));
    } catch (e) {
      try { if (raw) localStorage.setItem(KEY + '-corrupt-' + Date.now(), raw); } catch {}
      setTimeout(() => UI.alert('保存データを読み込めませんでした。' + e.message));
    }
    dirty = true;
    return this.sample();
  },
  save() {
    clearTimeout(saveTimer);
    if (!dirty) return true;
    try {
      localStorage.setItem(KEY, JSON.stringify(state));
      dirty = false;
      UI.status('保存済み ' + new Date().toLocaleTimeString('ja-JP'));
      return true;
    } catch (e) {
      UI.status('保存失敗: 容量超過などの可能性。内容は画面に残っています。書き出してください', true);
      return false;
    }
  },
  schedule() {
    dirty = true;
    UI.status('保存中…');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => this.save(), 400);
  }
};

/* ---------- メモ・フォルダ・検索 ---------- */
const current = () => state.notes.find(n => n.id === selectedId);
const changed = () => { StorageManager.schedule(); UI.render(); };

const SearchManager = {
  visible() {
    const q = search.value.toLowerCase();
    return state.notes
      .filter(n => view === 'trash' ? n.deleted : !n.deleted && (view === 'all' || n.folderId === view))
      .filter(n => !q || (n.title + '\n' + Sanitizer.text(n.body)).toLowerCase().includes(q))
      .sort((a, b) => b.pinned - a.pinned || b.updatedAt - a.updatedAt);
  }
};

const NoteManager = {
  add(source) {
    if (view === 'trash') view = 'all';
    search.value = '';
    const now = Date.now();
    const note = { id: uid(), title: source ? source.title + ' のコピー' : '', body: source ? source.body : '',
      folderId: source ? source.folderId : view === 'all' ? null : view,
      pinned: false, deleted: false, createdAt: now, updatedAt: now, deletedAt: null };
    state.notes.push(note);
    selectedId = note.id;
    changed();
    UI.open();
    list.scrollTop = 0;
    titleInput.focus();
  },
  async remove() {
    const n = current();
    if (!n || n.deleted || !await UI.confirm('このメモを「最近削除した項目」に移動しますか？')) return;
    Object.assign(n, { deleted: true, deletedAt: Date.now() });
    UI.selectFirst(); changed();
  },
  restore() {
    const n = current();
    if (!n) return;
    if (!state.folders.some(f => f.id === n.folderId)) n.folderId = null;
    Object.assign(n, { deleted: false, deletedAt: null });
    UI.selectFirst(); changed();
  },
  async purge() {
    const n = current();
    if (!n || !n.deleted || !await UI.confirm('完全に削除しますか？復元できません。')) return;
    state.notes = state.notes.filter(x => x !== n);
    UI.selectFirst(); changed();
  }
};

const FolderManager = {
  async add() {
    const name = (await UI.prompt('新しいフォルダ名', ''))?.trim();
    if (!name) return;
    const folder = { id: uid(), name, createdAt: Date.now(), order: Math.max(0, ...state.folders.map(f => f.order)) + 1 };
    state.folders.push(folder);
    view = folder.id;
    UI.selectFirst(); changed();
  },
  async rename(id) {
    const folder = state.folders.find(f => f.id === id);
    const name = (await UI.prompt('フォルダ名を変更', folder.name))?.trim();
    if (name) { folder.name = name; changed(); }
  },
  async remove(id) {
    if (!await UI.confirm('フォルダを削除しますか？中のメモは「すべてのメモ」に残ります。')) return;
    state.folders = state.folders.filter(f => f.id !== id);
    state.notes.forEach(n => { if (n.folderId === id) n.folderId = null; });
    if (view === id) { view = 'all'; UI.selectFirst(); }
    changed();
  }
};

/* ---------- エディタ ---------- */
const EditorManager = {
  commit() {
    const n = current();
    if (!n || n.deleted) return;
    n.title = titleInput.value;
    n.body = Sanitizer.clean(editor.innerHTML);
    n.updatedAt = Date.now();
    StorageManager.schedule();
    UI.stats();
    clearTimeout(listTimer);
    listTimer = setTimeout(() => UI.renderList(), 250);
  },
  element() {
    const node = getSelection().anchorNode;
    return node && editor.contains(node) ? (node.nodeType === 1 ? node : node.parentElement) : null;
  },
  closest(selector) {
    const el = this.element()?.closest(selector);
    return el && el !== editor && editor.contains(el) ? el : null;
  },
  exec(cmd, value = null) { document.execCommand(cmd, false, value); },
  async format(cmd) {
    if (!current() || current().deleted) return;
    if (!this.element()) {
      editor.focus();
      getSelection().selectAllChildren(editor);
      getSelection().collapseToEnd();
    }
    if (cmd === 'heading') this.exec('formatBlock', this.closest('h1,h2,h3') ? 'div' : 'h2');
    else if (cmd === 'ol') this.exec('insertOrderedList');
    else if (cmd === 'ul' || cmd === 'check') {
      const ul = this.closest('ul'), isCheck = ul?.classList.contains('checklist');
      if (ul && isCheck !== (cmd === 'check')) ul.classList.toggle('checklist');
      else {
        this.exec('insertUnorderedList');
        if (cmd === 'check' && !ul) this.closest('ul')?.classList.add('checklist');
      }
    } else if (cmd === 'link') await this.link();
    else if (cmd === 'clean') {
      this.exec('removeFormat'); this.exec('unlink');
      if (this.closest('h1,h2,h3')) this.exec('formatBlock', 'div');
    } else this.exec(cmd);
    this.commit();
  },
  async link() {
    const sel = getSelection(), range = sel.getRangeAt(0).cloneRange(), a = this.closest('a');
    let url = await UI.prompt('リンク先URL（空欄で解除）', a?.getAttribute('href') || 'https://');
    if (url === null) return;
    url = url.trim();
    editor.focus(); sel.removeAllRanges(); sel.addRange(range);
    if (a) sel.selectAllChildren(a);
    if (!url || url === 'https://') return this.exec('unlink');
    if (!/^(https?:|mailto:)/i.test(url)) url = 'https://' + url;
    if (sel.isCollapsed) this.exec('insertHTML', `<a href="${escapeHTML(url)}">${escapeHTML(url)}</a>`);
    else this.exec('createLink', url);
  }
};

/* ---------- テーマ ---------- */
const ThemeManager = {
  apply() {
    document.documentElement.dataset.theme = state.settings.theme ||
      (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    app.classList.toggle('collapsed', state.settings.sidebarHidden);
  },
  toggle() {
    state.settings.theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    this.apply(); StorageManager.schedule();
  },
  sidebar() {
    state.settings.sidebarHidden = !state.settings.sidebarHidden;
    this.apply(); StorageManager.schedule();
  }
};

/* ---------- 画面 ---------- */
const UI = {
  status(text, error = false) { const el = $('#status'); el.textContent = text; el.classList.toggle('error', error); },
  ask(message, choices, value = null) {
    if (dialog.open) return Promise.resolve(null);
    const input = $('#answer');
    $('#message').textContent = message;
    input.hidden = value === null;
    input.value = value ?? '';
    $('#choices').innerHTML = choices.map(([v, label]) => `<button value="${v}">${label}</button>`).join('');
    dialog.returnValue = '';
    dialog.showModal();
    (value === null ? $('#choices button') : input).focus();
    input.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); dialog.close('ok'); } };
    return new Promise(done => dialog.addEventListener('close', () => done(dialog.returnValue), { once: true }));
  },
  alert(m) { return this.ask(m, [['ok', 'OK']]); },
  async confirm(m) { return await this.ask(m, [['', 'キャンセル'], ['ok', 'OK']]) === 'ok'; },
  async prompt(m, v) { return await this.ask(m, [['', 'キャンセル'], ['ok', 'OK']], v) === 'ok' ? $('#answer').value : null; },
  select(id) { StorageManager.save(); selectedId = id; this.renderList(); this.open(); },
  selectFirst() { selectedId = SearchManager.visible()[0]?.id ?? null; this.open(); },
  open() {
    const n = current();
    main.classList.toggle('blank', !n);
    main.classList.toggle('trash', !!n?.deleted);
    titleInput.value = n?.title ?? '';
    titleInput.readOnly = !!n?.deleted;
    editor.innerHTML = n ? Sanitizer.clean(n.body) : '';
    editor.contentEditable = !!n && !n.deleted;
    editor.scrollTop = 0;
    this.tools(); this.stats();
  },
  tools() {
    const n = current();
    $('#pin').classList.toggle('on', !!n?.pinned);
    $('#move').innerHTML = [{ id: '', name: 'すべてのメモ' }, ...state.folders]
      .map(f => `<option value="${escapeHTML(f.id)}">📁 ${escapeHTML(f.name)}</option>`).join('');
    $('#move').value = n?.folderId ?? '';
  },
  stats() {
    const n = current();
    if (!n) return void ($('#stats').textContent = '');
    const text = editor.innerText.replace(/\n/g, '');
    const words = window.Intl?.Segmenter
      ? [...new Intl.Segmenter('ja', { granularity: 'word' }).segment(editor.innerText)].filter(s => s.isWordLike).length
      : (editor.innerText.match(/\S+/g) || []).length;
    $('#stats').textContent = `${[...text].length}文字 ／ 空白除く${[...text.replace(/\s/g, '')].length}文字 ／ 約${words}語 ／ 最終更新 ${fmtDate(n.updatedAt)}`;
  },
  renderSidebar() {
    const live = state.notes.filter(n => !n.deleted);
    const row = (id, name, count, tools = '') => `<div class="row ${view === id ? 'selected' : ''}">
      <button class="name" data-view="${escapeHTML(id)}">${escapeHTML(name)}</button>${tools}<small>${count}</small></div>`;
    $('#fixedNav').innerHTML = row('all', 'すべてのメモ', live.length) + row('trash', '最近削除した項目', state.notes.length - live.length);
    const box = $('#folders'), top = box.scrollTop;
    box.innerHTML = [...state.folders].sort((a, b) => a.order - b.order).map(f => row(f.id, f.name,
      live.filter(n => n.folderId === f.id).length,
      `<button class="mini" data-rename="${escapeHTML(f.id)}" title="名前を変更">✎</button><button class="mini" data-remove="${escapeHTML(f.id)}" title="フォルダを削除">✕</button>`)).join('');
    box.scrollTop = top;
  },
  renderList() {
    const notes = SearchManager.visible(), top = list.scrollTop;
    const empty = search.value ? '検索結果がありません' : view === 'trash' ? '最近削除した項目は空です'
      : view === 'all' ? 'メモがありません' : 'このフォルダは空です';
    $('#count').textContent = `${notes.length}件`;
    list.innerHTML = notes.map(n => `<button class="item ${n.id === selectedId ? 'selected' : ''}" data-note="${escapeHTML(n.id)}">
      <b>${n.pinned ? '📌 ' : ''}${escapeHTML(n.title || '新規メモ')}</b>
      <span>${fmtDate(n.updatedAt)}　${escapeHTML(Sanitizer.text(n.body).slice(0, 80) || '本文なし')}</span></button>`).join('')
      || `<div class="empty">${empty}</div>`;
    list.scrollTop = top;
  },
  render() { this.renderSidebar(); this.renderList(); this.tools(); this.stats(); }
};

/* ---------- JSON入出力 ---------- */
const ImportExportManager = {
  export() {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' }));
    a.download = `notes-backup-${new Date().toLocaleDateString('sv-SE')}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  },
  async import(file) {
    try {
      const data = StorageManager.validate(JSON.parse(await file.text()));
      const mode = await UI.ask(`${data.notes.length}件のメモを読み込みます。方法を選んでください。`,
        [['', 'キャンセル'], ['add', '追加'], ['replace', '上書き']]);
      if (!mode) return;
      let next = data;
      if (mode === 'add') {
        const ids = new Map(data.folders.map(f => [f.id, uid()]));
        const base = Math.max(0, ...state.folders.map(f => f.order));
        next = { settings: state.settings,
          folders: [...state.folders, ...data.folders.map(f => ({ ...f, id: ids.get(f.id), order: base + f.order }))],
          notes: [...state.notes, ...data.notes.map(n => ({ ...n, id: uid(), folderId: ids.get(n.folderId) ?? null }))] };
      }
      localStorage.setItem(KEY, JSON.stringify(next)); // 失敗時は現データを変更しない
      clearTimeout(saveTimer);
      state = next; dirty = false; view = 'all'; search.value = '';
      ThemeManager.apply(); UI.selectFirst(); UI.render();
      UI.status('読み込みました');
    } catch (e) {
      UI.alert('読み込みに失敗しました。既存データは変更していません。\n' + e.message);
    }
  }
};

/* ---------- イベント登録(各1回) ---------- */
const actions = {
  new: () => NoteManager.add(),
  dup: () => current() && !current().deleted && NoteManager.add(current()),
  delete: () => NoteManager.remove(),
  restore: () => NoteManager.restore(),
  purge: () => NoteManager.purge(),
  pin: () => { const n = current(); if (n) { n.pinned = !n.pinned; changed(); } },
  newFolder: () => FolderManager.add(),
  sidebar: () => ThemeManager.sidebar(),
  theme: () => ThemeManager.toggle(),
  export: () => ImportExportManager.export(),
  import: () => $('#file').click(),
  dock: () => UI.alert(`Dockに追加する方法（macOS Sonoma 14以降）
1. Safariでこのアプリを開く
2. メニューバーの「ファイル」→「Dockに追加」
　（またはツールバーの共有ボタン →「Dockに追加」）
3. 名前を「メモ」にして「追加」
4. Dockの「メモ」から起動

Safariとは保存場所が別になるため、今のメモは先に「書き出し」て、Dockのアプリで「読み込み」してください。`),
  clear: () => { search.value = ''; list.scrollTop = 0; UI.renderList(); search.focus(); }
};
app.addEventListener('mousedown', e => { if (e.target.closest('[data-cmd]')) e.preventDefault(); }); // 選択範囲を保持
app.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  const d = b.dataset;
  if (d.act) actions[d.act]();
  else if (d.cmd) EditorManager.format(d.cmd);
  else if (d.note) UI.select(d.note);
  else if (d.view) { StorageManager.save(); view = d.view; list.scrollTop = 0; UI.selectFirst(); UI.render(); }
  else if (d.rename) FolderManager.rename(d.rename);
  else if (d.remove) FolderManager.remove(d.remove);
});
$('#move').addEventListener('change', e => {
  const n = current();
  if (!n) return;
  n.folderId = e.target.value || null;
  if (view !== 'all' && view !== n.folderId) UI.selectFirst();
  changed();
});
$('#file').addEventListener('change', e => {
  if (e.target.files[0]) ImportExportManager.import(e.target.files[0]);
  e.target.value = '';
});
search.addEventListener('input', () => { list.scrollTop = 0; UI.renderList(); });
titleInput.addEventListener('input', () => EditorManager.commit());
titleInput.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); editor.focus(); } });
editor.addEventListener('input', e => {
  if (e.inputType === 'insertParagraph') EditorManager.closest('li')?.removeAttribute('data-checked');
  EditorManager.commit();
});
editor.addEventListener('mousedown', e => {
  const li = e.target.closest('.checklist > li');
  if (!li || current()?.deleted) return;
  const x = e.clientX - li.getBoundingClientRect().left;
  if (x < 0 || x > 24) return;
  e.preventDefault();
  li.toggleAttribute('data-checked');
  if (li.hasAttribute('data-checked')) li.dataset.checked = 'true';
  EditorManager.commit();
});
editor.addEventListener('click', e => {
  const a = e.target.closest('a');
  if (!a) return;
  e.preventDefault();
  if (e.metaKey || e.ctrlKey || current()?.deleted) window.open(a.href, '_blank', 'noopener,noreferrer');
});
editor.addEventListener('paste', e => {
  e.preventDefault();
  if (current()?.deleted) return;
  const html = e.clipboardData.getData('text/html');
  if (html) EditorManager.exec('insertHTML', Sanitizer.clean(html));
  else EditorManager.exec('insertText', e.clipboardData.getData('text/plain'));
});
editor.addEventListener('drop', e => e.preventDefault()); // 未検査HTMLの混入を防ぐ
document.addEventListener('selectionchange', () => {
  const inside = EditorManager.element();
  document.querySelectorAll('[data-cmd]').forEach(b => {
    const c = b.dataset.cmd;
    b.classList.toggle('on', !!inside && ['bold', 'italic', 'underline', 'strikeThrough'].includes(c) && document.queryCommandState(c));
  });
});
document.addEventListener('keydown', e => {
  if (e.isComposing) return;
  const key = e.key.toLowerCase(), mod = e.metaKey || e.ctrlKey;
  if (dialog.open) { if (mod && 'nfsd'.includes(key)) e.preventDefault(); return; }
  let run;
  if (e.altKey && !mod && e.code === 'KeyN') run = actions.new;
  else if (mod && !e.altKey) {
    if (e.shiftKey && key === 's') run = actions.sidebar;
    else if (!e.shiftKey) {
      run = { n: actions.new, d: actions.dup,
        f: () => { search.focus(); search.select(); },
        s: () => { dirty = true; StorageManager.save(); } }[key];
      const cmd = { b: 'bold', i: 'italic', u: 'underline' }[key];
      if (cmd && document.activeElement === editor) run = () => EditorManager.format(cmd);
    }
  } else if ((key === 'delete' || key === 'backspace') && !e.repeat &&
      !e.target.closest('input,textarea,select,[contenteditable="true"]')) {
    run = current()?.deleted ? actions.purge : actions.delete;
  }
  if (run) { e.preventDefault(); run(); }
});
addEventListener('beforeunload', e => { if (!StorageManager.save()) e.preventDefault(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) StorageManager.save(); });
addEventListener('storage', e => { // 別タブでの変更
  if (e.key !== KEY || !e.newValue) return;
  if (dirty) return UI.status('別のタブでも変更されています', true);
  try { state = StorageManager.validate(JSON.parse(e.newValue)); } catch { return; }
  ThemeManager.apply(); UI.open(); UI.render();
});

document.execCommand('defaultParagraphSeparator', false, 'div');
document.execCommand('styleWithCSS', false, false);
state = StorageManager.load();
ThemeManager.apply();
UI.selectFirst();
UI.render();
StorageManager.save();

/* ---------- PWA (file:// では何もしない) ---------- */
addEventListener('pagehide', () => StorageManager.save());
navigator.storage?.persist?.().catch(() => {});
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('service-worker.js', { updateViaCache: 'none' })
    .catch(e => console.warn('Service Worker登録失敗', e));
}
