document.getElementById('extension-id').textContent = chrome.runtime.id;
document.getElementById('copy-id').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(chrome.runtime.id); document.getElementById('notice').textContent = '已复制扩展 ID，请粘贴到辅助程序安装窗口。'; }
  catch { document.getElementById('notice').textContent = '复制失败，请手动选中上方 ID 复制。'; }
});
let request = 0;
async function check(reconnect = false) {
  const label = document.getElementById('connection');
  const ticket = ++request;
  for (let attempt = 0; attempt < 12; attempt++) {
    try {
      const result = await chrome.runtime.sendMessage({ type: reconnect && !attempt ? 'native-reconnect' : 'native-status' });
      if (ticket !== request) return;
      label.textContent = result.message;
      if (result.version) label.textContent += '。组件版本 ' + result.version +
        (result.readerOcr ? '，支持图片识别。' : '，图片识别需更新组件。');
      label.dataset.state = result.status;
      if (result.status !== 'connecting') return;
      await new Promise(resolve => setTimeout(resolve, 650));
    } catch {
      if (ticket === request) { label.textContent = '无法连接插件，请重新加载 WordLens 后再试。'; label.dataset.state = 'error'; }
      return;
    }
  }
}
document.getElementById('reconnect').addEventListener('click', () => check(true));
chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && changes.settings) check(); });
check();
