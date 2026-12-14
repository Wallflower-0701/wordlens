'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const vm = require('node:vm'), fs = require('node:fs'), path = require('node:path');
const { createCanvas } = require('@napi-rs/canvas');

function raster(bitmap, response) {
  const sent = [];
  const sandbox = {
    document: { createElement(name) {
      assert.equal(name, 'canvas');
      const canvas = createCanvas(1, 1);
      canvas.setAttribute = () => {};
      return canvas;
    } },
    Blob, btoa,
    createImageBitmap: async () => bitmap,
    chrome: { runtime: { async sendMessage(value) { sent.push(value); return response; } } }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../extension/reader-raster.js'), 'utf8'), sandbox);
  return { sent, ...sandbox.WordLensRaster };
}

test('OCR transmits only a size-limited grayscale page and keeps base64 aligned across multiple chunks', async()=>{
  const h = raster(null, {status:'ok', lines:['Basic Notions']});
  const canvas = createCanvas(2500, 256), g = canvas.getContext('2d');
  g.fillStyle = 'red'; g.fillRect(0,0,1250,256);
  assert.deepEqual(await h.recognize(canvas), ['Basic Notions']);
  assert.equal(h.sent.length,1);
  const msg = h.sent[0];
  assert.deepEqual(Object.keys(msg).sort(), ['height','pixels','type','width']);
  assert.equal(msg.type,'reader-ocr');
  assert.equal(msg.width,2450);
  assert.ok(msg.width * msg.height <= 4194304);
  const bytes = Buffer.from(msg.pixels, 'base64');
  assert.equal(bytes.length, msg.width * msg.height);
  assert.equal(bytes[0],76);
  assert.equal(bytes.at(-1),255); // Transparent pixels are composited on white.
  assert.equal(bytes.toString('base64'),msg.pixels);
});

test('A missing language is reported, while invalid dimensions never reach Windows', async()=>{
  const h = raster(null,{status:'error',message:'缺少英语识别'});
  for (const w of [0,-2,NaN,Infinity]) await assert.rejects(h.recognize({width:w,height:32}),/尺寸/);
  assert.equal(h.sent.length,0);
  await assert.rejects(h.recognize(createCanvas(100,100)),/缺少英语识别/);
  assert.equal(h.sent.length,1);
});

test('Decoding an oversized picture releases the bitmap and never initiates recognition',async()=>{
  let closed=0;
  const h = raster({width:12000,height:6000,close(){closed++;}});
  await assert.rejects(h.imageDocument(new Uint8Array([1,2])),/太大/);
  assert.equal(closed,1);assert.equal(h.sent.length,0);
});
