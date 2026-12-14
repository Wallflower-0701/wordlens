/* Read documents locally. Only plain text and decoded pixels enter the live page. */
(function (root) {
  'use strict';
  const LIMITS = Object.freeze({ file: 50 * 1024 * 1024, part: 10 * 1024 * 1024, text: 2000000, entries: 10000, pages: 2000 });
  const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
  const P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const S = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const NS = new Map([[W, 'wordprocessingml'], [S, 'spreadsheetml'], [P, 'presentationml'], [A, 'drawingml']]);
  const strict = ns => ns === R ? 'http://purl.oclc.org/ooxml/officeDocument/relationships' :
    NS.has(ns) ? 'http://purl.oclc.org/ooxml/' + NS.get(ns) + '/main' : ns;
  const matches = (node, ns) => node.namespaceURI === ns || node.namespaceURI === strict(ns);
  function textModel(lines, unit = '节') {
    boundedText(lines.join('\n'));
    // Keep long transcripts and CSV exports from creating millions of nodes.
    const pages = []; let page = [], length = 0;
    for (const line of lines) {
      if (page.length && (page.length >= 1200 || length + line.length > 60000)) {
        pages.push(page); page = []; length = 0;
      }
      length += line.length; page.push(line);
    }
    if (page.length || !pages.length) pages.push(page);
    return { kind: 'text', count: pages.length, unit: pages.length === 1 ? '文档' : unit,
      page: async i => pages[i], destroy() {} };
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n >>> 0;
  });
  function crc32(bytes) {
    let crc = 0xffffffff;
    for (const b of bytes) crc = crcTable[(crc ^ b) & 255] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }
  function bytesOf(value) { return value instanceof Uint8Array ? value : new Uint8Array(value); }
  function checkSize(bytes) {
    if (!bytes.length) throw new Error('文件是空的，请选择其他文件。');
    if (bytes.length > LIMITS.file) throw new Error('文件超过 50 MB，请拆分后再打开。');
  }
  function boundedText(text) {
    if (text.length > LIMITS.text) throw new Error('文字过多，请拆分文档后再打开。');
    return text.replace(/\u0000/g, '').replace(/\r\n?/g, '\n');
  }
  async function openZip(value) {
    const bytes = bytesOf(value); checkSize(bytes);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const u16 = p => view.getUint16(p, true), u32 = p => view.getUint32(p, true);
    let end = -1;
    for (let p = bytes.length - 22; p >= Math.max(0, bytes.length - 65557); p--) {
      if (u32(p) === 0x06054b50 && p + 22 + u16(p + 20) === bytes.length) { end = p; break; }
    }
    if (end < 0) throw new Error('文档压缩结构不完整，请重新保存或下载文件。');
    const count = u16(end + 10), start = u32(end + 16), size = u32(end + 12);
    if (u16(end + 4) || u16(end + 6) || count !== u16(end + 8) || count > LIMITS.entries || count === 65535 || start + size !== end) throw new Error('不支持这个文档的压缩格式，请另存为未加密的新文件。');
    const entries = new Map(); let pos = start;
    const decoder = new TextDecoder('utf-8', { fatal: true });
    for (let i = 0; i < count; i++) {
      if (pos + 46 > end || u32(pos) !== 0x02014b50) throw new Error('文档目录已损坏。');
      const length = u16(pos + 28), extra = u16(pos + 30), comment = u16(pos + 32);
      const next = pos + 46 + length + extra + comment;
      if (next > end || u16(pos + 34)) throw new Error('文档目录已损坏。');
      const name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + length));
      if (entries.has(name)) throw new Error('文档包含重复条目，请重新保存。');
      entries.set(name, { flags: u16(pos + 8), method: u16(pos + 10), crc: u32(pos + 16), compressed: u32(pos + 20), size: u32(pos + 24), offset: u32(pos + 42) });
      pos = next;
    }
    if (pos !== end) throw new Error('文档目录已损坏。');
    return {
      has: name => entries.has(name),
      async read(name, binary = false) {
        const e = entries.get(name);
        if (!e) throw new Error('文档缺少必要内容，请重新保存文件。');
        if (e.flags & 1) throw new Error('暂不支持加密文档，请先另存为未加密副本。');
        if (e.size > LIMITS.part || ![0, 8].includes(e.method)) throw new Error('文档内容过大或压缩方式不受支持，请拆分或重新保存。');
        const p = e.offset;
        if (p + 30 > start || u32(p) !== 0x04034b50 || u16(p + 8) !== e.method || (u16(p + 6) & 1)) throw new Error('文档数据已损坏。');
        const begin = p + 30 + u16(p + 26) + u16(p + 28);
        if (begin + e.compressed > start) throw new Error('文档数据不完整。');
        if (decoder.decode(bytes.subarray(p + 30, p + 30 + u16(p + 26))) !== name) throw new Error('文档数据已损坏。');
        const input = bytes.subarray(begin, begin + e.compressed);
        let output = input;
        if (e.method === 8) {
          let transform;
          try { transform = new DecompressionStream('deflate-raw'); }
          catch { throw new Error('浏览器版本较旧，请更新 Edge / Chrome 后再打开 Office 文档。'); }
          const reader = new Blob([input]).stream().pipeThrough(transform).getReader();
          const chunks = []; let length = 0;
          try {
            while (true) {
              const item = await reader.read(); if (item.done) break;
              length += item.value.length;
              if (length > e.size || length > LIMITS.part) throw new Error('文档解压后过大或数据已损坏。');
              chunks.push(item.value);
            }
          } catch (error) {
            await reader.cancel().catch(() => {});
            throw new Error(/文档/.test(error.message) ? error.message : '文档解压失败，文件可能已损坏，请重新保存或下载。');
          }
          output = new Uint8Array(length); let at = 0;
          for (const chunk of chunks) { output.set(chunk, at); at += chunk.length; }
        }
        if (output.length !== e.size || crc32(output) !== e.crc) throw new Error('文档校验失败，请重新保存或下载文件。');
        if (binary) return output;
        if (output[0] === 0xff && output[1] === 0xfe) return new TextDecoder('utf-16le').decode(output);
        if (output[0] === 0xfe && output[1] === 0xff) return new TextDecoder('utf-16be').decode(output);
        return decoder.decode(output);
      }
    };
  }
  function xml(source, Parser = root.DOMParser) {
    if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw new Error('文档包含不支持的 XML 声明。');
    const doc = new Parser().parseFromString(source, 'application/xml');
    if (!doc.documentElement || doc.getElementsByTagName('parsererror').length) throw new Error('文档文字结构已损坏。');
    return doc;
  }
  function descendants(node, ns, name) {
    return Array.from(node.getElementsByTagNameNS('*', name)).filter(child => matches(child, ns));
  }
  function visible(node, stop) {
    for (let parent = node.parentNode; parent && parent !== stop; parent = parent.parentNode) {
      if (matches(parent, W) && ['del','moveFrom'].includes(parent.localName)) return false;
      if (parent.localName === 'Fallback' && parent.parentNode?.localName === 'AlternateContent' &&
          Array.from(parent.parentNode.childNodes).some(child => child.localName === 'Choice')) return false;
    }
    return true;
  }
  function runText(node, ns) {
    let text = '';
    function walk(parent, depth = 0) {
      if (depth > 96) throw new Error('文档文字结构过于复杂，请另存为 PDF 后重试。');
      for (const child of Array.from(parent.childNodes)) {
        if (child.nodeType !== 1) continue;
        if (matches(child, ns) && child.localName === 't') text += child.textContent;
        else if (matches(child, ns) && ['br', 'cr'].includes(child.localName)) text += '\n';
        else if (matches(child, ns) && child.localName === 'tab') text += '\t';
        else if (matches(child, ns) && child.localName === 'noBreakHyphen') text += '-';
        else if (matches(child, ns) && child.localName === 'p') continue;
        else if (matches(child, W) && ['del','moveFrom'].includes(child.localName)) continue;
        else if (matches(child, S) && child.localName === 'rPh') continue;
        else if (child.localName !== 'Fallback' || visible(child.firstChild || child, parent.parentNode)) walk(child, depth + 1);
      }
    }
    walk(node); return boundedText(text).trim();
  }
  function paragraphs(doc, ns) {
    const lines = descendants(doc, ns, 'p').filter(p => visible(p, doc)).map(p => runText(p, ns)).filter(Boolean);
    boundedText(lines.join('\n')); return lines;
  }
  function relationshipPath(target, directory = 'ppt', folder = 'slides', suffix = '.xml') {
    if (!target || /[\\?#:]/.test(target)) throw new Error('文档引用格式不受支持。');
    const parts = target.startsWith('/') ? [] : directory.split('/');
    for (const part of target.split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') { if (!parts.length) throw new Error('文档路径无效。'); parts.pop(); }
      else parts.push(part);
    }
    const path = parts.join('/');
    if (!path.startsWith(directory.split('/')[0] + '/' + folder + '/') || !path.endsWith(suffix)) throw new Error('文档引用路径无效。');
    return path;
  }
  const relationId = node => node.getAttributeNS(R, 'id') || node.getAttributeNS(strict(R), 'id');
  async function imagePaths(archive, doc, path, Parser, limit = 8) {
    const slash = path.lastIndexOf('/'), dir = path.slice(0, slash);
    const relPath = dir + '/_rels/' + path.slice(slash + 1) + '.rels';
    if (!archive.has(relPath)) return [];
    const links = xml(await archive.read(relPath), Parser);
    const targets = new Map(descendants(links, REL, 'Relationship').map(r => [r.getAttribute('Id'), r]));
    const images = new Set();
    for (const node of Array.from(doc.getElementsByTagName('*'))) {
      const drawing = matches(node, A) && node.localName === 'blip';
      const legacy = node.namespaceURI === 'urn:schemas-microsoft-com:vml' && node.localName === 'imagedata';
      if ((!drawing && !legacy) || !visible(node, doc)) continue;
      const id = drawing ? node.getAttributeNS(R, 'embed') || node.getAttributeNS(strict(R), 'embed') : relationId(node);
      const rel = targets.get(id);
      if (!rel || rel.getAttribute('TargetMode') === 'External' || !rel.getAttribute('Type')?.endsWith('/image')) continue;
      const target = rel.getAttribute('Target');
      if (!/\.(?:png|jpe?g|webp|gif|bmp)$/i.test(target)) continue;
      let image;
      try { image = relationshipPath(decodeURIComponent(target), dir, 'media', ''); } catch { continue; }
      if (archive.has(image)) images.add(image);
      if (images.size >= limit) break;
    }
    return Array.from(images);
  }
  async function wordModel(archive, Parser) {
    const doc = xml(await archive.read('word/document.xml'), Parser);
    const lines = paragraphs(doc, W);
    const text = textModel(lines);
    // DOCX has no reliable physical page boundaries. Put each embedded image
    // after the text in its own selectable section, never mix OCR into prose.
    const pictures = await imagePaths(archive, doc, 'word/document.xml', Parser, LIMITS.pages).catch(() => []);
    if (!pictures.length) return text;
    const sections = lines.length ? text.count : 0;
    if (sections + pictures.length > LIMITS.pages) throw new Error('文档包含过多插图和章节，请拆分后再打开。');
    const titles = Array.from({length: sections}, (_, i) => sections > 1 ? '正文 ' + (i + 1) : '正文');
    return { kind: 'text', unit: '节', count: sections + pictures.length,
      titles: titles.concat(pictures.map((_, i) => '插图 ' + (i + 1))),
      page: async i => i < sections ? text.page(i) : [],
      images: async i => i < sections ? [] : [() => archive.read(pictures[i - sections], true)],
      destroy() { text.destroy(); } };
  }
  async function openOffice(value, extension, Parser) {
    if (bytesOf(value)[0] === 0xd0 && bytesOf(value)[1] === 0xcf) throw new Error('此 Office 文件可能已加密或使用旧格式，请另存为未加密副本。');
    const archive = await openZip(value);
    if (['odt','odp','ods'].includes(extension)) return openDocument(archive, extension, Parser);
    if (['xlsx','xlsm'].includes(extension)) return spreadsheet(archive, Parser);
    if (['docx','docm'].includes(extension)) return wordModel(archive, Parser);
    const presentation = xml(await archive.read('ppt/presentation.xml'), Parser);
    const rels = xml(await archive.read('ppt/_rels/presentation.xml.rels'), Parser);
    const targets = new Map(descendants(rels, REL, 'Relationship').map(rel => [rel.getAttribute('Id'), rel]));
    const ids = descendants(presentation, P, 'sldId');
    if (!ids.length || ids.length > LIMITS.pages) throw new Error('幻灯片为空或超过 2000 页，请拆分后再打开。');
    const paths = ids.map(id => {
      const rel = targets.get(relationId(id));
      if (!rel || rel.getAttribute('TargetMode') === 'External' || !rel.getAttribute('Type')?.endsWith('/slide')) throw new Error('幻灯片引用无效。');
      return relationshipPath(rel.getAttribute('Target'));
    });
    let last, lastDoc;
    async function slide(index) {
      if (last === index) return lastDoc;
      const doc = xml(await archive.read(paths[index]), Parser);
      last = index; lastDoc = doc; return doc;
    }
    return { count: paths.length, unit: '张', kind: 'slides',
      page: async index => paragraphs(await slide(index), A),
      async images(index) {
        const media = await imagePaths(archive, await slide(index), paths[index], Parser);
        return media.map(path => () => archive.read(path, true));
      },
      destroy() { lastDoc = null; last = null; } };
  }
  function columnIndex(ref, fallback) {
    const letters = /^([A-Za-z]{1,3})[1-9]\d*$/.exec(ref || '')?.[1];
    if (!letters) return fallback;
    let column = 0;
    for (const key of letters.toUpperCase()) column = column * 26 + key.charCodeAt(0) - 64;
    return column;
  }
  function hiddenColumns(doc) {
    // A difference array keeps processing bounded even for overlapping spans.
    const changes = new Int32Array(16386);
    for (const col of descendants(doc, S, 'col')) {
      if (!['1', 'true'].includes(col.getAttribute('hidden'))) continue;
      const start = Number(col.getAttribute('min')), end = Number(col.getAttribute('max'));
      if (!(Number.isInteger(start) && Number.isInteger(end) && start >= 1 && end >= start && end <= 16384)) continue;
      changes[start]++; changes[end + 1]--;
    }
    for (let i = 1; i <= 16384; i++) changes[i] += changes[i - 1];
    return changes;
  }
  async function spreadsheet(archive, Parser) {
    const book = xml(await archive.read('xl/workbook.xml'), Parser);
    const links = xml(await archive.read('xl/_rels/workbook.xml.rels'), Parser);
    const targets = new Map(descendants(links, REL, 'Relationship').map(r => [r.getAttribute('Id'), r]));
    const sheets = [];
    for (const sheet of descendants(book, S, 'sheet')) {
      if (['hidden','veryHidden'].includes(sheet.getAttribute('state'))) continue;
      const rel = targets.get(relationId(sheet));
      if (!rel || rel.getAttribute('TargetMode') === 'External') throw new Error('工作表引用无效。');
      if (!rel.getAttribute('Type')?.endsWith('/worksheet')) continue;
      sheets.push({ title: sheet.getAttribute('name'), path: relationshipPath(rel.getAttribute('Target'), 'xl', 'worksheets') });
    }
    if (!sheets.length || sheets.length > LIMITS.pages) throw new Error('没有可显示的工作表，或工作表数量过多。');
    const shared = archive.has('xl/sharedStrings.xml') ?
      descendants(xml(await archive.read('xl/sharedStrings.xml'), Parser), S, 'si').map(si => runText(si, S)) : [];
    return { kind: 'sheet', count: sheets.length, unit: '表', titles: sheets.map(sheet => sheet.title),
      async page(index) {
        const doc = xml(await archive.read(sheets[index].path), Parser), lines = [];
        let length = 0;
        const hidden = hiddenColumns(doc);
        for (const row of descendants(doc, S, 'row')) {
          if (['1','true'].includes(row.getAttribute('hidden'))) continue;
          const cells = [];
          let column = 0;
          for (const cell of descendants(row, S, 'c')) {
            column = columnIndex(cell.getAttribute('r'), column + 1);
            if (hidden[column] || column > 16384) continue;
            const type = cell.getAttribute('t');
            const v = descendants(cell, S, 'v')[0]?.textContent ?? '';
            const value = type === 's' ? (/^\d+$/.test(v) ? shared[Number(v)] : '') :
              type === 'inlineStr' ? runText(cell, S) : type === 'b' && v ? (v === '1' ? 'TRUE' : 'FALSE') : v;
            if (!value) continue;
            length += value.length + 1;
            if (length > LIMITS.text || lines.length >= 50000) throw new Error('工作表文字过多，请拆分后再试。');
            cells.push(value);
          }
          if (cells.length) lines.push(cells.join('\t'));
        }
        return lines;
      }, destroy() {} };
  }
  async function openDocument(archive, ext, Parser) {
    const doc = xml(await archive.read('content.xml'), Parser);
    const ns = name => 'urn:oasis:names:tc:opendocument:xmlns:' + name + ':1.0';
    const text = ns('text'), table = ns('table');
    function getLines(scope) {
      const result = [];
      let length = 0;
      function visit(node, depth, line) {
        if (depth > 96) throw new Error('文档层级过深，请另存为 PDF。');
        if (node.nodeType === 3 || node.nodeType === 4) {
          if (line) line.push(node.nodeValue);
          return;
        }
        if (node.nodeType !== 1) return;
        const tag = node.localName, uri = node.namespaceURI;
        if (uri === table && (node.getAttributeNS(table, 'display') === 'false' ||
            ['collapse','filter'].includes(node.getAttributeNS(table, 'visibility')))) return;
        if ((uri === ns('presentation') && tag === 'notes') || (uri === ns('office') && tag === 'annotation') ||
            (uri === text && ['tracked-changes','deletion'].includes(tag))) return;
        if (uri === text && ['tab','s','line-break'].includes(tag)) {
          line?.push(tag === 'tab' ? '\t' : tag === 's' ? ' ' : '\n'); return;
        }
        const isLine = uri === text && (tag === 'p' || tag === 'h');
        if (isLine) line = [];
        for (const child of Array.from(node.childNodes)) visit(child, depth + 1, line);
        if (isLine) {
          const value = line.join('').trim();
          length += value.length + 1;
          if (length > LIMITS.text) throw new Error('文档文字过多，请拆分后再试。');
          if (value) result.push(value);
        }
      }
      visit(scope, 0, null);
      return result;
    }
    const body = descendants(doc, ns('office'), 'body')[0];
    if (!body) throw new Error('找不到文档正文。');
    if (ext === 'odt') return textModel(getLines(body));
    const slides = ext === 'odp';
    const items = descendants(body, slides ? ns('drawing') : table, slides ? 'page' : 'table')
      .filter(item => slides || item.getAttributeNS(table, 'display') !== 'false');
    if (!items.length || items.length > LIMITS.pages) throw new Error('找不到页面，或页面数量过多。');
    return { count: items.length, kind: slides ? 'slides' : 'sheet', unit: slides ? '张' : '表',
      titles: items.map(item => item.getAttributeNS(slides ? ns('drawing') : table, 'name')),
      page: async i => getLines(items[i]), destroy() {} };
  }
  function decodePlain(value) {
    const bytes = bytesOf(value); checkSize(bytes);
    let encoding = 'utf-8';
    if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = 'utf-16le';
    if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = 'utf-16be';
    if (encoding === 'utf-8' && bytes.subarray(0, 4096).includes(0)) throw new Error('这个文件不像文本文件，请选择 PPTX、DOCX、PDF 或 UTF-8 文本。');
    let text;
    try { text = new TextDecoder(encoding, { fatal: true }).decode(bytes); }
    catch {
      try {
        if (encoding !== 'utf-8') throw Error();
        text = new TextDecoder('gb18030', { fatal: true }).decode(bytes);
      } catch { throw new Error('文本编码无法识别，请将文件另存为 UTF-8 或带 BOM 的 UTF-16。'); }
    }
    if (/[\u0000-\u0008\u000e-\u001f]/.test(text)) throw new Error('这个文件不像文本文件，请检查格式后重试。');
    return boundedText(text);
  }
  function openPlain(value) { return textModel(decodePlain(value).split('\n')); }
  // The contents of a detached template are inert. Never attach imported
  // elements, dereference links, or create an iframe for local HTML.
  function htmlLines(html) {
    const template = document.createElement('template');
    template.innerHTML = html;
    const lines = [], blocks = /^(?:address|article|aside|blockquote|br|dd|div|dt|figcaption|h[1-6]|hr|li|main|p|pre|section|tr)$/;
    let text = '', budget = 200000;
    function flush() {
      const line = text.replace(/\s+/g, ' ').trim();
      if (line) lines.push(line);
      text = '';
    }
    function visit(node, depth) {
      if (--budget < 0 || depth > 120) throw new Error('网页结构过于复杂，请直接在浏览器打开后划词。');
      if (node.nodeType === 3) { text += node.data; return; }
      const tag = node.localName;
      if (node.nodeType !== 1 || /^(?:script|style|meta|link|title|head|iframe|embed|object|template|noscript|textarea|button|select|svg|canvas)$/.test(tag) ||
        node.hasAttribute('hidden') || node.getAttribute('aria-hidden') === 'true' || node.style?.display === 'none') return;
      if (blocks.test(tag)) flush();
      if (tag === 'td' || tag === 'th') text += ' ';
      for (const child of node.childNodes) visit(child, depth + 1);
      if (blocks.test(tag)) flush();
    }
    for (const node of template.content.childNodes) visit(node, 0);
    flush(); return lines;
  }
  async function openBook(bytes) {
    const archive = await openZip(bytes);
    const meta = xml(await archive.read('META-INF/container.xml'));
    const opf = meta.getElementsByTagNameNS('*', 'rootfile')[0]?.getAttribute('full-path');
    if (!opf || /[\\?#:]|(^|\/)\.\.(\/|$)/.test(opf)) throw new Error('EPUB 目录无效。');
    const book = xml(await archive.read(opf)), parts = new Map();
    for (const item of Array.from(book.getElementsByTagNameNS('*', 'item'))) {
      if (!['text/html','application/xhtml+xml'].includes(item.getAttribute('media-type'))) continue;
      let ref;
      try { ref = decodeURIComponent(item.getAttribute('href').split('#')[0]); } catch { continue; }
      if (!ref || /[\\?:]/.test(ref) || ref.startsWith('/')) continue;
      const path = opf.split('/').slice(0, -1);
      for (const piece of ref.split('/')) {
        if (piece === '..') { if (!path.length) throw new Error('EPUB 章节路径无效。'); path.pop(); }
        else if (piece && piece !== '.') path.push(piece);
      }
      parts.set(item.getAttribute('id'), path.join('/'));
    }
    const chapters = Array.from(book.getElementsByTagNameNS('*', 'itemref'))
      .map(item => parts.get(item.getAttribute('idref'))).filter(Boolean);
    if (!chapters.length || chapters.length > LIMITS.pages) throw new Error('没有可读取的 EPUB 章节，或章节数量过多。');
    return { kind: 'book', count: chapters.length, unit: '章',
      async page(i) { return htmlLines(boundedText(await archive.read(chapters[i]))); }, destroy() {} };
  }
  const formats = {
    office: ['pptx','pptm','ppsx','ppsm','docx','docm','xlsx','xlsm','odt','ods','odp'],
    legacy: ['ppt','pps','doc'], html: ['html','htm','xhtml'], image: ['png','jpg','jpeg','webp','bmp','gif'],
    text: ['txt','md','markdown','csv','tsv','log','json','xml','tex','srt','vtt'], pdf: ['pdf'], book: ['epub']
  };
  const extensions = Object.values(formats).flat();
  async function openFileData(value, name, handlers = {}) {
    const bytes = bytesOf(value); checkSize(bytes);
    let ext = name.toLowerCase().split('.').at(-1);
    const signature = String.fromCharCode(...bytes.subarray(0, 8));
    if (signature.startsWith('%PDF-')) ext = 'pdf';
    if (signature.startsWith('PK') && formats.legacy.includes(ext)) ext = ext === 'doc' ? 'docx' : 'pptx';
    if (formats.office.includes(ext)) return openOffice(bytes, ext, handlers.parser);
    if (formats.legacy.includes(ext)) return root.WordLensLegacy.openLegacy(bytes, ext);
    if (formats.html.includes(ext)) return textModel(htmlLines(decodePlain(bytes)));
    if (formats.text.includes(ext)) return openPlain(bytes);
    if (formats.image.includes(ext)) return handlers.image(bytes);
    if (ext === 'epub') return openBook(bytes);
    if (ext === 'pdf') return handlers.pdf(bytes);
    if (ext === 'xls') throw new Error('旧版 XLS 请先另存为 XLSX 或 CSV，再拖入阅读器。');
    throw new Error('无法读取这个文件。可尝试导出为 PDF、PPTX、DOCX、XLSX 或纯文本。');
  }
  function pdfLines(items) {
    // Use the same baseline and gap rules as the selectable PDF text layer.
    const pdf = root.WordLensPdfText || (typeof require === 'function' && require('./pdf-text.js'));
    const lines = [];
    let line = '', previous = null;
    function flush() {
      if (line.trim()) lines.push(line.trim());
      line = ''; previous = null;
    }
    for (const item of items) {
      if (typeof item.str !== 'string') continue;
      if (item.str) {
        const gap = pdf.separator(previous, item);
        if (gap === '\n') flush();
        else line += gap;
        line += item.str; previous = item;
      }
      if (item.hasEOL) flush();
    }
    flush();
    boundedText(lines.join('\n')); return lines;
  }
  const api = { LIMITS, checkSize, crc32, openZip, openOffice, openPlain, decodePlain, pdfLines, textModel,
    extensions, formats, openFileData, htmlLines };
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.WordLensDocuments = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
