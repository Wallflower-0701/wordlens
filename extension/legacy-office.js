/* Local, read-only Office 97–2003 text extraction. Interpret only the live
 * presentation / main Word story. Never execute macros or open embedded files.
 * Structure references: [MS-CFB], [MS-PPT] §2.1.2, [MS-DOC] §2.4.1. */
(function (root) {
  'use strict';
  const D = root.WordLensDocuments || (typeof require === 'function' && require('./documents.js'));
  const END = 0xfffffffe, FREE = 0xffffffff;
  const bad = () => { throw new Error('旧版 Office 文件结构不完整或版本不支持。请另存为 PPTX、DOCX 或 PDF 后重试。'); };
  const locked = () => { throw new Error('文档已加密，请先保存未加密的副本。'); };
  const utf16 = new TextDecoder('utf-16le'), ansi = new TextDecoder('windows-1252');
  function data(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { u16: index => view.getUint16(index, true), u32: index => view.getUint32(index, true) };
  }
  function compound(bytes) {
    D.checkSize(bytes);
    const { u16, u32 } = data(bytes);
    if (bytes.length < 512 || u32(0) !== 0xe011cfd0 || u32(4) !== 0xe11ab1a1 ||
        u16(28) !== 0xfffe || u16(32) !== 6 || u32(56) !== 4096 ||
        !((u16(26) === 3 && u16(30) === 9) || (u16(26) === 4 && u16(30) === 12))) bad();
    const size = 1 << u16(30), sectors = Math.floor(bytes.length / size) - 1;
    const fatCount = u32(44), difCount = u32(72);
    if (!fatCount || fatCount > sectors || difCount > sectors) bad();
    function sector(id) {
      if (id >= sectors) bad();
      return bytes.subarray((id + 1) * size, (id + 2) * size);
    }
    const fat = [], visited = new Set();
    function collect(table, offset, n) {
      for (let i = 0; i < n && fat.length < fatCount; i++) {
        const id = table(offset + i * 4);
        if (id === FREE) continue;
        if (visited.has(id)) bad();
        visited.add(id);
        fat.push(data(sector(id)).u32);
      }
    }
    collect(u32, 76, 109);
    let next = u32(68);
    for (let i = 0; i < difCount; i++) {
      if (visited.has(next)) bad();
      visited.add(next);
      const dif = data(sector(next)).u32;
      collect(dif, 0, size / 4 - 1);
      next = dif(size - 4);
    }
    if (fat.length !== fatCount) bad();
    const link = id => {
      const read = fat[Math.floor(id * 4 / size)];
      if (!read) bad();
      return read(id * 4 % size);
    };
    function stream(start, length, maximum, unit = size, block = sector, follow = link) {
      if (length > maximum || length > bytes.length) bad();
      const ids = [], seen = new Set();
      for (let id = start; id !== END; id = follow(id)) {
        if (id === FREE || seen.has(id) || ids.length * unit >= (length ?? maximum)) bad();
        seen.add(id); ids.push(id);
      }
      if (length != null && ids.length !== Math.ceil(length / unit)) bad();
      const out = new Uint8Array(length ?? ids.length * unit);
      ids.forEach((id, i) => {
        const chunk = block(id), take = Math.min(unit, out.length - i * unit);
        if (chunk.length < take) bad();
        out.set(chunk.subarray(0, take), i * unit);
      });
      return out;
    }
    const dir = stream(u32(48), null, D.LIMITS.entries * 128 + size);
    const d = data(dir), entries = new Map();
    if (dir[66] !== 5) bad();
    const sizeAt = p => {
      if (u16(26) === 4 && d.u32(p + 124)) bad();
      return d.u32(p + 120);
    };
    // Follow only the root's sibling tree. A Word/PPT file embedded in
    // another object must never supply the main document's text.
    const todo = [d.u32(76)], expanded = new Set();
    while (todo.length) {
      const id = todo.pop();
      if (id === FREE) continue;
      if (!id || expanded.has(id) || id * 128 >= dir.length || expanded.size >= D.LIMITS.entries) bad();
      expanded.add(id);
      const p = id * 128, len = d.u16(p + 64);
      if (len < 2 || len > 64 || len % 2) bad();
      todo.push(d.u32(p + 68), d.u32(p + 72));
      if (dir[p + 66] !== 2) continue;
      const name = utf16.decode(dir.subarray(p, p + len - 2)).toLowerCase();
      if (entries.has(name)) bad();
      entries.set(name, { start: d.u32(p + 116), length: sizeAt(p) });
    }
    if (entries.has('encryptedpackage') || entries.has('encryptioninfo')) locked();
    let mini, miniLink;
    return name => {
      const e = entries.get(name.toLowerCase());
      if (!e) bad();
      if (e.length >= 4096) return stream(e.start, e.length, D.LIMITS.file);
      if (!mini) {
        mini = stream(d.u32(116), sizeAt(0), D.LIMITS.file);
        miniLink = data(stream(u32(60), u32(64) * size, D.LIMITS.file)).u32;
      }
      return stream(e.start, e.length, 4096, 64, id => mini.subarray(id * 64, (id + 1) * 64), id => miniLink(id * 4));
    };
  }
  function lines(text) {
    return text.replace(/[\r\v\f\u2028\u2029]/g, '\n').replace(/\x07/g, '\t').replace(/[\x00-\x06\x08\x0e-\x1f]/g, '')
      .split('\n').map(line => line.trim()).filter(Boolean);
  }
  function presentation(stream) {
    const latest = stream('Current User'), bytes = stream('PowerPoint Document');
    const user = data(latest), { u16, u32 } = data(bytes);
    if (user.u16(2) !== 0x0ff6) bad();
    if (user.u32(12) === 0xf3d1c4df) locked();
    const offsets = new Map(), edits = new Set();
    let budget = 250000;
    function record(offset, end = bytes.length) {
      if (offset == null || --budget < 0 || offset + 8 > end) bad();
      const flags = u16(offset), p = offset + 8, stop = p + u32(offset + 4);
      if (stop > end) bad();
      return { type: u16(offset + 2), container: (flags & 15) === 15, instance: flags >>> 4, p, stop };
    }
    function* children(parent) {
      let p = parent.p;
      while (p < parent.stop) {
        const child = record(p, parent.stop);
        yield child; p = child.stop;
      }
    }
    let docId;
    for (let off = user.u32(16); off; ) {
      if (edits.has(off) || edits.size >= 2048) bad();
      edits.add(off);
      const edit = record(off);
      if (edit.type !== 0x0ff5 || edit.stop - edit.p < 28) bad();
      if (edit.stop - edit.p >= 32 && u32(edit.p + 28)) locked();
      docId ??= u32(edit.p + 16);
      const dir = record(u32(edit.p + 12));
      if (dir.type !== 0x1772 && dir.type !== 0x1771) bad();
      for (let p = dir.p; p < dir.stop;) {
        const entry = u32(p), first = entry & 0xfffff, count = entry >>> 20;
        p += 4; budget -= count;
        if (!count || budget < 0 || p + count * 4 > dir.stop) bad();
        for (let i = 0; i < count; i++, p += 4) if (!offsets.has(first + i)) offsets.set(first + i, u32(p));
      }
      off = u32(edit.p + 8);
    }
    const doc = record(offsets.get(docId));
    if (doc.type !== 0x03e8) bad();
    const slides = [];
    let total = 0;
    function append(slide, atom) {
      if (atom.type !== 0xfa0 && atom.type !== 0xfa8) return;
      const wide = atom.type === 0xfa0;
      total += (atom.stop - atom.p) / (wide ? 2 : 1);
      if (total > D.LIMITS.text || !Number.isInteger(total)) bad();
      const text = (wide ? utf16 : ansi).decode(bytes.subarray(atom.p, atom.stop));
      for (const line of lines(text)) slide.text.push(line);
    }
    for (const list of children(doc)) {
      if (list.type !== 0xff0 || list.instance !== 0) continue;
      let slide;
      for (const atom of children(list)) {
        if (atom.type === 0x3f3) {
          if (atom.stop - atom.p < 4 || slides.length >= D.LIMITS.pages) bad();
          slide = { id: u32(atom.p), text: [] }; slides.push(slide);
        } else if (slide) append(slide, atom);
      }
    }
    if (!slides.length) bad();
    function shapes(slide, group, depth) {
      if (depth > 32) bad();
      for (const item of children(group)) {
        if (item.type === 0xf00d) {
          for (const atom of children(item)) append(slide, atom);
        } else if (item.container && [0x40c, 0xf002, 0xf003, 0xf004].includes(item.type)) shapes(slide, item, depth + 1);
      }
    }
    for (const slide of slides) {
      const item = record(offsets.get(slide.id));
      if (item.type !== 0x3ee) bad();
      shapes(slide, item, 0);
    }
    return { count: slides.length, unit: '张', kind: 'slides', page: async i => slides[i].text, destroy() {} };
  }
  function wordDocument(stream) {
    const bytes = stream('WordDocument'), { u16, u32 } = data(bytes);
    if (u16(0) !== 0xa5ec || u16(2) < 0xc1) bad();
    const flags = u16(10);
    if (flags & 0x8100) locked();
    const table = stream(flags & 0x200 ? '1Table' : '0Table'), t = data(table);
    const rgLw = 34 + u16(32) * 2, chars = u32(rgLw + 14), fc = rgLw + 2 + u16(rgLw) * 4;
    if (u16(rgLw) < 4 || u16(fc) < 34 || chars > D.LIMITS.text) bad();
    let p = u32(fc + 2 + 33 * 8);
    const end = p + u32(fc + 6 + 33 * 8);
    if (end > table.length) bad();
    while (p < end && table[p] === 1) p += 3 + t.u16(p + 1);
    if (p >= end || table[p] !== 2) bad();
    const size = t.u32(p + 1), n = (size - 4) / 12; p += 5;
    if (!Number.isInteger(n) || n < 0 || n > 150000 || p + size > end || t.u32(p) !== 0 || t.u32(p + 4 * n) < chars) bad();
    const pieces = [];
    for (let i = 0; i < n; i++) {
      const start = t.u32(p + i * 4), stop = Math.min(chars, t.u32(p + i * 4 + 4));
      if (start >= chars) break;
      if (stop < start) bad();
      const location = t.u32(p + (n + 1) * 4 + i * 8 + 2), compressed = !!(location & 0x40000000);
      const at = (location & 0x3fffffff) / (compressed ? 2 : 1), last = at + (stop - start) * (compressed ? 1 : 2);
      if (!Number.isInteger(at) || last > bytes.length) bad();
      pieces.push((compressed ? ansi : utf16).decode(bytes.subarray(at, last)));
    }
    // Word fields contain an instruction, followed by their displayed value.
    const visible = [], fields = [];
    let hidden = 0;
    for (const c of pieces.join('')) {
      if (c === '\x13') { fields.push(true); hidden++; }
      else if (c === '\x14' && fields.at(-1)) { fields[fields.length - 1] = false; hidden--; }
      else if (c === '\x15') { if (fields.pop()) hidden--; }
      else if (!hidden) visible.push(c);
    }
    return D.textModel(lines(visible.join('')));
  }
  function openLegacy(value, ext) {
    try {
      const stream = compound(value instanceof Uint8Array ? value : new Uint8Array(value));
      return ext === 'doc' ? wordDocument(stream) : presentation(stream);
    } catch (error) {
      if (error instanceof RangeError) bad();
      throw error;
    }
  }
  const api = { openLegacy };
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.WordLensLegacy = api;
})(globalThis);
