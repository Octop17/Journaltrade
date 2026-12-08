'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness } = require('./helpers/harness');
const { buildFixtures, toCreatePayload, PNG_1X1, JPEG_TINY, GIF_TINY, WEBP_TINY } = require('./fixtures/mockup-trades');

const NOV20_ID = 'TRD-1795137300000';

function nov20Payload(overrides = {}) {
  const t = buildFixtures().FOREX.find((x) => x.Trade_ID === NOV20_ID);
  return { ...toCreatePayload(t), ...overrides };
}

function createWithImage(h, dataUrl = PNG_1X1) {
  const res = h.create(nov20Payload(), { dataUrl });
  assert.equal(res.ok, true, JSON.stringify(res.error));
  return res.data.trade;
}

test('CREATE with a PNG saves a private file in Trading_Journal_Snapshots', () => {
  const h = createHarness();
  const t = createWithImage(h);
  const file = h.drive.files.get(t.Image_Drive_ID);
  assert.ok(file, 'the Drive file exists');
  assert.equal(file._parent, h.folder(), 'the file is in the snapshot folder');
  assert.equal(file.getMimeType(), 'image/png');
  assert.equal(file.getName(), t.Trade_ID + '_20261207-090000.png');
  assert.equal(t.Image_URL, 'https://drive.google.com/file/d/' + t.Image_Drive_ID + '/view');
  assert.deepEqual(h.drive.sharingCalls, [], 'private: setSharing is never called');
});

test('getImageData gives back the same bytes as a data URL (and through the IMAGE action)', () => {
  const h = createHarness();
  const t = createWithImage(h);
  const direct = JSON.parse(JSON.stringify(h.gas.getImageData(t.Image_Drive_ID)));
  assert.equal(direct.ok, true);
  assert.equal(direct.data.mimeType, 'image/png');
  assert.equal(direct.data.dataUrl, PNG_1X1);
  const viaApi = h.api({ action: 'IMAGE', fileId: t.Image_Drive_ID });
  assert.equal(viaApi.data.dataUrl, PNG_1X1);
});

test('getImageData refuses a bad ID, an unknown ID, a file outside the folder and a trashed file', () => {
  const h = createHarness();
  const t = createWithImage(h);
  assert.equal(h.api({ action: 'IMAGE', fileId: '../x' }).error.code, 'VALIDATION');
  assert.equal(h.api({ action: 'IMAGE', fileId: '1FImock99999999xYz_-' }).error.code, 'NOT_FOUND');

  const other = h.drive.createFolderIn(h.drive.root, 'Private stuff');
  const blob = h.gas.Utilities.newBlob([1, 2, 3], 'image/png', 'secret.png');
  const outside = other.createFile(blob);
  const res = h.api({ action: 'IMAGE', fileId: outside.getId() });
  assert.equal(res.error.code, 'FORBIDDEN');

  h.drive.files.get(t.Image_Drive_ID).setTrashed(true);
  assert.equal(h.api({ action: 'IMAGE', fileId: t.Image_Drive_ID }).error.code, 'NOT_FOUND');
});

test('UPDATE with a new image: the new file is saved first, then the old file goes to trash', () => {
  const h = createHarness();
  const t = createWithImage(h);
  const oldId = t.Image_Drive_ID;
  h.env.advance(5 * 60 * 1000);
  const res = h.update(t.Trade_ID, { Notes: 'new snapshot' }, { dataUrl: JPEG_TINY });
  assert.equal(res.ok, true, JSON.stringify(res.error));
  const updated = res.data.trade;
  assert.notEqual(updated.Image_Drive_ID, oldId);
  assert.equal(res.data.trashedImageId, oldId);
  assert.equal(h.drive.files.get(oldId).isTrashed(), true);
  const fresh = h.drive.files.get(updated.Image_Drive_ID);
  assert.equal(fresh.isTrashed(), false);
  assert.equal(fresh.getMimeType(), 'image/jpeg');
  assert.equal(fresh.getName(), t.Trade_ID + '_20261207-090500.jpg');
  assert.equal(h.read().data.trades.FOREX[0].Image_Drive_ID, updated.Image_Drive_ID);
});

test('UPDATE that fails validation uploads nothing and keeps the old image', () => {
  const h = createHarness();
  const t = createWithImage(h);
  const filesBefore = h.drive.files.size;
  const res = h.update(t.Trade_ID, { Stop_Loss: 2 }, { dataUrl: JPEG_TINY });
  assert.equal(res.error.code, 'VALIDATION');
  assert.equal(h.drive.files.size, filesBefore, 'no upload');
  assert.equal(h.drive.files.get(t.Image_Drive_ID).isTrashed(), false);
});

test('UPDATE with an image URL replaces the Drive image (old file goes to trash)', () => {
  const h = createHarness();
  const t = createWithImage(h);
  const url = 'https://www.tradingview.com/x/AbCd1234/';
  const res = h.update(t.Trade_ID, {}, { url });
  assert.equal(res.ok, true);
  assert.equal(res.data.trade.Image_Drive_ID, '');
  assert.equal(res.data.trade.Image_URL, url);
  assert.equal(h.drive.files.get(t.Image_Drive_ID).isTrashed(), true);
});

test('UPDATE with remove: true clears both image fields and trashes the file', () => {
  const h = createHarness();
  const t = createWithImage(h);
  const res = h.update(t.Trade_ID, {}, { remove: true });
  assert.equal(res.ok, true);
  assert.equal(res.data.trade.Image_Drive_ID, '');
  assert.equal(res.data.trade.Image_URL, '');
  assert.equal(res.data.trashedImageId, t.Image_Drive_ID);
});

test('UPDATE without an image keeps the current image', () => {
  const h = createHarness();
  const t = createWithImage(h);
  const res = h.update(t.Trade_ID, { Notes: 'text only' });
  assert.equal(res.data.trade.Image_Drive_ID, t.Image_Drive_ID);
  assert.equal(res.data.trashedImageId, null);
  assert.equal(h.drive.files.get(t.Image_Drive_ID).isTrashed(), false);
});

test('DELETE moves the image to trash', () => {
  const h = createHarness();
  const t = createWithImage(h);
  const res = h.remove(t.Trade_ID);
  assert.equal(res.ok, true);
  assert.equal(res.data.trashedImageId, t.Image_Drive_ID);
  assert.equal(h.drive.files.get(t.Image_Drive_ID).isTrashed(), true);
});

test('DELETE never trashes a file outside the snapshot folder (hand-edited Image_Drive_ID)', () => {
  const h = createHarness();
  const t = h.create(nov20Payload()).data.trade;
  const other = h.drive.createFolderIn(h.drive.root, 'Tax documents');
  const foreign = other.createFile(h.gas.Utilities.newBlob([1, 2, 3], 'application/pdf', 'tax.pdf'));
  h.sheet('Logs_Forex').getRange(2, 17).setValue(foreign.getId());
  const res = h.remove(t.Trade_ID);
  assert.equal(res.ok, true);
  assert.equal(res.data.trashedImageId, null);
  assert.equal(foreign.isTrashed(), false);
  assert.ok(h.env.logs.some((line) => /not in Trading_Journal_Snapshots/.test(line)));
});

test('GIF and WebP files are accepted', () => {
  const h = createHarness();
  for (const dataUrl of [GIF_TINY, WEBP_TINY]) {
    const res = h.create(nov20Payload(), { dataUrl });
    assert.equal(res.ok, true, JSON.stringify(res.error));
  }
});

const BAD_IMAGES = [
  ['an SVG file', { dataUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' }],
  ['text that is not a data URL', { dataUrl: 'hello' }],
  ['JPEG bytes that say they are PNG', { dataUrl: JPEG_TINY.replace('image/jpeg', 'image/png') }],
  ['an empty image', { dataUrl: 'data:image/png;base64,' }],
  ['an http (not https) URL', { url: 'http://example.com/a.png' }],
  ['a URL with a space', { url: 'https://example.com/a b.png' }],
  ['an object without dataUrl, url or remove', { foo: 1 }]
];

for (const [name, image] of BAD_IMAGES) {
  test('the image is refused: ' + name, () => {
    const h = createHarness();
    const res = h.create(nov20Payload(), image);
    assert.equal(res.ok, false);
    assert.equal(res.error.code, 'VALIDATION');
    assert.equal(res.error.field, 'image');
    assert.equal(h.sheet('Logs_Forex').dataRowCount(), 0);
    assert.equal(h.drive.files.size, 0);
  });
}

test('an image over 5 MB is refused', () => {
  const h = createHarness();
  const big = Buffer.alloc(5 * 1024 * 1024 + 10);
  big[0] = 0x89; big[1] = 0x50; big[2] = 0x4e; big[3] = 0x47;
  const res = h.create(nov20Payload(), { dataUrl: 'data:image/png;base64,' + big.toString('base64') });
  assert.equal(res.error.code, 'VALIDATION');
  assert.match(res.error.message, /larger than 5 MB/);
});

test('if the row can not be written after the upload, the new file goes to trash', () => {
  const h = createHarness();
  const sheet = h.sheet('Logs_Forex');
  sheet.appendRow = () => { throw new Error('Service Spreadsheets failed'); };
  const res = h.create(nov20Payload(), { dataUrl: PNG_1X1 });
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'SERVER_ERROR');
  const files = h.drive.allFiles();
  assert.equal(files.length, 1);
  assert.equal(files[0].isTrashed(), true, 'no orphan file stays live');
});
