'use strict';
importScripts('core.js', 'translation.js', 'speech.js', 'selection-menu.js', 'native-bridge.js');

const selectionMenu = WordLensSelectionMenu.createSelectionMenu(chrome, WordLensCore);
chrome.contextMenus.onClicked.addListener(info => { selectionMenu.open(info).catch(() => {}); });
chrome.runtime.onStartup.addListener(() => { selectionMenu.register().catch(() => {}); });

const dictionary = WordLensCore.createDictionary(async key => {
  const response = await fetch(chrome.runtime.getURL(`data/${key}.json.gz`));
  if (response.status === 404) return {};
  if (!response.ok) throw new Error('词典文件读取失败');
  const stream = response.body.pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).json();
});

const translator = WordLensTranslation.createTranslator();
const speech = WordLensSpeech.createSpeech(chrome.tts, chrome.runtime);
let recentPageLookup = null;
// A port belongs to one live document, including subframes, and is released on
// a fresh selection gesture or navigation. A close click still belongs to
// the current session and must not re-trigger a native card.
const pageCards = new Set();
let activeTab = null, navigation = 0;
let webOwnerTab = null;
const nativeBridge = WordLensNative.createBridge({ api: chrome, core: WordLensCore, lookup: lookupText, speak,
  recent: async text => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if ([...pageCards].some(port => port.sender.tab.id === tab?.id)) return true;
    if (isReadingPage(tab?.url)) return true;
    if (tab?.id !== undefined) {
      try {
        // The card may have been open for minutes before its speaker is used.
        // Ask the live page rather than extending a query-time grace period.
        const card = await chrome.tabs.sendMessage(tab.id, { type: 'page-card-state' });
        if (card?.visible === true || card?.handled === true) return true;
      } catch { /* Protected viewers have no content script; use native lookup. */ }
    }
    if (!recentPageLookup || !text || Date.now() - recentPageLookup.time > 900 || recentPageLookup.text.toLowerCase() !== text.toLowerCase()) return false;
    return tab?.id === recentPageLookup.tab;
  }
});
function isReadingPage(url) {
  const page = url?.split(/[?#]/)[0];
  return page === chrome.runtime.getURL('reader.html') || page === chrome.runtime.getURL('guide.html');
}
function claimWebTab(tabId) {
  activeTab = webOwnerTab = tabId;
  nativeBridge.setWebOwned(true);
}
function releaseWebTab() {
  webOwnerTab = null;
  nativeBridge.setWebOwned(false);
}
function invalidateNative() {
  navigation++;
  recentPageLookup = null;
  if (webOwnerTab === null) nativeBridge.dismiss();
  else releaseWebTab();
}
chrome.tabs.onActivated.addListener(({tabId}) => {
  activeTab = tabId;
  if (webOwnerTab !== tabId) invalidateNative();
});
chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (change.status !== 'loading') return;
  if (tabId === webOwnerTab || tab?.active || tabId === activeTab) invalidateNative();
});
chrome.tabs.onRemoved.addListener(tabId => {
  if (tabId === webOwnerTab || tabId === activeTab) { activeTab = null; invalidateNative(); }
});
chrome.windows.onFocusChanged.addListener(() => { activeTab = null; invalidateNative(); });
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'wordlens-page-card' || port.sender?.id !== chrome.runtime.id || !Number.isInteger(port.sender?.tab?.id)) return;
  pageCards.add(port);
  port.onDisconnect.addListener(() => {
    pageCards.delete(port);
    if (webOwnerTab === port.sender.tab.id && ![...pageCards].some(p => p.sender.tab.id === webOwnerTab)) releaseWebTab();
  });
  // Also cancel a native lookup that started before the web card opened, or
  // dismiss a native card that already won the first-selection race.
  chrome.tabs.query({ active: true, lastFocusedWindow: true }).then(([tab]) => {
    if (pageCards.has(port) && tab?.id === port.sender.tab.id) {
      claimWebTab(port.sender.tab.id);
      nativeBridge.dismiss();
    }
  }).catch(() => {});
});
let settingsChanged = false;
const settingsReady = chrome.storage.local.get('settings').then(({ settings }) => {
  if (!settingsChanged) nativeBridge.configure(settings);
}).catch(() => {});
async function lookupText(value) {
  const input = WordLensCore.normalizeText(value);
  if (!input) return { status: 'invalid', message: '请选择英文单词、短语或句子（最多 2000 个字符）。' };
  const local = await dictionary.lookup(input.text);
  if (local.status === 'ok' || input.kind === 'word') return local;
  const settings = WordLensCore.sanitizeSettings((await chrome.storage.local.get('settings')).settings);
  if (!settings.onlineTranslation) return { status: 'offline-only', message: '本地词典未收录这段文字。请在插件面板开启“联网翻译”以翻译短语和句子。' };
  try {
    const translated = await translator.translate(input.text);
    return { status: 'ok', word: input.text, query: input.text, kind: input.kind, phonetic: '', definitions: translated.split('\n'), source: 'MyMemory', translation: true };
  } catch (error) { return { status: 'error', message: error.message }; }
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings?.newValue?.onlineTranslation === false) translator.clear();
  if (area === 'local' && changes.settings) { settingsChanged = true; nativeBridge.configure(changes.settings.newValue); }
});

async function speak(word) {
  const settings = WordLensCore.sanitizeSettings((await chrome.storage.local.get('settings')).settings);
  return speech.speak(word, settings.accent);
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !message || typeof message !== 'object') return false;
  if (message.type === 'reader-ocr') {
    if (sender.url?.split(/[?#]/)[0] !== chrome.runtime.getURL('reader.html') || sender.frameId > 0) return false;
    WordLensNative.recognize(chrome, message).then(sendResponse).catch(() => sendResponse({ status: 'error', message: '本机文字识别不可用。' }));
    return true;
  }
  if (['native-status', 'native-reconnect'].includes(message.type)) {
    if (!sender.url?.startsWith(chrome.runtime.getURL(''))) return false;
    settingsReady.then(async () => {
      if (message.type === 'native-reconnect') nativeBridge.configure((await chrome.storage.local.get('settings')).settings, true);
      sendResponse(nativeBridge.status());
    }).catch(() => sendResponse({ status: 'error', message: '本地辅助状态读取失败。' })); return true;
  }
  if (message.type === 'voice-status') {
    chrome.storage.local.get('settings').then(({ settings }) => speech.status(WordLensCore.sanitizeSettings(settings).accent))
      .then(sendResponse).catch(() => sendResponse({ status: 'error', message: '语音检查失败，请重新加载插件。' }));
    return true;
  }
  if (!['lookup', 'speak'].includes(message.type)) return false;
  const input = WordLensCore.normalizeText(message.word);
  if (!input) { sendResponse({ status: 'invalid', message: '请选择英文单词、短语或句子（最多 2000 个字符）。' }); return false; }
  // Use the same established message path as lookup/speech, even if a card's
  // long-lived connection was interrupted. No active-tab broadcast is needed.
  if (Number.isInteger(sender.tab?.id) && sender.url?.split(/[?#]/)[0] !== chrome.runtime.getURL('popup.html')) {
    claimWebTab(sender.tab.id);
    if (message.type === 'lookup') recentPageLookup = { text: input.text, tab: sender.tab.id, time: Date.now() };
  }
  const operation = message.type === 'lookup' ? lookupText(input.text) : speak(input.text);
  operation.then(sendResponse).catch(() => sendResponse({ status: 'error', message: '读取失败，请在扩展管理页面重新加载插件，并刷新网页。' }));
  return true;
});

chrome.commands.onCommand.addListener(async command => {
  if (command !== 'lookup-selection') return;
  const settings = WordLensCore.sanitizeSettings((await chrome.storage.local.get('settings')).settings);
  if (!settings.enabled) return;
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!Number.isInteger(tab?.id)) return;
  activeTab = tab.id;
  const started = Date.now(), revision = navigation;
  // Extension documents are not content scripts. Use runtime messaging for
  // the focused reader/guide, never another tab's stale selection.
  try {
    const reply = isReadingPage(tab.url)
      ? await chrome.runtime.sendMessage({ type: 'lookup-in-reader', tabId: tab.id })
      : await chrome.tabs.sendMessage(tab.id, { type: 'lookup-selection' });
    if (reply?.status === 'handled' || reply?.status === 'ignored') return;
  } catch {}
  if (isReadingPage(tab.url) || navigation !== revision) return;
  if (!tab.url && typeof chrome.runtime.sendMessage === 'function') {
    // Without the tabs permission the URL can be absent. Only an extension
    // document with focus and a live selection may answer this request.
    try {
      const reply = await chrome.runtime.sendMessage({ type: 'lookup-in-reader', tabId: tab.id });
      if (reply?.status === 'handled' || reply?.status === 'ignored') return;
    } catch {}
  }
  if (recentPageLookup?.tab === tab?.id && recentPageLookup.time >= started) return;
  await settingsReady;
  if (navigation !== revision) return;
  if (!nativeBridge.capture()) {
    await chrome.windows.create({ url: chrome.runtime.getURL('native-help.html'), type: 'popup', width: 580, height: 740 });
  }
});

chrome.runtime.onInstalled.addListener(async details => {
  await selectionMenu.register();
  if (details.reason !== 'install') return;
  const current = await chrome.storage.local.get('settings');
  if (!current.settings) await chrome.storage.local.set({ settings: WordLensCore.DEFAULTS });
  await chrome.tabs.create({ url: chrome.runtime.getURL('guide.html') });
});
