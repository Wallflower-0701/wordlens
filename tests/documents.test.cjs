'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { DOMParser } = require('@xmldom/xmldom');
const D = require('../extension/documents.js');
const { zip, presentationFiles, wordFiles, pdf } = require('./fixtures.cjs');
test('PPTX preserves relationship order, formatted runs, breaks and empty slides', async () => {
  const model = await D.openOffice(zip(presentationFiles), 'pptx', DOMParser);
  assert.equal(model.count, 3);
  assert.deepEqual(await model.page(0), ['Basic Notions', 'A sequence is a list of numbers arranged in a particular order.', 'English & 中文 <safe>\nNext line']);
  assert.match((await model.page(1))[0], /curiosity/);
  assert.deepEqual(await model.page(2), []);
});
test('DOCX keeps paragraphs, table text, entities and hyperlink text without executing markup', async () => {
  const model = await D.openOffice(zip(wordFiles, { store: true }), 'docx', DOMParser);
  assert.deepEqual(await model.page(0), ['Basic Notions', 'sequence', '数列 & text', '<script>alert(1)</script>\tend']);
});
test('Office external slide references and XML entities are rejected', async () => {
  const external = { ...presentationFiles, 'ppt/_rels/presentation.xml.rels': presentationFiles['ppt/_rels/presentation.xml.rels'].replace('Target="slides/slide2.xml"', 'TargetMode="External" Target="https://example.com/slide.xml"') };
  await assert.rejects(D.openOffice(zip(external), 'pptx', DOMParser), /引用无效/);
  await assert.rejects(D.openOffice(zip({ 'word/document.xml': '<!DOCTYPE a [<!ENTITY x SYSTEM "file:///secret">]><a/>' }), 'docx', DOMParser), /XML 声明/);
});
test('Corrupt, encrypted, truncated and oversized ZIP data fail with an explanation', async () => {
  assert.equal(D.crc32(Buffer.from('123456789')), 0xcbf43926);
  const data = zip(wordFiles, { store: true }); data[30 + Buffer.byteLength('word/document.xml') + 15] ^= 1;
  await assert.rejects(D.openOffice(data, 'docx', DOMParser), /校验失败/);
  await assert.rejects(D.openOffice(zip(wordFiles, { encrypted: true }), 'docx', DOMParser), /加密/);
  await assert.rejects(D.openZip(zip(wordFiles).subarray(0, 50)), /不完整/);
  const bomb = zip(wordFiles); const central = bomb.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])); bomb.writeUInt32LE(1, central + 24);
  await assert.rejects(D.openOffice(bomb, 'docx', DOMParser), /过大|损坏/);
  const huge = zip(wordFiles); huge.writeUInt32LE(D.LIMITS.part + 1, huge.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 24);
  await assert.rejects(D.openOffice(huge, 'docx', DOMParser), /过大/);
});
test('Plain text handles UTF-8, UTF-16 BOM, line endings and rejects binary or oversized files', async () => {
  const plain = D.openPlain(Buffer.from('Basic\r\n中文\n<script>')); assert.deepEqual(await plain.page(0), ['Basic', '中文', '<script>']);
  const utf16 = D.openPlain(Buffer.concat([Buffer.from([255, 254]), Buffer.from('hello 中文', 'utf16le')])); assert.deepEqual(await utf16.page(0), ['hello 中文']);
  assert.throws(() => D.openPlain(Buffer.from([1, 0, 2, 0])), /不像文本/);
  assert.throws(() => D.openPlain(new Uint8Array(D.LIMITS.file + 1)), /50 MB/);
});
test('Bundled PDF.js extracts a real PDF; image-only / empty pages remain empty', async () => {
  const pdfjs = await import('../extension/vendor/pdfjs/pdf.mjs');
  for (const empty of [false, true]) {
    const task = pdfjs.getDocument({ data: new Uint8Array(pdf(empty)), isEvalSupported: false, useWasm: false, disableFontFace: true, standardFontDataUrl: require('node:path').resolve(__dirname, '../extension/vendor/pdfjs/standard_fonts') + '/' });
    const document = await task.promise;
    const text = await (await document.getPage(1)).getTextContent();
    const lines = D.pdfLines(text.items);
    assert.deepEqual(lines, empty ? [] : ['Basic Notions', 'A sequence is a list of numbers arranged in a particular order.']);
    await task.destroy();
  }
});

// The two streams describe the same 64 × 32 black-and-white swatch. They are
// generated test data, independent of the PDF renderer and of any real document.
function scannedPdf(filter, image) {
  const stream = Buffer.from(image, 'base64');
  const commands = 'q 64 0 0 32 0 0 cm /Im Do Q';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 64 32] /Resources << /XObject << /Im 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /XObject /Subtype /Image /Width 64 /Height 32 /ColorSpace /DeviceGray ' + filter +
      ' /Length ' + stream.length + ' >>\nstream\n' + stream.toString('latin1') + '\nendstream',
    '<< /Length ' + commands.length + ' >>\nstream\n' + commands + '\nendstream'
  ];
  let file = '%PDF-1.7\n';
  const offsets = objects.map((value, i) => {
    const pos = file.length;
    file += (i + 1) + ' 0 obj\n' + value + '\nendobj\n';
    return String(pos).padStart(10, '0') + ' 00000 n \n';
  });
  const xref = file.length;
  file += 'xref\n0 6\n0000000000 65535 f \n' + offsets.join('') +
    'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
  return new Uint8Array(Buffer.from(file,'latin1'));
}

test('Scan-only PDF pages decode JPEG 2000 and CCITT pixels locally, without WebAssembly', async () => {
  const pdfjs = await import('../extension/vendor/pdfjs/pdf.mjs');
  const { createCanvas } = require('@napi-rs/canvas');
  const wasmUrl = require('node:url').pathToFileURL(require('node:path').resolve(__dirname, '../extension/vendor/pdfjs/wasm') + '/').href;
  const filters = [
    ['/Filter /JPXDecode /BitsPerComponent 8',
      '/0//UQApAAAAAABAAAAAIAAAAAAAAAAAAAAAQAAAACAAAAAAAAAAAAABBwEB/1IADAAAAAEABQQEAAH/XAATQEBISFBISFBISFBISFBISFD/ZAAlAAFDcmVhdGVkIGJ5IE9wZW5KUEVHIHZlcnNpb24gMi41LjT/kAAKAAAAAABQAAH/k9+AIAe5yH/H2gYACbQLx9oMAA4Fx6kiGc/AJCFt7iP1qnePzs/AQDXyPbBcwOYiu7smAEg+xRfH2g4AXvrFMS7/f//Z'],
    ['/Filter /CCITTFaxDecode /BitsPerComponent 1 /DecodeParms << /K -1 /Columns 64 /Rows 32 /BlackIs1 true >>',
      'I2DV//////////gAgAg=']
  ];
  for (const [filter, image] of filters) {
    const task = pdfjs.getDocument({ data: scannedPdf(filter, image), wasmUrl, useWasm: false, useWorkerFetch: false, isEvalSupported: false });
    try {
      const page = await (await task.promise).getPage(1);
      const canvas = createCanvas(64, 32), ctx = canvas.getContext('2d');
      await page.render({ canvasContext: ctx, viewport: page.getViewport({scale:1}) }).promise;
      assert.equal(ctx.getImageData(8,16,1,1).data[0], 0, filter);
      assert.equal(ctx.getImageData(52,16,1,1).data[0], 255, filter);
    } finally { await task.destroy(); }
  }
});
