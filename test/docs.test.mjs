import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zipSync } from 'fflate';

import { loadDocument, docTypeFor, listSupported } from '../electron/lib/docs.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'marginalia-docs-'));
const cacheDir = path.join(tmp, 'cache');
fs.mkdirSync(cacheDir, { recursive: true });

/** Build a minimal but valid .docx so the real mammoth path is exercised. */
function makeDocx(outPath) {
  const files = {};
  const zip = {
    addFile: (name, buf) => { files[name] = new Uint8Array(buf); },
    writeZip: (out) => fs.writeFileSync(out, zipSync(files)),
  };

  zip.addFile(
    '[Content_Types].xml',
    Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`)
  );

  zip.addFile(
    '_rels/.rels',
    Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`)
  );

  const para = (text, style) =>
    `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

  zip.addFile(
    'word/document.xml',
    Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
${para('On the Reading of Difficult Books', 'Heading1')}
${para('The mind is kindled rather than filled.')}
${para('Method', 'Heading2')}
${para('Mark what you do not understand.')}
</w:body></w:document>`)
  );

  zip.writeZip(outPath);
  return outPath;
}

test('supported extensions are what the open dialog offers', () => {
  assert.deepEqual(listSupported().sort(), ['docx', 'htm', 'html', 'pdf', 'xhtml']);
});

test('legacy .doc is rejected with an actionable message', () => {
  assert.throws(() => docTypeFor('/x/notes.doc'), /save as \.docx/i);
  assert.throws(() => docTypeFor('/x/notes.pages'), /Unsupported file type/);
});

test('a .docx converts to structured HTML and caches by content hash', async () => {
  const file = makeDocx(path.join(tmp, 'essay.docx'));

  const first = await loadDocument(file, { cacheDir });
  assert.equal(first.docType, 'docx');
  assert.equal(first.conversion.fromCache, false);
  assert.match(first.html, /<h1>On the Reading of Difficult Books<\/h1>/);
  assert.match(first.html, /<h2>Method<\/h2>/);
  assert.match(first.html, /kindled rather than filled/);

  // Second open must come from the cache, so anchors never shift under the user.
  const second = await loadDocument(file, { cacheDir });
  assert.equal(second.conversion.fromCache, true);
  assert.equal(second.html, first.html);
  assert.equal(second.contentHash, first.contentHash);

  const cached = fs.readdirSync(cacheDir);
  assert.equal(cached.length, 1);
  assert.equal(cached[0], `${first.contentHash}.html`);
});

test('local images in an HTML file are inlined as data URIs', async () => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  );
  fs.writeFileSync(path.join(tmp, 'pic.png'), png);
  const file = path.join(tmp, 'page.html');
  fs.writeFileSync(
    file,
    '<h1>Hi</h1><img src="pic.png"><img src="https://example.com/remote.png"><img src="missing.png">'
  );

  const doc = await loadDocument(file);
  assert.equal(doc.docType, 'html');
  assert.match(doc.html, /src="data:image\/png;base64,/);
  assert.match(doc.html, /https:\/\/example\.com\/remote\.png/, 'remote images stay remote');
  assert.match(doc.html, /src="missing\.png"/, 'missing files are left alone');
});

test('path traversal in an image src is not followed', async () => {
  const secretDir = fs.mkdtempSync(path.join(os.tmpdir(), 'marginalia-secret-'));
  fs.writeFileSync(path.join(secretDir, 'secret.png'), Buffer.from('not really a png'));
  const file = path.join(tmp, 'evil.html');
  fs.writeFileSync(file, `<img src="${path.relative(tmp, path.join(secretDir, 'secret.png'))}">`);

  const doc = await loadDocument(file);
  assert.ok(!doc.html.includes('base64'), 'must not inline a file outside the document folder');
});

test('a missing file fails clearly', async () => {
  await assert.rejects(() => loadDocument(path.join(tmp, 'nope.pdf')), /File not found/);
});
