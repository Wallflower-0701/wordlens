(function (root) {
  'use strict';
  const HOST = 'com.wordlens.selection.v2';
  const VERSION = '1.4.0';
  // v1.3.12 already has the selection ownership and gesture fixes. A newer
  // extension can keep it working while the optional OCR helper is upgraded.
  function compatible(value) {
    return [VERSION, '1.3.12'].includes(value.version) && (!value.host || value.host === HOST);
  }
  function recognize(api, raster, timeout = 24000) {
    const { width, height, pixels } = raster;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
        width > 4096 || height > 4096 || width * height > 4194304 || typeof pixels !== 'string' ||
        pixels.length !== Math.ceil(width * height / 3) * 4) return Promise.resolve({ status: 'error', message: '页面尺寸无效，请重新打开。' });
    return new Promise(resolve => {
      let channel, sent = false, done = false;
      function finish(result) {
        if (done) return;
        done = true; clearTimeout(timer);
        try { channel?.disconnect(); } catch {}
        resolve(result);
      }
      const error = message => finish({ status: 'error', message });
      const timer = setTimeout(() => error('识别用时过长，请缩小图片后重试。'), timeout);
      const install = '识别本页需要 Windows 辅助组件 1.4.0。请在“安装与帮助”中更新。';
      try {
        channel = api.runtime.connectNative(HOST);
        channel.onDisconnect.addListener(() => { void api.runtime.lastError; error(install); });
        channel.onMessage.addListener(value => {
          if (!value || done) return;
          if (value.type === 'ready' && !sent) {
            if (!compatible(value) || value.readerOcr !== true) return error(install);
            sent = true;
            try { channel.postMessage({ type: 'ocr', width, height, pixels }); }
            catch { error('图片传递失败，请重新打开文档。'); }
          } else if (sent && value.type === 'ocr-result' && Array.isArray(value.lines) &&
            value.lines.every(line => typeof line === 'string') && value.lines.join('\n').length <= 10000) {
            finish({ status: 'ok', lines: value.lines });
          } else if (sent && value.type === 'ocr-error') {
            const messages = {
              language: '系统缺少英语文字识别功能，请在 Windows 语言选项中添加英语的“光学字符识别”。',
              dense: '这一页文字过多，请裁剪图片后再识别。', size: '请缩小图片后重试。'
            };
            error(Object.hasOwn(messages, value.code) ? messages[value.code] : '本机识别失败，请换一张清晰的图片后重试。');
          }
        });
      } catch { error(install); }
    });
  }
  function connectionError(reason) {
    const detail = typeof reason === 'string' ? reason.replace(/[\u0000-\u001f]/g, ' ').slice(0, 300) : '';
    let explanation = '本地辅助组件连接失败';
    if (/host not found/i.test(detail)) explanation = '浏览器未找到本地辅助组件登记';
    else if (/forbidden|blocked|not allowed/i.test(detail)) explanation = '浏览器拒绝访问本地辅助组件';
    else if (/failed to start/i.test(detail)) explanation = '浏览器无法启动本地辅助组件';
    else if (/host has exited/i.test(detail)) explanation = '本地辅助组件启动后退出';
    else if (/communicating/i.test(detail)) explanation = '本地辅助组件通信格式异常';
    return detail ? `${explanation}。错误原文：${detail}` : '本地辅助组件已断开，请重新连接。';
  }
  function createBridge({ api, core, lookup, speak, recent = async () => false, timeout = 6000, retryDelay = 500 }) {
    let port = null, settings = core.sanitizeSettings(), state = 'disabled', message = '原页面增强已关闭。';
    let generation = 0, active = null, handshake, recovery, recoveries = 0, webOwned = false;
    let version = '', readerOcr = false;
    function configuration() { return { type: 'configure', mode: webOwned ? 'context' : settings.lookupMode, trigger: settings.trigger }; }
    function status() {
      if (state !== 'ready') return { status: state, message };
      return { status: state, version, readerOcr,
        message: webOwned ? '已连接 · 当前选区由网页浮窗处理' : message };
    }
    function post(value) {
      if (!port) return false;
      try { port.postMessage(value); return true; }
      catch { stop(); state = 'missing'; message = '本地辅助组件已断开，请重新连接。'; return false; }
    }
    async function pronounce(connected, ticket, id) {
      if (!active || active.id !== id || ticket !== generation || connected !== port) return;
      let audio;
      try { audio = await speak(active.text); } catch { audio = { status: 'error', message: '本地发音暂时不可用。' }; }
      if (ticket === generation && connected === port) post({ type: 'speech-status', requestId: id, message: audio.status === 'ok' ? '本地英语朗读 · 音标以词典为准' : audio.message });
    }
    function stop() {
      generation++; active = null; clearTimeout(handshake); clearTimeout(recovery);
      const previous = port; port = null; if (previous) { try { previous.disconnect(); } catch {} }
    }
    function recoverCapture() {
      stop();
      if (recoveries >= 2) { state = 'missing'; message = '文字层连续超时，请重新打开 PDF 后点击重新连接。'; return; }
      recoveries++; state = 'connecting'; message = '文字层响应超时，正在重启取词组件。连接后请重新选词。';
      recovery = setTimeout(() => configure(settings), retryDelay);
    }
    async function received(value, connected) {
      if (connected !== port || !value || typeof value !== 'object') return;
      if (value.type === 'ready') {
        if (!compatible(value)) {
          const actual = typeof value.version === 'string' && /^[a-zA-Z0-9. _-]{1,48}$/.test(value.version) ? value.version : '未知';
          stop(); state = 'missing'; message = `辅助版本不匹配（浏览器收到：${actual}；支持：1.3.12 或 ${VERSION}）。请更新组件后重新连接。`; return;
        }
        version = value.version; readerOcr = value.readerOcr === true;
        clearTimeout(handshake); state = 'ready'; message = settings.lookupMode === 'copy' ? '已连接 · 选中英文后按 Ctrl+C' : '已连接 · 只读取当前选区';
        if (value.automatic === false && settings.lookupMode === 'auto') message = '本地辅助已连接，但鼠标取词不可用；可切换快捷键模式。';
        post(configuration()); return;
      }
      if (state !== 'ready' || !settings.enabled || !settings.nativeEnabled || settings.lookupMode === 'context' || webOwned) return;
      if (value.type === 'configured' && value.mode === 'auto' && value.automatic === false) {
        message = '已连接，但鼠标取词不可用。请切换到快捷键或复制查词。'; return;
      }
      if (value.type === 'configured' && settings.lookupMode === 'copy' && value.copyAvailable === false) {
        stop(); state='missing'; message='复制取词监听未能启动，请点击重新连接。'; return;
      }
      if (value.type === 'capture-status') {
        if (value.reason === 'provider-timeout') { recoverCapture(); return; }
        const reasons = {
          'no-provider': '查看器尚未提供可读取的文字层',
          'no-selection': '未读到所选文字，请重新选择英文',
          'selection-mismatch': '文字层返回的选区与当前位置不符，请重新选择英文',
          'copy-required': '复制模式：选中英文后按 Ctrl+C 查词',
          'copy-empty': '本次复制没有提供纯文本，请重新选中英文后复制',
          'copy-busy': '剪贴板暂时被占用，请重新复制',
          'protected': '输入框或受保护文字不自动取词',
          'provider-error': '读取文字层失败，请重新选择',
          'search-limit': '文字层查找超时，请尝试复制查词或打开本地文档',
          'too-long': '选区超过 2000 字符，请缩短选区'
        };
        if (value.state === 'no-selection' && Object.hasOwn(reasons, value.reason)) message = `原页面增强已连接 · ${reasons[value.reason]}`;
        else if (value.state === 'selected') message = '原页面增强已连接 · 已读到选区，正在查询';
        else if (value.state === 'shown') { message = '原页面增强已连接 · 已显示原页面释义'; recoveries = 0; }
        return;
      }
      if (value.type === 'dismissed') { generation++; active = null; return; }
      if (value.type === 'selection') {
        const ticket = ++generation; active = null;
        const input = core.normalizeText(value.text);
        if (!input || !/^[a-f0-9]{32}$/.test(value.requestId || '')) { post({ type: 'dismiss' }); return; }
        const desktop = value.source === 'presentation';
        if (!desktop && await recent(input.text)) { if (ticket === generation) post({ type: 'dismiss' }); return; }
        if (ticket !== generation || connected !== port) return;
        active = { id: value.requestId, text: input.text };
        let result;
        try { result = await lookup(input.text); }
        catch { result = { status: 'error', message: '查询失败，请重试。' }; }
        if (ticket !== generation || connected !== port || !active) return;
        // A web lookup can finish while the native dictionary is still loading.
        // Check again before displaying a second card, then revalidate the task.
        const pageVisible = !desktop && await recent(input.text);
        if (ticket !== generation || connected !== port || !active) return;
        if (pageVisible) { active = null; post({ type: 'dismiss' }); return; }
        const queryKey = text => core.dictionaryKey(text) || core.normalizeText(text)?.text.toLowerCase();
        if (result.status === 'ok' && result.query && queryKey(result.query) !== queryKey(input.text))
          result = { status: 'error', message: '查询结果与当前选区不一致，请重新选词。' };
        if (result.status === 'ok' && result.joinedWord) active.text = result.joinedWord;
        result = { ...result, selected: input.text, displayPhonetic: result.phonetic ? core.displayPhonetic(result.phonetic) : (input.kind === 'word' ? '暂无音标' : '英文 → 中文') };
        if (post({ type: 'result', requestId: value.requestId, result }) && settings.autoSpeak && input.kind === 'word' && result.status === 'ok')
          await pronounce(connected, ticket, value.requestId);
      } else if (value.type === 'speak' && active?.id === value.requestId) {
        await pronounce(connected, generation, active.id);
      } else if (value.type === 'capture-empty') {
        const ticket = ++generation; active = null;
        const pageVisible = await recent('');
        if (ticket !== generation || connected !== port) return;
        if (pageVisible) { post({ type: 'dismiss' }); return; }
        if (/^[a-f0-9]{32}$/.test(value.requestId || '')) post({ type: 'result', requestId: value.requestId,
          result: { status: 'error', message: '没有读到所选文字。请先选中英文后重试。扫描件可在本地阅读器中使用“识别本页”。' } });
        else post({ type: 'dismiss' });
      }
    }
    function configure(value, force = false) {
      settings = core.sanitizeSettings(value); generation++; active = null;
      if (!settings.nativeEnabled || !settings.enabled || settings.lookupMode === 'context') {
        stop(); recoveries = 0; state = 'disabled'; message = settings.lookupMode === 'context' ? '右键模式：选择文字后右键查词。' : '原页面增强已关闭。'; return status();
      }
      if (force) { stop(); recoveries = 0; }
      if (port) {
        if (state === 'ready') message = settings.lookupMode === 'copy' ? '已连接 · 选中英文后按 Ctrl+C' : '已连接 · 只读取当前选区';
        post(configuration()); return status();
      }
      state = 'connecting'; message = '正在连接本地辅助组件…';
      try {
        const connected = api.runtime.connectNative(HOST); port = connected;
        connected.onMessage.addListener(value => { received(value, connected).catch(() => {}); });
        connected.onDisconnect.addListener(() => {
          const reason = api.runtime.lastError?.message;
          if (connected !== port) return;
          port = null; clearTimeout(handshake); generation++; active = null; state = 'missing';
          message = connectionError(reason);
        });
        handshake = setTimeout(() => { if (connected !== port || state === 'ready') return; stop(); state = 'missing'; message = '本地辅助组件连接超时，请重新安装 / 更新后重试。'; }, timeout);
      } catch (error) {
        port = null; state = typeof api.runtime.connectNative === 'function' ? 'missing' : 'unsupported';
        message = state === 'unsupported' ? '此浏览器不支持 Windows 原页面增强。' : connectionError(error?.message);
      }
      return status();
    }
    function capture() { return state === 'ready' && !webOwned && post({ type: 'capture' }); }
    function setWebOwned(value) {
      if (webOwned === value) return;
      webOwned = value; generation++; active = null;
      // Context mode clears pending native work and disables automatic mouse
      // and copy capture at the host, before it can create another card.
      if (state === 'ready') post(configuration());
    }
    function dismiss() { generation++; active = null; if (state === 'ready') post({ type: 'dismiss' }); }
    return { configure, status, capture, dismiss, stop, setWebOwned };
  }
  const api = { HOST, VERSION, createBridge, recognize };
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.WordLensNative = api;
})(globalThis);
