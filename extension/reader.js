const D = WordLensDocuments, raster = WordLensRaster;
const byId = id => document.getElementById(id);
const input = byId('file'), message = byId('message'), content = byId('page-content');
const select = byId('page'), pdfMode = byId('pdf-mode'), pdfZoom = byId('pdf-zoom');
const ocrButton = byId('recognize'), ocrOutput = byId('recognized'), paper = byId('document');
let model = null, current = 0, sequence = 0, opening = 0, loading = false;
let pdfLibrary, resizeTimer, fitWidth = 0, options = WordLensCore.sanitizeSettings();
const cache = new Map(), readText = byId('read-text'), lookup = byId('lookup');
let canRecognize = false, selectionHint = false;
const scanHint = byId('scan-hint');
function status(text, error = false) {
  selectionHint = false;
  message.textContent = text;
  byId('dismiss-message').hidden = !text || (!error && loading);
  message.classList.toggle('error', error);
}
function showHint() {
  const instructions = { auto: options.trigger === 'alt' ? '按住 Alt 选中英文' : '双击单词或拖选英文', shortcut: '选中后按 Alt + W',
    context: '选中后右键查词', copy: '选中后按 Ctrl + C' };
  const text = options.enabled ? instructions[options.lookupMode] : '划词已暂停，可在面板开启';
  byId('mode-label').textContent = text;
  byId('privacy').textContent = options.onlineTranslation ? '单词优先离线查询，联网翻译仅发送选中文字。' : '已关闭联网翻译，仅使用本地词典。';
  lookup.disabled = loading || !options.enabled;
}
let changed = false;
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings) {
    changed = true; options = WordLensCore.sanitizeSettings(changes.settings.newValue); showHint();
  }
});
chrome.storage.local.get('settings').then(({settings}) => {
  if (!changed) options = WordLensCore.sanitizeSettings(settings);
  showHint();
}).catch(showHint);
function busy(active) {
  loading = active;
  paper.setAttribute('aria-busy', String(active));
  select.disabled = active || !model || model.count < 2;
  byId('previous').disabled = active || !model || current === 0;
  byId('next').disabled = active || !model || current >= model.count - 1;
  pdfMode.disabled = pdfZoom.disabled = active;
  ocrButton.disabled = readText.disabled = active;
  lookup.disabled = active || !options.enabled;
}
function clearSelection() {
  document.dispatchEvent(new Event('wordlens-document-reset'));
  window.getSelection()?.removeAllRanges();
}
function paragraphs(lines, target) {
  const fragment = document.createDocumentFragment();
  for (const line of lines) {
    const p = document.createElement('p'); p.textContent = line || '\u00a0'; fragment.append(p);
  }
  target.replaceChildren(fragment);
}
function showRecognition(lines) {
  ocrOutput.hidden = !lines?.length;
  const original = byId('original');
  // A scan in PDF text mode has no underlying text. Once recognized, retire
  // the placeholder instead of showing an empty paper under the result.
  original.hidden = !ocrOutput.hidden && !!original.querySelector('.empty');
  if (!ocrOutput.hidden) scanHint.hidden = true;
  if (ocrOutput.hidden) { ocrOutput.replaceChildren(); return; }
  paragraphs(lines, ocrOutput);
  const label = document.createElement('div'); label.className = 'recognition-label';
  label.textContent = '本机识别结果 · 请对照原图核对'; ocrOutput.prepend(label);
}
function setRecognition(enable) {
  canRecognize = enable;
  scanHint.hidden = true;
  ocrButton.hidden = !enable;
}
async function renderPage(index, preserveScroll = false, initialLines) {
  if (!model || !Number.isInteger(index) || index < 0 || index >= model.count) return;
  clearTimeout(resizeTimer);
  const ticket = ++sequence, doc = model;
  const original = doc.kind === 'pdf' && pdfMode.value === 'original';
  current = index; select.value = String(index); doc.cancel?.(); clearSelection();
  const host = byId('original'), oldLeft = host.scrollLeft;
  host.replaceChildren(); showRecognition(null);
  host.className = original ? 'pdf-original' : doc.kind === 'image' ? 'image-page' : 'text-page';
  host.classList.toggle('slides', doc.kind === 'slides');
  host.classList.toggle('sheet', doc.kind === 'sheet');
  byId('zoom-control').hidden = !original;
  readText.hidden = true;
  setRecognition(doc.kind === 'pdf' || doc.kind === 'image');
  busy(true);
  status(original ? '正在绘制 PDF…' : '正在读取本页…');
  if (!preserveScroll && window.scrollY > paper.offsetTop) window.scrollTo(0, Math.max(0, paper.offsetTop - 12));
  try {
    let hasText = false;
    if (original) {
      hasText = await doc.render(index, host, pdfZoom.value);
    } else if (doc.kind === 'image') {
      host.append(doc.canvas);
    } else {
      const lines = initialLines ?? await doc.page(index);
      if (ticket !== sequence) return;
      hasText = lines.some(line => line.trim());
      paragraphs(lines, host);
      if (doc.images) {
        const images = await doc.images(index).catch(() => []);
        if (ticket !== sequence) return;
        setRecognition(images.length > 0);
        if (!hasText && images.length) {
          const preview = await images[0]().then(raster.decode).catch(() => null);
          if (ticket !== sequence) return;
          if (preview) { host.className = 'image-page'; host.replaceChildren(preview); }
        }
      }
      if (!hasText && !host.querySelector('canvas')) {
        const empty = document.createElement('p'); empty.className = 'empty';
        empty.textContent = canRecognize ? '本页没有可选文字，可试试“识别本页”。' : '本页没有可读取的正文。可换一页，或导出为 PDF 后识别。';
        host.replaceChildren(empty);
      }
    }
    if (ticket !== sequence) return;
    readText.hidden = !original || !hasText || pdfZoom.value !== 'fit';
    host.scrollLeft = preserveScroll ? oldLeft : 0;
    showRecognition(cache.get(index));
    scanHint.hidden = hasText || !canRecognize || cache.has(index) || !!host.querySelector('.empty');
    status('');
  } catch (error) {
    if (ticket === sequence) status(error.message || '本页读取失败，请换一页或切换阅读模式。', true);
  } finally { if (ticket === sequence) busy(false); }
}

async function pdfDocument(bytes) {
  pdfLibrary ||= import('./vendor/pdfjs/pdf.mjs').catch(() => { pdfLibrary = null; throw Error('PDF 组件加载失败，请重新加载扩展。'); });
  const pdfjs = await pdfLibrary;
  // A direct local worker avoids the generic PDF.js blob wrapper for extension URLs.
  const port = new Worker(chrome.runtime.getURL('vendor/pdfjs/pdf.worker.mjs'), { type: 'module' });
  const worker = new pdfjs.PDFWorker({ port });
  let rejectWorker;
  const workerFailure = new Promise((_, reject) => { rejectWorker = reject; });
  const onWorkerError = () => { worker.destroy(); port.terminate(); rejectWorker(new Error('PDF 组件启动失败，请重新加载插件后再试。')); };
  port.addEventListener('error', onWorkerError);
  const task = pdfjs.getDocument({ data: bytes, worker, isEvalSupported: false, useWasm: false, enableXfa: false, fontExtraProperties: true,
    // With useWasm:false, PDF.js still imports local JS decoders from
    // wasmUrl for JPEG 2000, JBIG2 and CCITT fax scans.
    wasmUrl: chrome.runtime.getURL('vendor/pdfjs/wasm/'),
    cMapUrl: chrome.runtime.getURL('vendor/pdfjs/cmaps/'), cMapPacked: true,
    standardFontDataUrl: chrome.runtime.getURL('vendor/pdfjs/standard_fonts/'),
    useWorkerFetch: false });
  let pdf, timer, drawing = null, renderSequence = 0;
  function cancelDrawing() {
    renderSequence++;
    drawing?.canvas?.cancel(); drawing?.text?.cancel(); drawing=null;
  }
  async function destroy() {
    cancelDrawing();
    clearTimeout(timer); port.removeEventListener('error', onWorkerError);
    try { await task.destroy(); } finally { worker.destroy(); port.terminate(); }
  }
  try {
    timer = setTimeout(onWorkerError, 30000);
    pdf = await Promise.race([task.promise, workerFailure]); clearTimeout(timer);
    if (pdf.numPages > D.LIMITS.pages) throw new Error('PDF 超过 2000 页，请拆分后再打开。');
  } catch (error) {
    await destroy();
    if (error.name === 'PasswordException') throw new Error('PDF 有密码保护，请先另存为未加密副本。');
    throw new Error(error.name === 'InvalidPDFException' ? 'PDF 文件不完整或已损坏。' : (error.message || 'PDF 读取失败。'));
  }
  const textCache = new Map();
  function loadText(index, page) {
    if (!textCache.has(index)) {
      const job = WordLensPdfText.pageText(page, pdfjs, info);
      textCache.set(index, job);
      job.catch(() => { if (textCache.get(index) === job) textCache.delete(index); });
      if (textCache.size > 3) textCache.delete(textCache.keys().next().value);
    }
    return textCache.get(index);
  }
  const info = (await pdf.getMetadata().catch(() => ({info:null}))).info;
  return { count: pdf.numPages, unit: '页', kind: 'pdf', destroy, cancel: cancelDrawing,
    async render(index, host, zoom) {
      cancelDrawing(); const ticket=renderSequence;
      const page=await pdf.getPage(index+1);
      try {
        if(ticket!==renderSequence)return false;
        const base=page.getViewport({scale:1});
        fitWidth=host.clientWidth;
        const scale=zoom==='fit' ? Math.max(0.1,(host.clientWidth-2)/base.width) : Number(zoom);
        const viewport=page.getViewport({scale:Math.min(3,Math.max(0.1,scale))});
        const pixelRatio=Math.min(devicePixelRatio||1,2,16384/Math.max(viewport.width,viewport.height),Math.sqrt(16000000/(viewport.width*viewport.height)));
        const sheet=document.createElement('div');sheet.className='pdf-sheet';
        sheet.style.width=viewport.width+'px';sheet.style.height=viewport.height+'px';
        const canvas=document.createElement('canvas');canvas.setAttribute('aria-hidden','true');
        canvas.width=Math.max(1,Math.ceil(viewport.width*pixelRatio));canvas.height=Math.max(1,Math.ceil(viewport.height*pixelRatio));
        canvas.style.width=viewport.width+'px';canvas.style.height=viewport.height+'px';
        const layer=document.createElement('div');layer.className='textLayer';layer.setAttribute('aria-label','PDF 可选文字');
        const totalScale=viewport.scale*page.userUnit;
        layer.style.setProperty('--total-scale-factor',totalScale);
        sheet.append(canvas,layer);host.replaceChildren(sheet);
        const current={canvas:page.render({canvasContext:canvas.getContext('2d'),viewport,transform:[pixelRatio,0,0,pixelRatio,0,0]}),text:null};drawing=current;
        const outcomes=await Promise.allSettled([current.canvas.promise,loadText(index,page)]);
        if(ticket!==renderSequence)return false;
        if (outcomes[0].status === 'rejected') throw Error('PDF 绘制失败，请切换到文字模式。');
        if (outcomes[1].status === 'rejected') return false;
        const text=outcomes[1].value;
        current.text=new pdfjs.TextLayer({textContentSource:text,container:layer,viewport});
        // PDF.js exposes unrotated text coordinates. Rotate only this layer,
        // keeping the bitmap at the exact PDF viewport dimensions.
        layer.style.width=viewport.rawDims.pageWidth*totalScale+'px';
        layer.style.height=viewport.rawDims.pageHeight*totalScale+'px';
        const rotation=viewport.rotation;
        layer.style.transform=rotation===90 ? `translateX(${viewport.width}px) rotate(90deg)` : rotation===180 ? `translate(${viewport.width}px,${viewport.height}px) rotate(180deg)` : rotation===270 ? `translateY(${viewport.height}px) rotate(270deg)` : '';
        await current.text.render();
        if (ticket !== renderSequence) return false;
        WordLensPdfText.registerLayer(current.text.textDivs, text.items);
        return text.items.some(item=>typeof item.str==='string' && item.str.trim());
      } finally { page.cleanup(); }
    },
    async raster(index) {
      const page = await pdf.getPage(index + 1);
      try {
        const base = page.getViewport({ scale: 1 });
        const scale = Math.min(2450 / Math.max(base.width, base.height), Math.sqrt(4100000 / (base.width * base.height)));
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.ceil(viewport.width)); canvas.height = Math.max(1, Math.ceil(viewport.height));
        const task = page.render({ canvasContext: canvas.getContext('2d'), viewport });
        drawing = { canvas: task };
        await task.promise;
        return canvas;
      } finally { page.cleanup(); }
    },
    async page(index) {
      const page = await pdf.getPage(index + 1);
      try { const text = await loadText(index, page); return D.pdfLines(text.items); }
      finally { page.cleanup(); }
    }
  };
}

async function dispose(doc) {
  try { await doc?.destroy(); } catch { /* A cancelled worker may already have stopped. */ }
}
function resetView() {
  clearTimeout(resizeTimer);
  ++sequence;
  model?.cancel?.();
  clearSelection();
  setRecognition(false);
}
function closeDocument() {
  ++opening;
  resetView();
  void dispose(model);
  model = null; current = 0; cache.clear();
  byId('original').replaceChildren(); showRecognition(null);
  byId('file-name').textContent = byId('file-name').title = ''; select.replaceChildren();
  paper.hidden = true; byId('welcome').hidden = false;
  busy(false); status(''); window.scrollTo(0, 0);
}
async function openFile(source) {
  if (!source) return;
  const ticket = ++opening;
  resetView(); busy(true);
  status('正在本机打开文件…');
  try {
    const file = await source;
    if (ticket !== opening) return;
    if (file.size > D.LIMITS.file) throw new Error('文件超过 50 MB，请拆分后再打开。');
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (ticket !== opening) return;
    const next = await D.openFileData(bytes, file.name, { pdf: pdfDocument, image: raster.imageDocument });
    if (ticket !== opening) { await dispose(next); return; }
    // Some Office and EPUB errors only surface when the first part is
    // decompressed. Keep a working file if its replacement has no usable page.
    let initialLines;
    if (next.count === 1 && next.page && next.kind !== 'pdf') {
      try { initialLines = await next.page(0); }
      catch (error) { await dispose(next); throw error; }
      if (ticket !== opening) { await dispose(next); return; }
    }
    const previous = model;
    model = next; current = 0; cache.clear();
    void dispose(previous);
    pdfMode.value = 'original'; pdfZoom.value = 'fit';
    byId('pdf-controls').hidden = next.kind !== 'pdf';
    byId('welcome').hidden = true; paper.hidden = false;
    byId('file-name').textContent = file.name;
    byId('file-name').title = file.name;
    byId('file-type').textContent = next.kind === 'pdf' ? 'PDF' : file.name.split('.').at(-1).slice(0, 8).toUpperCase();
    const choices = document.createDocumentFragment();
    for (let i = 0; i < next.count; i++) {
      const option = document.createElement('option');
      option.value = String(i);
      option.textContent = next.titles?.[i] ? (i + 1) + ' · ' + next.titles[i] : String(i + 1);
      choices.append(option);
    }
    select.replaceChildren(choices);
    byId('page-count').textContent = '/ ' + next.count + (next.unit === '文档' ? '' : ' ' + next.unit);
    byId('page-tools').hidden = next.count < 2 && !['slides','pdf','sheet'].includes(next.kind);
    window.scrollTo(0, 0);
    await renderPage(0, false, initialLines);
  } catch (error) {
    if (ticket !== opening) return;
    if (model) await renderPage(current, true);
    if (ticket !== opening) return;
    busy(false); status(error.message || '文件读取失败，请重新保存后再试。', true);
  }
}
async function recognizePage() {
  if (loading || !canRecognize || !model) return;
  const ticket = ++sequence, doc = model, index = current;
  clearTimeout(resizeTimer);
  clearSelection(); busy(true);
  try {
    if (!cache.has(index)) {
      const lines = [];
      status('正在本机识别英文…');
      if (doc.images) {
        const images = await doc.images(index);
        let decoded = 0;
        for (const read of images) {
          if (sequence !== ticket) return;
          const canvas = await read().then(raster.decode).catch(() => null);
          if (!canvas) continue;
          try {
            if (sequence !== ticket) return;
            status('正在本机识别图片 ' + (++decoded) + ' / ' + images.length + '…');
            lines.push(...await raster.recognize(canvas));
          } finally { canvas.width = canvas.height = 0; }
        }
        if (!decoded) throw Error('课件中的图片无法读取。请导出为 PDF 后再试。');
      } else {
        const canvas = doc.canvas || await doc.raster(index);
        try {
          if (sequence !== ticket) return;
          lines.push(...await raster.recognize(canvas));
        } finally { if (canvas !== doc.canvas) canvas.width = canvas.height = 0; }
      }
      if (sequence !== ticket) return;
      const cleaned = lines.map(line => line.trim()).filter(Boolean);
      if (!cleaned.length) throw Error('没有识别出英文，请换用更清晰的图片或其他页。');
      cache.set(index, cleaned);
      if (cache.size > 8) cache.delete(cache.keys().next().value);
    }
    showRecognition(cache.get(index));
    status('');
    ocrOutput.scrollIntoView({ block: 'start' });
  } catch (error) {
    if (sequence === ticket) status(error.message || '识别失败，请检查 Windows 辅助组件。', true);
  } finally {
    if (sequence === ticket) busy(false);
  }
}

input.accept = D.extensions.map(ext => '.' + ext).join(',');
for (const id of ['open-file','choose-file']) byId(id).addEventListener('click', () => input.click());
input.addEventListener('change', () => { const file = input.files[0]; input.value = ''; void openFile(file); });
byId('close-document').addEventListener('click', closeDocument);
byId('dismiss-message').addEventListener('click', () => status(''));
select.addEventListener('change', () => renderPage(Number(select.value)));
pdfMode.addEventListener('change', () => renderPage(current));
pdfZoom.addEventListener('change', () => renderPage(current, true));
ocrButton.addEventListener('click', recognizePage);
readText.addEventListener('click', () => {
  pdfMode.value = 'text';
  return renderPage(current);
});
document.addEventListener('selectionchange', () => {
  if (selectionHint && !window.getSelection()?.isCollapsed) status('');
});
lookup.addEventListener('mousedown', event => event.preventDefault());
lookup.addEventListener('click', () => {
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed || !content.contains(selection.getRangeAt(0).commonAncestorContainer)) {
    status('请先在正文里选中一个英文单词、短语或句子。');
    selectionHint = true; return;
  }
  if (!WordLensCore.normalizeText(WordLensPdfText.selectionText(selection))) {
    status('请只选英文部分，去掉中文与公式，每次最多 ' + WordLensCore.MAX_TEXT_LENGTH + ' 个字符。');
    selectionHint = true; return;
  }
  status(''); document.dispatchEvent(new Event('wordlens-lookup-current'));
});
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  if (!loading && model?.kind === 'pdf' && pdfMode.value === 'original' && pdfZoom.value === 'fit') {
    resizeTimer = setTimeout(() => {
      // Ignore height-only resizes and transient changes caused by a scrollbar.
      // They do not warrant destroying a live PDF text layer or its selection.
      if (!loading && Math.abs(byId('original').clientWidth - fitWidth) > 18) void renderPage(current, true);
    }, 210);
  }
});
byId('previous').addEventListener('click', () => renderPage(current - 1));
byId('next').addEventListener('click', () => renderPage(current + 1));
document.addEventListener('keydown', event => {
  if (!model || loading || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
    event.target.closest?.('input,select,textarea,[contenteditable],#wordlens-card-host')) return;
  const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
  if (!step || current + step < 0 || current + step >= model.count || !window.getSelection()?.isCollapsed) return;
  event.preventDefault(); void renderPage(current + step);
});
async function exampleFile() {
  const response = await fetch(chrome.runtime.getURL('examples/reading.pdf'));
  if (!response.ok) throw new Error('示例文件读取失败，请重新加载扩展。');
  return new File([await response.arrayBuffer()], 'WordLens 示例课件.pdf');
}
byId('open-example').addEventListener('click', () => openFile(exampleFile()));
function fileDrag(event) {
  if (!event.dataTransfer?.types.includes('Files')) return;
  event.preventDefault(); event.dataTransfer.dropEffect = 'copy';
  document.body.classList.add('dragging');
}
window.addEventListener('dragenter', fileDrag);
window.addEventListener('dragover', fileDrag);
window.addEventListener('dragleave', event => { if (!event.relatedTarget) document.body.classList.remove('dragging'); });
window.addEventListener('drop', event => {
  event.preventDefault(); document.body.classList.remove('dragging');
  const files = event.dataTransfer?.files;
  if (files?.length) void openFile(files[0]);
});
