'use strict';
function showMode(value) {
  const settings = WordLensCore.sanitizeSettings(value);
  document.getElementById('demo-status').textContent = !settings.enabled ? '请先在面板开启划词' : ({
    auto: settings.trigger === 'alt' ? '按住 Alt 选中英文' : '双击或拖选示例里的英文',
    copy: '选中英文后按 Ctrl + C', shortcut: '选中英文后按 Alt + W', context: '选中英文后右键查词'
  })[settings.lookupMode];
}
let updated = false;
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings) { updated = true; showMode(changes.settings.newValue); }
});
chrome.storage.local.get('settings').then(({settings}) => { if (!updated) showMode(settings); }).catch(() => {});
