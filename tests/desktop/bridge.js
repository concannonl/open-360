(() => {
  const call = (n, ...a) => fetch('/api/' + n, { method: 'POST', body: JSON.stringify(a) }).then(async r => { if (!r.ok) throw new Error(await r.text()); return r.json(); });
  const ev = {};
  window.open360 = {
    desktop: true, versions: { electron: 'mock', chrome: 'x', node: 'x' }, platform: 'linux',
    read: (p, s, n) => fetch(`/read?p=${encodeURIComponent(p)}&s=${s}&n=${n}`).then(r => r.arrayBuffer()).then(b => new Uint8Array(b)),
    files: p => call('files', p), pickFiles: () => call('pickFiles'), pickFolder: () => call('pickFolder'), scan: d => call('scan', d), expand: p => call('expand', p),
    recInfo: p => call('recInfo', p), cameras: () => call('cameras'), recents: () => call('recents'), addRecent: r => call('addRecent', r), removeRecent: i => call('removeRecent', i),
    projects: () => call('projects'), saveProject: (...a) => call('saveProject', ...a), openProject: p => call('openProject', p), openProjectInNewWindow: p => call('openProjectInNewWindow', p),
    pathForFile: f => null,
    on: (e, cb) => { ev[e] = cb; }
  };
  window.__mockEmit = (e, ...a) => ev[e] && ev[e](...a);
})();
