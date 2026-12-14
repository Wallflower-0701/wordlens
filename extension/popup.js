'use strict';
const byId = id => document.getElementById(id);
const fields = ['enabled', 'trigger', 'accent', 'onlineTranslation', 'lookupMode', 'nativeEnabled', 'autoSpeak'];
const controls = fields.map(byId);
const status = byId('status'), resultBox = byId('search-result'), query = byId('query');
let searchSequence = 0, nativeCheckTicket = 0, saveRevision = 0;
let saveQueue = Promise.resolve();
function modeHelp() {
  const mode = byId('lookupMode').value;
  byId('trigger-row').hidden = mode !== 'auto';
  const helper = byId('nativeEnabled').checked && byId('enabled').checked && mode !== 'context';
  const help = byId('mode-help');
  help.hidden = mode === 'auto';
  help.textContent = ({
    copy: '选中英文后按 Ctrl + C。网页和阅读器直接读取选区。' + (helper ?
      '原页面增强仅在支持的应用中读取这次复制的文字，不改写剪贴板。' : '内置 PDF 或桌面课件还需开启原页面划词。'),
    context: '选中后右键选择“用 WordLens 查词”。阅读器内右键直接查询。此模式暂停 Windows 原页面增强。',
    shortcut: '选中英文后按 Alt + W。原页面没有响应时，可在阅读器中打开文件。'
  })[mode] || '';
  byId('native-reconnect').disabled = !helper;
  byId('master-label').textContent = byId('enabled').checked ? '划词已开' : '划词已停';
}
function setStatus(text, isError = false) {
  status.hidden = !text; status.textContent = text; status.classList.toggle('error', isError);
}
function showSettings(value) {
  const settings = WordLensCore.sanitizeSettings(value);
  for (const el of controls) {
    if (el.type === 'checkbox') el.checked = settings[el.id];
    else el.value = settings[el.id];
    el.disabled = false;
  }
  modeHelp();
}
for (const control of controls) {
  control.disabled = true;
  control.addEventListener('change', () => {
    modeHelp();
    const revision = ++saveRevision;
    const key = control.id, value = control.type === 'checkbox' ? control.checked : control.value;
    // Update only the field that changed, also when the full-page settings
    // and the toolbar panel are open at the same time.
    saveQueue = saveQueue.catch(() => {}).then(async () => {
      const current = await chrome.storage.local.get('settings');
      const settings = WordLensCore.sanitizeSettings({ ...current.settings, [key]: value });
      await chrome.storage.local.set({ settings });
      if (revision !== saveRevision) return;
      setStatus(''); showSettings(settings); checkNative();
      if (key === 'accent') checkVoice();
    }).catch(() => setStatus('保存失败，请重新打开面板后再试。', true));
  });
}
let initial = true;
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.settings) return;
  initial = false;
  const version = saveRevision;
  saveQueue.then(async () => {
    const value = (await chrome.storage.local.get('settings')).settings;
    if (version !== saveRevision) return;
    showSettings(value); checkNative();
  }).catch(() => setStatus('设置同步失败，请重新打开面板。', true));
});
chrome.storage.local.get('settings').then(({settings}) => {
  if (!initial) return;
  showSettings(settings); checkNative();
}).catch(() => setStatus('设置读取失败，请重新打开面板。', true));

chrome.extension.isAllowedFileSchemeAccess().then(allowed => {
  byId('file-access-status').textContent = allowed ? '本地 HTML · 文件访问已开启' : '本地 HTML · 需要开启文件访问';
  byId('file-access-hint').hidden = allowed;
}).catch(() => { byId('file-access-status').textContent = '本地 HTML · 请检查文件访问权限'; });
byId('file-access-settings').addEventListener('click', () => {
  const scheme = /Edg\//.test(navigator.userAgent) ? 'edge' : 'chrome';
  chrome.tabs.create({ url: `${scheme}://extensions/?id=${chrome.runtime.id}` });
});

const voiceStatus = byId('voice-status');
const voiceHint = byId('voice-hint');
const voiceCheck = byId('voice-check');
const voiceTest = byId('voice-test');
async function checkVoice() {
  voiceCheck.disabled = true;
  voiceStatus.textContent = '正在检查本地英语语音…';
  try {
    const result = await chrome.runtime.sendMessage({ type: 'voice-status' });
    voiceStatus.textContent = result.status === 'ok' ? `本地英语语音 · ${result.voiceName}` : (result.status === 'unavailable' ? '本地英语语音 · 浏览器未识别到' : '本地英语语音 · 检查失败');
    voiceHint.hidden = result.status === 'ok';
    voiceHint.textContent = result.message || '';
  } catch {
    voiceStatus.textContent = '语音检查失败，请重新加载插件。';
  } finally { voiceCheck.disabled = false; }
}
voiceCheck.addEventListener('click', checkVoice);
voiceTest.addEventListener('click', async () => {
  voiceTest.disabled = true;
  setStatus('正在测试本地英语语音…');
  try {
    const result = await chrome.runtime.sendMessage({ type: 'speak', word: 'Hello. Welcome to WordLens.' });
    setStatus(result.status === 'ok' ? `已调用 ${result.voiceName} 朗读测试句。` : result.message, result.status !== 'ok');
  } catch { setStatus('发音测试失败，请重新加载插件。', true); }
  finally { voiceTest.disabled = false; }
});
checkVoice();
async function checkNative(reconnect = false) {
  const ticket = ++nativeCheckTicket;
  const label = byId('native-status');
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      const result = await chrome.runtime.sendMessage({ type: reconnect && attempt === 0 ? 'native-reconnect' : 'native-status' });
      if (ticket !== nativeCheckTicket) return;
      label.textContent = result.status === 'disabled' ?
        (!byId('enabled').checked ? '请先开启顶部的划词浮窗。' : byId('lookupMode').value === 'context' ? '右键查词模式已暂停原页面增强。' :
          '适用于 Edge 内置 PDF 和桌面幻灯片。') : result.message;
      label.dataset.state = result.status;
      if (result.version) label.title = 'Windows 组件 ' + result.version;
      else label.removeAttribute('title');
      if (result.status === 'ready' && result.readerOcr === false) label.textContent += '。识别图片需更新组件。';
      if (result.status !== 'connecting') return;
      await new Promise(resolve => setTimeout(resolve, 650));
    } catch { if (ticket === nativeCheckTicket) { label.dataset.state = 'missing'; label.textContent = '连接检查失败，请重新加载扩展。'; } return; }
  }
}
byId('native-reconnect').addEventListener('click', () => checkNative(true));
byId('open-reader').addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('reader.html') });
});

function element(tag, className, text) {
  const node = document.createElement(tag); node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function fitQuery() {
  query.style.height = 'auto';
  query.style.height = Math.min(110, query.scrollHeight) + 'px';
}
function clearResults() {
  ++searchSequence;
  resultBox.hidden = true; resultBox.replaceChildren();
}
query.addEventListener('input', () => { fitQuery(); clearResults(); });
query.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault(); byId('search-form').requestSubmit();
  }
});
byId('search-form').addEventListener('submit', async event => {
  event.preventDefault();
  const ticket = ++searchSequence;
  const input = WordLensCore.normalizeText(query.value);
  resultBox.hidden = false; resultBox.replaceChildren();
  if (!input) { resultBox.textContent = '请输入英文单词、短语或句子，最多 2000 个字符。'; return; }
  const word = input.text;
  let spoken = false, pronunciation = word;
  const heading = element('div', 'result-heading');
  const button = element('button', 'pronounce', '朗读');
  button.type = 'button';
  const close = element('button', 'icon', '×');
  close.type = 'button'; close.setAttribute('aria-label', '关闭查询结果');
  close.addEventListener('click', () => { clearResults(); query.focus(); });
  const note = element('p', 'result-note', '正在查询…');
  const speechNote = element('p', 'result-note');
  speechNote.hidden = true;
  async function pronounce() {
    if (button.disabled || ticket !== searchSequence) return;
    spoken = true; button.disabled = true; speechNote.hidden = false;
    speechNote.classList.remove('error'); speechNote.textContent = '正在调用本地英语语音…';
    try {
      const audio = await chrome.runtime.sendMessage({ type: 'speak', word: pronunciation });
      speechNote.textContent = audio.status === 'ok' ? '正在使用本地英语语音' : audio.message;
      speechNote.classList.toggle('error', audio.status !== 'ok');
    } catch {
      speechNote.textContent = '朗读失败，请在下方检查英语语音。'; speechNote.classList.add('error');
    } finally { button.disabled = false; }
  }
  button.addEventListener('click', pronounce);
  heading.append(element('h2', input.kind === 'word' && word.length < 24 ? '' : 'long', word), button, close);
  const details = element('div', 'definitions');
  resultBox.append(heading, details, note, speechNote);
  try {
    const result = await chrome.runtime.sendMessage({ type: 'lookup', word });
    if (ticket !== searchSequence) return;
    if (result.status !== 'ok') {
      note.textContent = result.status === 'not-found' ? '词典暂未收录这个单词，可以试试原形。' : (result.message || '暂时无法查询，请重试。');
      return;
    }
    pronunciation = result.joinedWord || word;
    if (result.phonetic) details.append(element('p', 'phonetic', WordLensCore.displayPhonetic(result.phonetic)));
    if (result.joinedWord) details.append(element('p', 'result-note', '合并断行后查找 ' + result.joinedWord));
    if (result.isBaseForm) details.append(element('p', 'result-note', '原形 ' + result.word));
    for (const line of result.definitions) details.append(element('p', 'definition', line));
    note.textContent = result.translation ? 'MyMemory 机器翻译' : 'ECDICT 离线词典';
    const settings = WordLensCore.sanitizeSettings((await chrome.storage.local.get('settings').catch(() => ({}))).settings);
    if (ticket === searchSequence && !spoken && input.kind === 'word' && settings.autoSpeak) void pronounce();
  } catch { if (ticket === searchSequence) note.textContent = '查询失败，请重新打开插件。'; }
});

(async () => {
  const id = new URLSearchParams(location.hash.slice(1)).get('lookup');
  if (!id) return;
  history.replaceState(null, '', location.pathname);
  try {
    const pending = await WordLensSelectionMenu.createSelectionMenu(chrome, WordLensCore).consume(id);
    if (!pending) { setStatus('这次选区已过期，请重新选中文字后右键查词。', true); return; }
    query.value = pending.text; fitQuery();
    document.getElementById('search-form').requestSubmit();
  } catch { setStatus('选区读取失败，请将文字粘贴到上方查询。', true); }
})();
