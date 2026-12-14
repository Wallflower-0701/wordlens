(function (root) {
  'use strict';
  const T1 = new Map([[21, '–'], [27, 'ff'], [28, 'fi'], [29, 'fl'], [30, 'ffi'], [31, 'ffl']]);
  const LIGATURES = Object.freeze({ 'ﬀ': 'ff', 'ﬁ': 'fi', 'ﬂ': 'fl', 'ﬃ': 'ffi', 'ﬄ': 'ffl', 'ﬅ': 'st', 'ﬆ': 'st' });
  function isTex(info) {
    return /^TeX$/i.test(info?.Creator || '') && /pdfTeX/i.test(info?.Producer || '');
  }
  function numericTexFont(font, code) {
    if (font?.type !== 'Type3' || !(font.differences instanceof Map) || font.differences.get(code) !== `a${code}`) return false;
    let letters = 0;
    for (const [key, name] of font.differences) {
      if (name === '.notdef') continue;
      if (name !== `a${key}`) return false;
      if (key >= 65 && key <= 122) letters++;
    }
    return letters >= 2;
  }
  function repairsForPage(info, operators, fontForName, OPS, items) {
    const repairs = new Map();
    if (!isTex(info)) return repairs;
    const evidence = new Map(), stack = []; let fontName = null;
    for (let i = 0; i < operators.fnArray.length; i++) {
      const op = operators.fnArray[i], args = operators.argsArray[i];
      if (op === OPS.save) stack.push(fontName);
      else if (op === OPS.restore) fontName = stack.pop() ?? null;
      else if (op === OPS.setFont) fontName = args[0];
      else if (op === OPS.showText) {
        for (const glyph of args[0]) {
          if (!glyph || typeof glyph !== 'object' || glyph.unicode?.length !== 1) continue;
          const code = glyph.unicode.charCodeAt(0);
          if (!T1.has(code)) continue;
          const found = evidence.get(code) || { valid: true, count: 0 }; found.count++;
          let font; try { font = fontForName(fontName); } catch {}
          found.valid &&= glyph.originalCharCode === code && glyph.operatorListId === `a${code}` && numericTexFont(font, code);
          evidence.set(code, found);
        }
      }
    }
    for (const [code, found] of evidence) {
      const character = String.fromCharCode(code);
      const count = items.reduce((sum, item) => sum + (typeof item.str === 'string' ? item.str.split(character).length - 1 : 0), 0);
      // TextContent may coalesce fonts. Require every occurrence to be accounted
      // for by the drawing operators; never guess from a control byte alone.
      if (found.valid && count === found.count) repairs.set(character, T1.get(code));
    }
    return repairs;
  }
  function normalizeItems(items, repairs = new Map()) {
    return items.map(item => {
      if (typeof item.str !== 'string') return item;
      const str = item.str.replace(/[ﬀ-ﬆ]/g, character => LIGATURES[character] || character)
        .replace(/[\u0015\u001b-\u001f]/g, character => repairs.get(character) ?? character);
      return str === item.str ? item : { ...item, str };
    });
  }
  async function pageText(page, pdfjs, info) {
    const content = await page.getTextContent(); let repairs = new Map();
    if (isTex(info)) {
      try {
        const operators = await page.getOperatorList();
        repairs = repairsForPage(info, operators, name => page.commonObjs.get(name), pdfjs.OPS, content.items);
      } catch {} // An undecodable font must not discard the rest of the page.
    }
    return { ...content, items: normalizeItems(content.items, repairs), repairedMappings: repairs.size };
  }
  const ranges = new WeakMap();
  function separator(before, after) {
    if (!before || !after) return '';
    if (before.hasEOL) return '\n';
    if (!before.transform || !after.transform || before.dir === 'ttb' || after.dir === 'ttb') return '';
    const [a, b, , , x, y] = before.transform, norm = Math.hypot(a, b);
    if (!norm) return '';
    const dx = after.transform[4] - x, dy = after.transform[5] - y;
    const em = Math.max(1, Math.abs(after.height || before.height || norm));
    if (Math.abs(dy * a - dx * b) / norm > em * 0.55) return '\n';
    if (/\s$/.test(before.str) || /^\s/.test(after.str)) return '';
    const gap = (dx * a + dy * b) / norm - (before.width || 0);
    return gap > Math.max(0.5, em * 0.12) ? ' ' : '';
  }
  function registerLayer(divs, items) {
    const runs = [];
    let index = 0, before, breakBefore = false;
    for (const item of items) {
      if (typeof item.str !== 'string') continue;
      const node = divs[index++]?.firstChild;
      if (!node || node.nodeType !== 3 || !item.str) { breakBefore ||= !!item.hasEOL; continue; }
      const run = { node, runs, index: runs.length, prefix: breakBefore ? '\n' : separator(before, item) };
      ranges.set(node, run); runs.push(run);
      before = item; breakBefore = false;
    }
  }
  // DOM selection strings insert spurious newlines at positioned spans in
  // some PDF viewers. Rebuild *only* the bounded selection, preserving real
  // word gaps while joining style changes inside a single word.
  function selectionText(selection) {
    if (!selection.rangeCount) return '';
    const range = selection.getRangeAt(0);
    const first = ranges.get(range.startContainer), last = ranges.get(range.endContainer);
    if (!first || !last || first.runs !== last.runs || first.index > last.index) return selection.toString();
    let result = '';
    for (let i = first.index; i <= last.index; i++) {
      const current = first.runs[i];
      const piece = current.node.data.slice(i === first.index ? range.startOffset : 0, i === last.index ? range.endOffset : undefined);
      if (piece) result += (i === first.index ? '' : current.prefix) + piece;
      if (result.length > 10000) return '';
    }
    return result;
  }
  function selectPdfWord(event) {
    const layer = event.target?.closest?.('.textLayer');
    if (!layer || event.button !== 0) return;
    const range = document.caretRangeFromPoint?.(event.clientX, event.clientY);
    const run = range && ranges.get(range.startContainer);
    if (!run || !layer.contains(run.node)) return;
    let first = run.index, last = run.index;
    const connected = i => !run.runs[i].prefix && /[A-Za-z'’‐‑-]$/.test(run.runs[i - 1].node.data) &&
      /^[A-Za-z'’‐‑-]/.test(run.runs[i].node.data);
    while (first && run.index - first < 64 && connected(first)) first--;
    while (last + 1 < run.runs.length && last - first < 64 && connected(last + 1)) last++;
    const group = run.runs.slice(first, last + 1);
    const offset = group.slice(0, run.index - first).reduce((sum, part) => sum + part.node.length, 0) + range.startOffset;
    const text = group.map(part => part.node.data).join('');
    const word = Array.from(text.matchAll(/[A-Za-z]+(?:['’‐‑-][A-Za-z]+)*/g))
      .find(match => match.index <= offset && match.index + match[0].length >= offset);
    if (!word || word[0].length > 64) return;
    let start = word.index, end = start + word[0].length, a = 0, b = 0;
    while (start >= group[a].node.length) start -= group[a++].node.length;
    while (end > group[b].node.length) end -= group[b++].node.length;
    const precise = document.createRange();
    precise.setStart(group[a].node, start); precise.setEnd(group[b].node, end);
    if (!Array.from(precise.getClientRects()).some(r => event.clientX >= r.left - 1 && event.clientX <= r.right + 1 &&
        event.clientY >= r.top - 2 && event.clientY <= r.bottom + 2)) return;
    const selection = window.getSelection();
    selection.removeAllRanges(); selection.addRange(precise);
  }
  const api = { isTex, repairsForPage, normalizeItems, pageText, registerLayer, selectionText, selectPdfWord, separator };
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.WordLensPdfText = api;
})(globalThis);
