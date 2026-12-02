/* Open 360 desktop layer. Only runs inside the desktop app (window.open360 comes from
   app/preload.js); in a browser this file does nothing and the page works as before.
   Adds: files read from disk by path, a recordings list with the camera's own thumbnails,
   camera and memory card detection, recent recordings, drag and drop with the rest of each
   recording found automatically, and project files (save, open, unsaved-changes warning). */
(function () {
  'use strict';
  const D = window.open360;
  if (!D || !D.desktop) return;
  const api = window.__360api, st = window.__360;
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const base = p => p.split(/[\\/]/).pop();

  // ---------- files read from disk ----------
  class PathFile {
    constructor(i) { this.path = i.path; this.name = i.name; this.size = i.size; this.lastModified = i.mtime; this.type = ''; }
    readBytes(start, len) {
      len = Math.max(0, Math.min(len, this.size - start));
      return len ? D.read(this.path, start, len) : Promise.resolve(new Uint8Array(0));
    }
    slice(a = 0, b = this.size) {
      const f = this;
      return {
        size: b - a,
        async arrayBuffer() {
          const u = await f.readBytes(a, b - a);
          return u.byteOffset === 0 && u.byteLength === u.buffer.byteLength ? u.buffer : u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength);
        }
      };
    }
  }
  async function pathFiles(paths) { return (await D.files(paths)).map(i => new PathFile(i)); }

  function openErr(msg) { const el = $('openerr'); el.textContent = msg || ''; el.hidden = !msg; }
  function notice(msg) {
    if (!$('ed').hidden) { $('dk-note').hidden = true; const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(notice.t); notice.t = setTimeout(() => { t.hidden = true; }, 5000); }
    else { const n = $('dk-note'); n.textContent = msg; n.hidden = false; clearTimeout(notice.t); notice.t = setTimeout(() => { n.hidden = true; }, 6000); }
  }

  async function openPaths(paths) {
    openErr('');
    const files = await pathFiles(paths);
    if (!files.length) { openErr("Those files couldn't be found. They may have been moved, or the card removed."); return; }
    await api.openFiles(files);
  }

  // ---------- the start screen ----------
  const start = $('start');
  start.querySelector('h1').textContent = 'Open your Insta360 video';
  start.querySelector('p').textContent = "Open your camera or its memory card, a folder, or the files of one recording. The other parts of a long recording and its .lrv preview files are found automatically. Nothing is uploaded: everything happens on this computer.";
  const [lf, ld] = [$('files').closest('label'), $('folder').closest('label')];
  lf.firstChild.textContent = 'Open videos'; ld.firstChild.textContent = 'Open a folder or memory card';
  lf.title = 'Ctrl+O'; ld.title = 'Ctrl+Shift+O';
  lf.addEventListener('click', e => { e.preventDefault(); openFilesDialog(); }, true);
  ld.addEventListener('click', e => { e.preventDefault(); openFolderDialog(); }, true);
  for (const p of start.querySelectorAll('p.small')) if (/Chrome or Edge/.test(p.textContent)) p.hidden = true;
  const pj = document.createElement('button'); pj.textContent = 'Open a project'; pj.title = 'Ctrl+Alt+O'; pj.onclick = () => openProjectDialog();
  ld.after(document.createTextNode(' '), pj);

  const lib = document.createElement('div');
  lib.className = 'dk';
  lib.innerHTML = `
    <div class="dk-note" id="dk-note" hidden></div>
    <div class="dk-cam" id="dk-cam" hidden></div>
    <section id="dk-list" hidden><div class="dk-h"><h2 id="dk-list-h"></h2><button class="dk-x" id="dk-list-x" title="Close this list">Close</button></div><div class="dk-grid" id="dk-list-g"></div></section>
    <section id="dk-recent" hidden><div class="dk-h"><h2>Recent recordings</h2></div><div class="dk-grid" id="dk-recent-g"></div></section>
    <section id="dk-proj" hidden><div class="dk-h"><h2>Recent projects</h2></div><ul class="dk-plist" id="dk-proj-l"></ul></section>`;
  start.appendChild(lib);
  $('dk-list-x').onclick = () => { $('dk-list').hidden = true; };

  const fmtDur = s => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, r = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(r).padStart(2, '0'); };
  const fmtSize = n => n >= 1e9 ? (n / 1e9).toFixed(n < 1e10 ? 1 : 0) + ' GB' : Math.max(1, Math.round(n / 1e6)) + ' MB';
  const fmtDate = iso => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

  // Thumbnails and lengths are read one recording at a time, in the background
  const infoQ = []; let infoBusy = false;
  function wantInfo(card, paths) { infoQ.push([card, paths]); setTimeout(runInfo, 0); }
  async function runInfo() {
    if (infoBusy) return; infoBusy = true;
    while (infoQ.length) {
      const [card, paths] = infoQ.shift();
      if (!card.isConnected) continue;
      const info = await D.recInfo(paths).catch(() => null);
      if (!info) continue;
      if (info.thumb) { const img = card.querySelector('.dk-img'); img.style.backgroundImage = `url(${info.thumb})`; img.classList.add('has'); }
      const bits = [info.model, info.duration ? fmtDur(info.duration) : ''].filter(Boolean);
      if (bits.length) card.querySelector('.dk-meta1').textContent = bits.join(' · ');
    }
    infoBusy = false;
  }

  function recCard(r, opts = {}) {
    const el = document.createElement('div');
    el.className = 'dk-card' + (opts.missing ? ' missing' : '');
    el.tabIndex = 0;
    const title = r.date ? fmtDate(r.date) : (r.title || base(r.paths[0]));
    const bits = [r.parts > 1 ? r.parts + ' parts' : '', r.size ? fmtSize(r.size) : '', r.hasLrv ? 'preview files' : (r.hasMain === false ? 'preview only' : '')].filter(Boolean);
    el.innerHTML = `<div class="dk-img"></div><div class="dk-t">${esc(title)}</div><div class="dk-meta1 small">&nbsp;</div><div class="small">${esc(opts.sub || bits.join(' · '))}</div>` +
      (opts.onRemove ? '<button class="dk-rm" title="Remove from this list">×</button>' : '');
    el.title = r.paths.map(base).join('\n');
    const go = () => opts.missing ? openErr('These files are no longer where they were: ' + base(r.paths[0]) + '. They may have been moved, or the memory card removed.') : opts.onOpen();
    el.addEventListener('click', e => { if (e.target.classList.contains('dk-rm')) { e.stopPropagation(); opts.onRemove(); } else go(); });
    el.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
    if (!opts.missing) wantInfo(el, r.paths);
    return el;
  }

  function showRecordings(heading, recs) {
    $('dk-list').hidden = false;
    $('dk-list-h').textContent = heading;
    const g = $('dk-list-g'); g.innerHTML = '';
    if (!recs.length) { g.innerHTML = '<p class="small">No Insta360 videos (.insv or .lrv) were found here.</p>'; return; }
    for (const r of recs) g.appendChild(recCard(r, { onOpen: () => openPaths(r.paths) }));
    $('dk-list').scrollIntoView({ block: 'nearest' });
  }

  async function refreshRecents() {
    const list = await D.recents();
    const g = $('dk-recent-g'); g.innerHTML = '';
    $('dk-recent').hidden = !list.length;
    for (const r of list) {
      const key = /^\d{8}_\d{6}$/.test(r.key || '') ? r.key : null;
      const date = key ? new Date(+key.slice(0, 4), +key.slice(4, 6) - 1, +key.slice(6, 8), +key.slice(9, 11), +key.slice(11, 13)).toISOString() : null;
      g.appendChild(recCard({ date, title: r.title, paths: r.paths }, {
        missing: r.missing && !r.available.length,
        sub: (r.missing ? (r.available.length ? 'Some files missing · ' : 'Files not found · ') : '') + 'Opened ' + new Date(r.openedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }),
        onOpen: () => openPaths(r.available),
        onRemove: async () => { await D.removeRecent(r.id); refreshRecents(); }
      }));
    }
    const ps = await D.projects();
    $('dk-proj').hidden = !ps.length;
    $('dk-proj-l').innerHTML = ps.map((p, i) => `<li><button data-p="${i}">${esc(base(p).replace(/\.open360$/i, ''))}</button> <span class="small">${esc(p)}</span></li>`).join('');
    $('dk-proj-l').onclick = e => { const i = e.target.dataset.p; if (i != null) openProjectPath(ps[+i]); };
  }

  // A connected camera (USB drive mode) or memory card in a reader
  let camSeen = '', camDismissed = new Set();
  async function checkCameras() {
    const cams = (await D.cameras()).filter(c => !camDismissed.has(c.root));
    const key = cams.map(c => c.root + c.count).join('|');
    if (key === camSeen) return;
    camSeen = key;
    const el = $('dk-cam');
    el.hidden = !cams.length;
    el.innerHTML = cams.map((c, i) => `<div class="dk-camrow"><span><b>Camera or memory card found</b> on ${esc(c.root)}: ${c.count} video file${c.count === 1 ? '' : 's'}.</span> <button class="pri" data-cam="${i}">Show recordings</button> <button data-camx="${i}" title="Hide this">Not now</button></div>`).join('');
    el.onclick = async e => {
      const i = e.target.dataset.cam, x = e.target.dataset.camx;
      if (x != null) { camDismissed.add(cams[+x].root); camSeen = ''; checkCameras(); return; }
      if (i == null) return;
      const c = cams[+i];
      const res = await D.scan(c.dcim);
      showRecordings('On ' + c.root, res.recordings);
    };
  }

  let camTimer = null;
  function startShown() {
    refreshRecents(); checkCameras();
    clearInterval(camTimer); camTimer = setInterval(() => { if (!start.hidden) checkCameras(); }, 4000);
  }
  new MutationObserver(() => { if (!start.hidden) startShown(); else clearInterval(camTimer); }).observe(start, { attributes: true, attributeFilter: ['hidden'] });
  startShown();

  // ---------- opening ----------
  async function openFilesDialog() {
    const paths = await D.pickFiles();
    if (paths) await openPaths(paths);
  }
  async function openFolderDialog() {
    const res = await D.pickFolder();
    if (!res) return;
    if (!$('ed').hidden) $('b-back').click();
    if (res.recordings.length === 1) return openPaths(res.recordings[0].paths);
    showRecordings('In ' + res.dir, res.recordings);
  }
  // Dropped files and folders, or files opened from Explorer
  async function openDropped(paths) {
    const proj = paths.find(p => /\.open360$/i.test(p));
    if (proj) return openProjectPath(proj);
    const { files, dirs } = await D.expand(paths);
    if (files.length) return openPaths(files);
    if (dirs.length) {
      const res = await D.scan(dirs[0]);
      if (!$('ed').hidden) $('b-back').click();
      if (res.recordings.length === 1) return openPaths(res.recordings[0].paths);
      return showRecordings('In ' + res.dir, res.recordings);
    }
    openErr('None of those are Insta360 video files (.insv, .lrv or .mp4).');
  }
  window.addEventListener('drop', e => {
    const fl = e.dataTransfer && e.dataTransfer.files;
    if (!fl || !fl.length) return;
    const paths = [...fl].map(f => D.pathForFile(f)).filter(Boolean);
    if (!paths.length) return; // let the page handle it the browser way
    e.preventDefault(); e.stopPropagation();
    openDropped(paths);
  }, true);

  // Remember what was opened
  document.addEventListener('open360:opened', e => {
    const paths = (e.detail.files || []).map(f => f.path).filter(Boolean);
    if (paths.length) D.addRecent({ key: e.detail.key, title: e.detail.label, paths });
  });

  // ---------- projects ----------
  let projectPath = null, savedPrint = null;
  // What counts as a change: the parts, keyframes and settings, not where the playhead is
  function fingerprint() {
    if (!st.clips.length) return '';
    const p = api.getProject();
    p.current = 0;
    for (const c of p.clips) { delete c.t; delete c.view; if (c.lensAuto) delete c.lensFov; }
    return JSON.stringify(p);
  }
  function dirty() {
    if (!st.clips.length) return false;
    const f = fingerprint();
    if (savedPrint != null) return f !== savedPrint;
    return st.segs.length > 0 || st.clips.some(c => c.kfs.length) || st.kfs.length > 0;
  }
  function setTitle() { document.title = (projectPath ? base(projectPath).replace(/\.open360$/i, '') + ' – ' : '') + 'Open 360'; }

  async function saveProject(saveAs) {
    if (!st.clips.length) { notice('Open a recording first: a project saves your edit of it.'); return; }
    const p = api.getProject();
    const missingPath = p.clips.some(c => c.files.some(f => !f.path));
    if (missingPath) { notice("This edit uses files whose location isn't known, so it can't be saved as a project. Open them with Open videos first."); return; }
    const suggested = (st.clips[0].label || 'My 360 video').replace(/[\\/:*?"<>|,]/g, '').replace(/\s+/g, ' ').trim();
    try {
      const file = await D.saveProject(JSON.stringify(p), projectPath, saveAs, suggested);
      if (!file) return;
      projectPath = file; savedPrint = fingerprint(); setTitle();
      notice('Saved ' + base(file));
    } catch (e) { notice("Couldn't save the project: " + (e.message || e)); }
  }

  async function openProjectDialog() { loadOpened(await D.openProject(null).catch(e => ({ error: e }))); }
  async function openProjectPath(p) { loadOpened(await D.openProject(p).catch(e => ({ error: e }))); }
  async function loadOpened(res) {
    if (!res) return;
    if (res.error) { openErr("Couldn't open that project: " + (res.error.message || res.error)); return; }
    if (st.clips.length) { D.openProjectInNewWindow(res.path); return; }
    openErr('');
    if (!$('ed').hidden) $('b-back').click();
    notice('Opening ' + base(res.path) + '…');
    const files = new Map();
    for (const c of res.project.clips) files.set(c, await pathFiles(c.paths || []));
    const problems = await api.loadProject(res.project, c => files.get(c) || []);
    projectPath = res.path; savedPrint = fingerprint(); setTitle();
    const msg = [];
    if (res.missing.length) msg.push(`${res.missing.length} video file${res.missing.length === 1 ? ' is' : 's are'} missing: ${res.missing.slice(0, 3).map(base).join(', ')}${res.missing.length > 3 ? '…' : ''}.`);
    msg.push(...problems);
    if (msg.length) {
      if (st.clips.length) notice(msg.join(' '));
      else openErr("This project's videos couldn't be opened. " + msg.join(' '));
    } else notice('Opened ' + base(res.path));
  }

  window.addEventListener('beforeunload', e => { if (dirty()) { e.preventDefault(); e.returnValue = ''; } });

  // ---------- menu and Explorer ----------
  D.on('menu', async (action, arg) => {
    if (action === 'open-files') openFilesDialog();
    else if (action === 'open-folder') openFolderDialog();
    else if (action === 'open-project') openProjectDialog();
    else if (action === 'open-project-path') openProjectPath(arg);
    else if (action === 'save-project') saveProject(false);
    else if (action === 'save-project-as') saveProject(true);
    else if (action === 'open-recent') {
      const r = (await D.recents()).find(x => x.id === arg);
      if (r && r.available.length) openPaths(r.available); else openErr('Those files are no longer where they were. They may have been moved, or the memory card removed.');
    }
  });
  D.on('open-paths', paths => openDropped(paths));
  D.on('open-project', p => openProjectPath(p));

  window.__open360desktop = { openPaths, openDropped, saveProject, openProjectPath, dirty, fingerprint, showRecordings, PathFile };
})();
