(() => {
  'use strict';
  if (globalThis.__wordLensActive) return;
  globalThis.__wordLensActive = true;
  const { normalizeText, sanitizeSettings, displayPhonetic } = WordLensCore;
  const pageUrl = location.href.split(/[?#]/)[0];
  const ownReader = pageUrl === chrome.runtime.getURL('reader.html');
  const internal = ownReader || pageUrl === chrome.runtime.getURL('guide.html');
  const readerBody = ownReader ? document.getElementById('page-content') : null;
  let settings = sanitizeSettings();
  let host, shadow, card, body, wordLabel, phoneticLabel, note, speaker;
  let sequence = 0;
  let anchor = null;
  let activeWord = '';
  let selectedQuery = '';
  let open = false;
  let timer;
  let pointerSelecting = false;
  let ready = false;
  let speechSequence = 0;
  let cardPort = null;
  let activePointer = null;
  let settingsChange = 0;
  let lastRange = null;

  function claimCard() {
    if (cardPort) return;
    try {
      const port = chrome.runtime.connect({ name: 'wordlens-page-card' });
      cardPort = port;
      port.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        if (cardPort === port) cardPort = null;
      });
    } catch { /* An extension reload requires refreshing the document. */ }
  }

  function releaseCard() {
    const port = cardPort;
    cardPort = null;
    if (port) { try { port.disconnect(); } catch {} }
  }

  const style = `
    :host {
      all: initial !important; position: fixed !important; inset: var(--wl-top, 0px) auto auto var(--wl-left, 0px) !important;
      margin: 0 !important; padding: 0 !important; border: 0 !important;
      background: transparent !important; z-index: 2147483647 !important; overflow: visible !important;
      width: var(--wl-width, min(368px, calc(100vw - 24px))) !important; height: auto !important;
      color-scheme: light !important; direction: ltr !important; }
    :host([hidden]) { display: none !important; }
    *, *::before, *::after { box-sizing: border-box; }
    .card { font: 15px/1.65 "Segoe UI", "Microsoft YaHei UI", sans-serif;
      color: #192f30; background: #fff; border: 1px solid #d5e4de; border-radius: 18px;
      box-shadow: 0 13px 42px #142f2b24, 0 3px 8px #142f2b09;
      max-height: min(var(--wl-height, calc(100vh - 24px)), 480px);
      text-align: left; overflow: auto; overscroll-behavior: contain; scrollbar-width: thin; }
    .top { display: flex; align-items: center; gap: 10px; padding: 12px 14px 0 19px; user-select: none; }
    .brand { display: inline-flex; align-items: center; gap: 6px; font-size: 14px; font-weight: 700; letter-spacing: -.3px; color: #186556; }
    .brand svg { width: 19px; height: 19px; }
    .offline { font-size: 11px; padding: 1px 7px; border-radius: 6px; background: #f0f5f3; color: #526963; }
    button { font: inherit; cursor: pointer; border: 0; background: transparent; color: inherit; padding: 0; display: inline-flex; align-items: center; justify-content: center; }
    button:focus-visible { outline: 2px solid #398973; outline-offset: 2px; }
    .close { margin-left: auto; height: 30px; width: 30px; border-radius: 9px; color: #607773; }
    .close:hover { background: #ecf3f0; color: #193e34; }
    .heading { padding: 4px 19px 14px; }
    .word { font: 500 32px/1.25 Georgia, "Times New Roman", serif; margin: 0 0 6px; overflow-wrap: anywhere; color: #172e2d; }
    .word.long { font: 500 17px/1.55 "Segoe UI", sans-serif; margin: 4px 0 10px; max-height: 128px; overflow: auto; scrollbar-width: thin; }
    .sound-row { display: flex; flex-wrap: wrap; align-items: center; gap: 7px 13px; }
    .phonetic { color: #52656c; font-size: 14px; font-family: "Segoe UI", "Arial Unicode MS", sans-serif; overflow-wrap: anywhere; }
    .speak { flex-shrink: 0; height: 30px; border-radius: 9px; gap: 5px; font-size: 12px; font-weight: 600; padding: 0 10px; background: #e6f4ed; color: #12604c; }
    .speak:hover { background: #d4ecdf; }
    .speak:disabled { opacity: .65; cursor: wait; }
    .body { margin: 0 19px; padding: 14px 0 16px; border-top: 1px solid #e6edea; }
    .definition { margin: 0 0 8px; overflow-wrap: anywhere; }
    .definition:last-child { margin-bottom: 0; }
    .pos { display: inline-block; font: italic 600 14px/1.55 Georgia, serif; color: #19604f; background: #ecf5f1; padding: 0 7px; border-radius: 6px; margin-right: 8px; }
    .muted { color: #627676; font-size: 13px; margin: 0 0 6px; }
    .note { padding: 9px 19px 10px; background: #f6f9f8; font-size: 12px; color: #5e7270; }
    .error { color: #9b4c21; }
    @media (max-width: 310px) { .offline { display: none; } .heading, .top { padding-inline: 12px; } .body { margin-inline: 12px; } .word { font-size: 24px; } }
    @media (prefers-reduced-motion: no-preference) { .card { animation: appear .1s ease-out; } @keyframes appear { from { opacity: 0; transform: translateY(3px); } } }
  `;

  function node(tag, className, attrs = {}) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
    return el;
  }
  function svg(tag, attrs) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
    return el;
  }
  function icon(size, d) {
    const el = svg('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
      'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' });
    el.append(svg('path', { d }));
    return el;
  }
  function logo() {
    const el = svg('svg', { width: 19, height: 19, viewBox: '0 0 48 48', 'aria-hidden': 'true' });
    el.append(svg('rect', { width: 48, height: 48, rx: 14, fill: '#186556' }),
      svg('path', { d: 'M8 12c6 0 10.2 1.1 14.4 4.3v21.2C18.3 34.3 14 33 8 33Z', fill: '#fffefa' }),
      svg('path', { d: 'M40 12c-6 0-10.2 1.1-14.4 4.3v21.2C29.7 34.3 34 33 40 33Z', fill: '#c1ecda' }),
      svg('path', { d: 'M32 8h5v16l-2.5-2-2.5 2Z', fill: '#ffca78' }));
    return el;
  }
  function build() {
    if (host?.isConnected) return;
    // Build the card with DOM methods even on pages enforcing Trusted Types.
    host = node('div', '', { popover: 'manual' });
    host.id = 'wordlens-card-host';
    host.hidden = true;
    shadow = host.attachShadow({ mode: 'open' });
    const sheet = node('style');
    sheet.textContent = style;
    card = node('section', 'card', { role: 'dialog', 'aria-label': 'WordLens 释义与翻译', 'aria-modal': 'false' });
    const top = node('div', 'top'), brand = node('span', 'brand');
    brand.append(logo(), 'WordLens');
    const close = node('button', 'close', { type: 'button', 'aria-label': '关闭释义', title: '关闭（Esc）' });
    close.append(icon(18, 'm6 6 12 12M18 6 6 18'));
    top.append(brand, node('span', 'offline'), close);
    const heading = node('div', 'heading'), sound = node('div', 'sound-row');
    wordLabel = node('h2', 'word');
    phoneticLabel = node('span', 'phonetic');
    speaker = node('button', 'speak', { type: 'button', 'aria-label': '朗读所选英文', title: '本地语音朗读英文' });
    speaker.append(icon(16, 'M3 9h4l5-4v14l-5-4H3zM16 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14'), '朗读');
    sound.append(phoneticLabel, speaker);
    heading.append(wordLabel, sound);
    body = node('div', 'body', { 'aria-live': 'polite' });
    note = node('div', 'note', { role: 'status' });
    card.append(top, heading, body, note);
    shadow.append(sheet, card);
    document.documentElement.append(host);
    close.addEventListener('click', () => hide(true));
    speaker.addEventListener('click', play);
    // Keep the source selection while using the card with a pointer.
    shadow.addEventListener('mousedown', event => { if (event.button === 0) event.preventDefault(); });
  }

  function inside(event) { return host && event.composedPath().includes(host); }
  function hide(keepSelectionOwner = false) {
    clearTimeout(timer);
    sequence++;
    speechSequence++;
    open = false;
    // The native mouse hook processes this same click after the DOM click.
    // Closing the card cancels this selection session, not its duplicate guard.
    // A fresh gesture outside the card, navigation or settings releases it.
    if (keepSelectionOwner !== true) releaseCard();
    activeWord = '';
    selectedQuery = '';
    lastRange = null;
    if (!host) return;
    if (typeof host.hidePopover === 'function' && host.matches(':popover-open')) host.hidePopover();
    host.hidden = true;
  }

  function position() {
    if (!open || !anchor || !host) return;
    const viewport = window.visualViewport;
    const leftEdge = viewport?.offsetLeft || 0;
    const topEdge = viewport?.offsetTop || 0;
    const width = viewport?.width || window.innerWidth;
    const height = viewport?.height || window.innerHeight;
    host.style.setProperty('--wl-width', `${Math.min(366, Math.max(100, width - 24))}px`);
    const above = anchor.top - topEdge - 22;
    const below = topEdge + height - anchor.bottom - 22;
    // On a split screen, let a long definition scroll above or below the word.
    const space = Math.max(above, below);
    const limit = space >= 174 ? space : height - 24;
    host.style.setProperty('--wl-height', Math.max(70, limit) + 'px');
    const rect = card.getBoundingClientRect();
    const left = Math.min(Math.max(leftEdge + 12, anchor.left), leftEdge + width - rect.width - 12);
    let top = anchor.bottom + 10;
    if (top + rect.height > topEdge + height - 12) top = anchor.top - rect.height - 10;
    top = Math.max(topEdge + 12, Math.min(top, topEdge + height - rect.height - 12));
    host.style.setProperty('--wl-left', `${left}px`);
    host.style.setProperty('--wl-top', `${top}px`);
  }

  function paragraph(text, className = 'definition') {
    const element = document.createElement('p');
    element.className = className;
    element.textContent = text;
    body.append(element);
    return element;
  }

  function render(result, selected) {
    body.replaceChildren();
    // Local speech is useful even when the network is unavailable or a
    // specialist term is not in the dictionary.
    activeWord = selected;
    speaker.disabled = false;
    note.classList.remove('error');
    if (result.status === 'ok') {
      wordLabel.textContent = selected;
      wordLabel.classList.toggle('long', result.kind !== 'word' || selected.length > 22);
      shadow.querySelector('.offline').textContent = result.translation ? '联网翻译' : '离线';
      phoneticLabel.textContent = result.phonetic ? displayPhonetic(result.phonetic) : (result.kind === 'word' ? '暂无音标' : (result.translation ? '英文 → 简体中文' : '短语释义'));
      activeWord = result.joinedWord || selected;
      if (result.joinedWord) paragraph('合并断行后查找 ' + result.joinedWord, 'muted');
      if (result.isBaseForm) paragraph('原形 ' + result.word, 'muted');
      for (const line of result.definitions) {
        const match = line.match(/^([a-z]{1,6}\.(?:\/[a-z]{1,6}\.)?)\s+(.+)$/);
        const element = paragraph('');
        if (match) {
          const badge = document.createElement('span');
          badge.className = 'pos'; badge.textContent = match[1];
          element.append(badge, document.createTextNode(match[2]));
        } else element.textContent = line;
      }
      note.textContent = result.translation ? 'MyMemory 机器翻译' : 'ECDICT 离线词典';
    } else {
      phoneticLabel.textContent = result.status === 'not-found' ? '暂无音标' : '英文原文';
      shadow.querySelector('.offline').textContent = result.status === 'offline-only' ? '离线' : '提示';
      paragraph(result.status === 'not-found' ? '词典暂未收录这个单词' : (result.message || '查询暂时不可用'));
      if (result.status === 'not-found') paragraph('可以试试单词原形，或检查拼写。', 'muted');
      note.textContent = '仍可朗读所选英文';
    }
    position();
  }

  async function play() {
    if (!activeWord) return;
    claimCard();
    const ticket = ++speechSequence;
    speaker.disabled = true;
    note.classList.remove('error');
    note.textContent = '正在调用本地英语语音…';
    try {
      const result = await chrome.runtime.sendMessage({ type: 'speak', word: activeWord });
      if (ticket !== speechSequence) return;
      note.textContent = result.status === 'ok' ? '正在使用本地英语语音' : result.message;
      note.classList.toggle('error', result.status !== 'ok');
    } catch {
      if (ticket === speechSequence) { note.textContent = '插件已更新，请刷新网页后重试。'; note.classList.add('error'); }
    } finally { if (ticket === speechSequence) { speaker.disabled = false; position(); } }
  }

  function editable(selection, event) {
    const nodes = [selection.anchorNode, selection.focusNode, event.target, document.activeElement];
    return nodes.some(node => {
      const element = node?.nodeType === 1 ? node : node?.parentElement;
      return element && (element.isContentEditable || element.closest('input,textarea,select,[role="textbox"]'));
    });
  }

  function readSelection(event) {
    if (!ready || !settings.enabled || inside(event) || document.hidden || !document.hasFocus()) return null;
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount || editable(selection, event)) return null;
    if (readerBody && (!readerBody.contains(selection.anchorNode) || !readerBody.contains(selection.focusNode))) return null;
    const input = normalizeText(selectionText(selection));
    if (!input) return null;
    const range = selection.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0 || rect.bottom < 0 || rect.top > window.innerHeight ||
        rect.right < 0 || rect.left > window.innerWidth) return null;
    return { input, rect, range, selection };
  }

  async function inspect(event, manual = false) {
    clearTimeout(timer);
    if (!manual && (settings.lookupMode !== 'auto' || (settings.trigger === 'alt' && !event.altKey))) { hide(); return; }
    const reading = readSelection(event);
    if (!reading) { hide(); return; }
    const { input, rect, range } = reading;
    const word = input.text;
    if (open && word === selectedQuery && lastRange === range) return;
    lastRange = range;
    build();
    const ticket = ++sequence;
    const originalSpeech = ++speechSequence;
    selectedQuery = word;
    const fragments = Array.from(range.getClientRects?.() || []).filter(r => r.width && r.height &&
      r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth);
    const target = fragments.length ? fragments.reduce((a, b) => Math.abs(b.top - event.clientY) < Math.abs(a.top - event.clientY) ? b : a) : rect;
    anchor = { left: target.left, top: target.top, bottom: target.bottom };
    open = true;
    card.scrollTop = 0; wordLabel.scrollTop = 0;
    wordLabel.textContent = word;
    wordLabel.classList.toggle('long', input.kind !== 'word' || word.length > 22);
    shadow.querySelector('.offline').textContent = input.kind === 'word' ? '离线' : '释义 / 翻译';
    phoneticLabel.textContent = '正在查询…';
    body.replaceChildren();
    paragraph(input.kind === 'word' ? '正在读取本地词典…' : '正在查询短语或翻译句子…', 'muted');
    note.textContent = input.kind === 'word' ? '离线查询' : (settings.onlineTranslation ? '优先查本地词典' : '联网翻译已关闭');
    note.classList.remove('error');
    activeWord = word;
    speaker.disabled = false;
    host.hidden = false;
    claimCard();
    if (typeof host.showPopover === 'function' && !host.matches(':popover-open')) {
      try { host.showPopover(); }
      catch { host.removeAttribute('popover'); }
    }
    position();
    try {
      const result = await chrome.runtime.sendMessage({ type: 'lookup', word });
      if (ticket === sequence && open) {
        render(result, word);
        if (originalSpeech === speechSequence && settings.autoSpeak && input.kind === 'word' && result.status === 'ok') void play();
      }
    } catch {
      if (ticket === sequence && open) render({ status: 'error', message: '插件已更新或连接中断，请刷新网页后重试。' }, word);
    }
  }

  function selectionText(selection) {
    if (ownReader && globalThis.WordLensPdfText?.selectionText) return WordLensPdfText.selectionText(selection);
    return selection.toString();
  }

  function scheduleInspect(event, delay, manual = false) {
    if (!manual && settings.lookupMode !== 'auto') return;
    const selection = window.getSelection();
    const expected = !selection || selection.isCollapsed ? null : normalizeText(selectionText(selection))?.text;
    clearTimeout(timer);
    if (!expected) { hide(); return; }
    timer = setTimeout(() => {
      const current = window.getSelection();
      if (!current || current.isCollapsed || normalizeText(selectionText(current))?.text !== expected) { hide(); return; }
      void inspect(event, manual);
    }, delay);
  }

  document.addEventListener('pointerdown', event => {
    if (!event.isTrusted) return;
    if (inside(event)) { clearTimeout(timer); return; }
    activePointer = { id: event.pointerId, altKey: event.altKey };
    pointerSelecting = true;
    clearTimeout(timer);
    hide();
  }, true);
  document.addEventListener('pointerup', event => {
    if (!event.isTrusted) return;
    const down = activePointer;
    activePointer = null;
    pointerSelecting = false;
    if (inside(event) || event.button !== 0 || event.target?.closest?.('button,[role="button"]') ||
        (readerBody && !readerBody.contains(event.target))) return;
    // Event.composedPath() is empty after dispatch. Record the target and
    // modifier while the event is live, including Alt released mid-drag.
    scheduleInspect({ target: event.target, clientY: event.clientY, composedPath: () => [],
      altKey: event.altKey || (down && down.id === event.pointerId && down.altKey) }, 35);
  }, true);
  if (ownReader) document.addEventListener('dblclick', event => {
    if (!event.isTrusted || inside(event) || !event.target.closest?.('.textLayer')) return;
    WordLensPdfText.selectPdfWord(event);
    scheduleInspect({ target: event.target, clientY: event.clientY, composedPath: () => [], altKey: event.altKey }, 20);
  }, true);
  document.addEventListener('pointercancel', () => { activePointer = null; pointerSelecting = false; hide(); }, true);
  document.addEventListener('copy', event => {
    if (!event.isTrusted || settings.lookupMode !== 'copy' || inside(event)) return;
    // Use only the page's selected range. Leave the original copy untouched.
    if (readSelection(event)) { claimCard(); void inspect(event, true); }
  }, true);
  document.addEventListener('contextmenu', event => {
    if (!event.isTrusted || settings.lookupMode !== 'context' || !internal || !readSelection(event)) return;
    event.preventDefault();
    void inspect(event, true);
  }, true);
  if (internal) {
    document.addEventListener('keydown', event => {
      if (!event.isTrusted || event.repeat || !event.altKey || event.ctrlKey || event.metaKey || event.code !== 'KeyW' || !readSelection(event)) return;
      event.preventDefault(); void inspect(event, true);
    }, true);
    document.addEventListener('wordlens-document-reset', () => { activePointer = null; pointerSelecting = false; hide(); });
    document.addEventListener('wordlens-lookup-current', () => {
      void inspect({ target: document.activeElement, composedPath: () => [] }, true);
    });
  }
  document.addEventListener('keyup', event => {
    if (!event.isTrusted) return;
    if (event.key === 'Escape') { hide(true); return; }
    if (inside(event)) return;
    if (event.shiftKey && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
      scheduleInspect(event, 50);
    }
  }, true);
  document.addEventListener('selectionchange', () => {
    if (pointerSelecting || !open) return;
    const selection = window.getSelection();
    if (selection?.anchorNode && shadow?.contains(selection.anchorNode)) return;
    // Invalidate in-flight lookups as soon as the underlying selection changes.
    const word = !selection || selection.isCollapsed ? null : normalizeText(selectionText(selection))?.text;
    if (!word || word !== selectedQuery) hide();
  });
  window.addEventListener('scroll', event => {
    if (!open || inside(event)) return;
    if (event.target === document || event.target === window || event.target?.contains?.(window.getSelection()?.anchorNode)) hide();
  }, true);
  // Browser side panels and zoom controls can emit a resize without
  // invalidating a selection. Reposition a live card instead of losing it.
  function adaptViewport() {
    if (!open) return;
    const range = window.getSelection();
    if (!range?.rangeCount || range.isCollapsed || normalizeText(selectionText(range))?.text !== selectedQuery) { hide(); return; }
    const rect = range.getRangeAt(0).getBoundingClientRect();
    if (rect.bottom < 0 || rect.top >= window.innerHeight || rect.right < 0 || rect.left >= window.innerWidth) { hide(); return; }
    anchor = { left: rect.left, top: rect.top, bottom: rect.bottom };
    position();
  }
  window.addEventListener('resize', adaptViewport);
  window.addEventListener('pagehide', hide);
  window.addEventListener('blur', () => { activePointer = null; pointerSelecting = false; hide(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) hide(); });
  window.visualViewport?.addEventListener('resize', adaptViewport);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.settings) { settingsChange++; settings = sanitizeSettings(changes.settings.newValue); ready = true; hide(); }
  });
  chrome.storage.local.get('settings').then(result => { if (!settingsChange) settings = sanitizeSettings(result.settings); ready = true; }).catch(() => { ready = true; });
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id) return false;
    if (message?.type === 'page-card-state') {
      // Reply only from the focused document with a live card. Inactive frames
      // must not race this response or suppress selection in another app.
      if (document.hidden || !document.hasFocus()) return false;
      if (open && host?.isConnected && !host.hidden) respond({ visible: true });
      else {
        const selection = window.getSelection();
        // An actual web range belongs to the content script even during the
        // short delay before a card opens or if the selection is not English.
        // A protected PDF viewer may have no DOM range at all.
        if (internal || editable(selection || {}, { target: document.activeElement }) ||
            (selection?.rangeCount && !selection.isCollapsed)) respond({ handled: true });
      }
      return false;
    }
    if (message?.type !== (internal ? 'lookup-in-reader' : 'lookup-selection') || document.hidden || !document.hasFocus()) return false;
    const event = { target: document.activeElement, altKey: false, composedPath: () => [] };
    if (!readSelection(event)) {
      if (internal || editable(window.getSelection() || {}, event)) respond({ status: 'ignored' });
      return false;
    }
    // Acknowledge ownership before awaiting the dictionary or translator.
    void inspect(event, true);
    respond({ status: 'handled' });
    return false;
  });
})();
