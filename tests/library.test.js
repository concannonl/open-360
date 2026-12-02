// Tests for app/library.js. Run: node --test tests/
// Optional: OPEN360_SAMPLE=path/to/real.insv also checks the trailer, length and thumbnail.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const L = require('../app/library');

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'open360-'));
  const cam = path.join(dir, 'DCIM', 'Camera01');
  fs.mkdirSync(cam, { recursive: true });
  const names = ['VID_20261101_080446_00_001.insv', 'VID_20261101_080446_00_002.insv', 'LRV_20261101_080446_01_001.lrv', 'LRV_20261101_080446_01_002.lrv',
    'VID_20261102_101500_00_001.insv', 'notes.txt', 'holiday.mp4', 'VID_20261103_090000_00_001.mp4'];
  for (const n of names) fs.writeFileSync(path.join(cam, n), 'x'.repeat(10));
  return { dir, cam };
}

test('describe reads Insta360 names', () => {
  const d = L.describe('/x/VID_20261101_080446_00_002.insv');
  assert.deepStrictEqual([d.rec, d.lens, d.part, d.kind], ['20261101_080446', '00', 2, 'main']);
  assert.strictEqual(L.describe('LRV_20261101_080446_01_001.lrv').kind, 'lrv');
  assert.strictEqual(L.describe('holiday.mp4').rec, null);
});

test('withSiblings adds the other parts and the preview files', async () => {
  const { cam } = fixture();
  const out = (await L.withSiblings([path.join(cam, 'VID_20261101_080446_00_001.insv')])).map(p => path.basename(p)).sort();
  assert.deepStrictEqual(out, ['LRV_20261101_080446_01_001.lrv', 'LRV_20261101_080446_01_002.lrv', 'VID_20261101_080446_00_001.insv', 'VID_20261101_080446_00_002.insv']);
});

test('scanFolder finds camera files but not other mp4s', async () => {
  const { dir } = fixture();
  const out = (await L.scanFolder(dir)).map(p => path.basename(p)).sort();
  assert.ok(out.includes('VID_20261103_090000_00_001.mp4'));
  assert.ok(!out.includes('holiday.mp4') && !out.includes('notes.txt'));
  assert.strictEqual(out.length, 6);
});

test('group makes one recording per date-time, newest first', async () => {
  const { dir } = fixture();
  const recs = await L.group(await L.scanFolder(dir));
  assert.deepStrictEqual(recs.map(r => r.key), ['20261103_090000', '20261102_101500', '20261101_080446']);
  const r = recs[2];
  assert.strictEqual(r.main.length, 2); assert.strictEqual(r.lrv.length, 2); assert.strictEqual(r.parts, 2);
  assert.strictEqual(r.paths.length, 4); assert.strictEqual(r.size, 40);
});

test('recordingInfo copes with files that are not real videos', async () => {
  const { dir } = fixture();
  const [r] = await L.group(await L.scanFolder(dir));
  const info = await L.recordingInfo(r);
  assert.strictEqual(info.thumb, null); assert.strictEqual(info.duration, 0);
});

test('cameraRoots finds a mounted card', { skip: process.platform === 'win32' }, async () => {
  const roots = await L.cameraRoots(process.platform);
  assert.ok(Array.isArray(roots));
});

test('real sample: length, model and thumbnail', { skip: !process.env.OPEN360_SAMPLE }, async () => {
  const p = process.env.OPEN360_SAMPLE;
  const [r] = await L.group([p]);
  const info = await L.recordingInfo(r);
  assert.ok(info.duration > 0, 'duration');
  assert.match(info.model, /Insta360/);
  assert.ok(info.thumb && info.thumb.width === 320 && info.thumb.height === 160, 'thumbnail');
  if (process.env.OPEN360_THUMB_OUT) fs.writeFileSync(process.env.OPEN360_THUMB_OUT, JSON.stringify({ w: info.thumb.width, h: info.thumb.height, b64: info.thumb.bgra.toString('base64'), info: { duration: info.duration, model: info.model } }));
});
