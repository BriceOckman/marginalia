import test from 'node:test';
import assert from 'node:assert/strict';

import {
  isScannedPage,
  ocrLayerText,
  ocrRasterSize,
  textContentToString,
} from '../src/pdfocr.js';

function textContent(strings) {
  return {
    items: strings.map((str, i) => ({ str, hasEOL: i < strings.length - 1 })),
  };
}

test('textContentToString joins items and honours end-of-line markers', () => {
  const content = textContent(['hello', 'world']);
  assert.equal(textContentToString(content), 'hello\nworld');
});

test('textContentToString skips non-string items', () => {
  const content = { items: [{ str: 'a' }, { str: 42 }, { str: 'b', hasEOL: true }] };
  assert.equal(textContentToString(content), 'ab\n');
});

test('isScannedPage treats empty or nearly-empty text layers as scanned', () => {
  assert.equal(isScannedPage(textContent([])), true);
  assert.equal(isScannedPage(textContent(['   '])), true);
  assert.equal(isScannedPage(textContent(['a'.repeat(19)])), true);
  assert.equal(isScannedPage(textContent(['a'.repeat(20)])), false);
  assert.equal(isScannedPage(textContent(['real body text on the page here'])), false);
});

test('ocrRasterSize targets ~1700px wide, clamped to 1.5x–3x', () => {
  // Narrow page: scale hits the 3x ceiling.
  assert.deepEqual(ocrRasterSize({ width: 400, height: 600 }), {
    scale: 3,
    width: 1200,
    height: 1800,
  });
  // Wide page: scale hits the 1.5x floor.
  assert.deepEqual(ocrRasterSize({ width: 2000, height: 1000 }), {
    scale: 1.5,
    width: 3000,
    height: 1500,
  });
  // Typical page: lands near the target width.
  const raster = ocrRasterSize({ width: 612, height: 792 });
  assert.ok(Math.abs(raster.width - 1700) < 612, `width ${raster.width} near target`);
  assert.equal(raster.height, Math.floor(792 * raster.scale));
});

test('ocrLayerText joins recognized lines with trailing spaces', () => {
  const ocr = { lines: [{ text: 'first' }, { text: 'second' }] };
  assert.equal(ocrLayerText(ocr), 'first second ');
  assert.equal(ocrLayerText({ lines: [] }), '');
});
