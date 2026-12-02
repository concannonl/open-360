// Test server: serves the repo and stands in for Electron's main process over HTTP.
const http = require('http'), fs = require('fs'), path = require('path');
const lib = require('../../app/library.js');
const ROOT = path.join(__dirname, '..', '..');
const state = { recents: [], projects: [] }, allowed = new Set();
const allow = ps => { ps.forEach(p => allowed.add(path.resolve(p))); return ps; };
const PICK = JSON.parse(process.env.PICK || '{}');
function bmp(t) { // BGRA → 32-bit BMP data URL
  const w = t.width, h = t.height, row = w * 4, size = 54 + row * h, b = Buffer.alloc(size);
  b.write('BM'); b.writeUInt32LE(size, 2); b.writeUInt32LE(54, 10); b.writeUInt32LE(40, 14); b.writeInt32LE(w, 18); b.writeInt32LE(-h, 22);
  b.writeUInt16LE(1, 26); b.writeUInt16LE(32, 28); b.writeUInt32LE(row * h, 34); t.bgra.copy(b, 54);
  return 'data:image/bmp;base64,' + b.toString('base64');
}
const plain = r => ({ id: r.id, key: r.key, dir: r.dir, date: r.date ? r.date.toISOString() : null, title: r.title, paths: r.paths, size: r.size, parts: r.parts, hasMain: r.main.length > 0, hasLrv: r.lrv.length > 0 });
const H = {
  async files(paths) { return paths.filter(p => allowed.has(path.resolve(p))).map(p => { const s = fs.statSync(p); return { path: p, name: path.basename(p), size: s.size, mtime: s.mtimeMs }; }); },
  async pickFiles() { return allow(await lib.withSiblings(PICK.files || [])); },
  async pickFolder() { const d = PICK.folder; return { dir: d, recordings: (await lib.group(allow(await lib.scanFolder(d)))).map(plain) }; },
  async scan(d) { return { dir: d, recordings: (await lib.group(allow(await lib.scanFolder(d)))).map(plain) }; },
  async expand(paths) { const f = paths.filter(p => fs.statSync(p).isFile()), d = paths.filter(p => fs.statSync(p).isDirectory()); return { files: allow(await lib.withSiblings(f)), dirs: d }; },
  async recInfo(paths) { const [r] = await lib.group(paths); const i = await lib.recordingInfo(r); return { duration: i.duration, model: i.model, thumb: i.thumb ? bmp(i.thumb) : null }; },
  async cameras() { const c = process.env.OPEN360_CAM || '/tmp/cam'; return [{ root: c, dcim: path.join(c, 'DCIM'), count: 2 }]; },
  async recents() { return state.recents.map(r => Object.assign({}, r, { missing: false, available: r.paths })); },
  async addRecent(r) { const id = r.paths[0]; state.recents = [{ id, key: r.key, title: r.title, paths: r.paths, openedAt: Date.now() }].concat(state.recents.filter(x => x.id !== id)); allow(r.paths); },
  async removeRecent(id) { state.recents = state.recents.filter(x => x.id !== id); },
  async projects() { return state.projects; },
  async saveProject(json, current, saveAs) { const f = current && !saveAs ? current : path.join(require('os').tmpdir(), 'Test edit.open360'); const d = JSON.parse(json); for (const c of d.clips) for (const x of c.files) x.rel = path.relative(path.dirname(f), x.path); fs.writeFileSync(f, JSON.stringify(d, null, 1)); state.projects = [f]; return f; },
  async openProject(f) { f = f || path.join(require('os').tmpdir(), 'Test edit.open360'); const d = JSON.parse(fs.readFileSync(f, 'utf8')); const missing = []; for (const c of d.clips) { c.paths = c.files.map(x => x.path).filter(p => fs.existsSync(p) || (missing.push(p), false)); allow(c.paths); } return { path: f, project: d, missing }; },
  async openProjectInNewWindow(f) { state.newWindow = f; },
  async _state() { return state; }
};
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/read') {
    const p = u.searchParams.get('p'), s = +u.searchParams.get('s'), n = +u.searchParams.get('n');
    if (!allowed.has(path.resolve(p))) { res.writeHead(403); return res.end(); }
    const fd = fs.openSync(p, 'r'), b = Buffer.alloc(n), got = fs.readSync(fd, b, 0, n, s); fs.closeSync(fd);
    res.writeHead(200, { 'content-type': 'application/octet-stream' }); return res.end(b.subarray(0, got));
  }
  if (u.pathname.startsWith('/api/')) {
    let body = ''; for await (const c of req) body += c;
    try { const out = await H[u.pathname.slice(5)](...JSON.parse(body || '[]')); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(out === undefined ? null : out)); }
    catch (e) { res.writeHead(500); res.end(String(e.stack)); }
    return;
  }
  const f = path.join(ROOT, decodeURIComponent(u.pathname));
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': f.endsWith('.html') ? 'text/html' : f.endsWith('.js') ? 'text/javascript' : 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
}).listen(8791, () => console.log('mock on 8791'));
