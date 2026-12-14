/* Rasterize only pages explicitly opened in this reader. No URL, file path
 * or document bytes are passed to the native Windows recognizer. */
(() => {
  'use strict';
  const maxPixels = 4 * 1024 * 1024;
  function fitted(width, height, longest = 2450, enlarge = false) {
    if (!(width > 0 && height > 0 && Number.isFinite(width * height))) throw Error('图片尺寸无效。');
    const scale = Math.min(enlarge ? 2 : 1, longest / Math.max(width, height), Math.sqrt(maxPixels / (width * height)));
    return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) };
  }
  async function decode(bytes) {
    let bitmap;
    try {
      bitmap = await createImageBitmap(new Blob([bytes]));
      if (bitmap.width * bitmap.height > 64000000) throw new Error('图片太大，请缩小至 6400 万像素以内。');
      const canvas = document.createElement('canvas');
      const { width, height } = fitted(bitmap.width, bitmap.height);
      canvas.width = width; canvas.height = height;
      const ctx = canvas.getContext('2d', { alpha: false });
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, width, height);
      ctx.drawImage(bitmap, 0, 0, width, height);
      return canvas;
    } catch (error) {
      throw new Error(error.message?.startsWith('图片太大') ? error.message : '这张图片无法打开，请尝试 PNG 或 JPEG。');
    } finally { bitmap?.close(); }
  }
  function encode(canvas) {
    const { width, height } = fitted(canvas.width, canvas.height, 2450, true);
    const raster = document.createElement('canvas');
    raster.width = width; raster.height = height;
    const ctx = raster.getContext('2d', { alpha: false, willReadFrequently: true });
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, width, height); ctx.drawImage(canvas, 0, 0, width, height);
    const data = ctx.getImageData(0, 0, width, height).data;
    raster.width = raster.height = 0;
    const gray = new Uint8Array(width * height);
    for (let i = 0, j = 0; i < gray.length; i++, j += 4) gray[i] = (77 * data[j] + 150 * data[j + 1] + 29 * data[j + 2]) >> 8;
    const parts = [];
    for (let i = 0; i < gray.length; i += 32766) parts.push(btoa(String.fromCharCode(...gray.subarray(i, i + 32766))));
    return { width, height, pixels: parts.join('') };
  }
  async function recognize(canvas) {
    const response = await chrome.runtime.sendMessage({ type: 'reader-ocr', ...encode(canvas) });
    if (response?.status !== 'ok') throw new Error(response?.message || '请先安装 Windows 辅助组件，再识别图片。');
    return response.lines;
  }
  async function imageDocument(bytes) {
    const canvas = await decode(bytes);
    canvas.setAttribute('aria-label', '原始图片');
    return { count: 1, kind: 'image', unit: '张', canvas, destroy() { canvas.width = canvas.height = 0; } };
  }
  globalThis.WordLensRaster = { decode, recognize, imageDocument };
})();
