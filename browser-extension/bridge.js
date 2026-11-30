'use strict';

(() => {
  if (location.pathname !== '/browser-capture') return;
  const button = document.getElementById('open-capture-popup');
  const hint = document.getElementById('launcher-hint');
  if (!button || !hint) return;
  const hasTarget = Boolean(new URLSearchParams(location.search).get('url'));
  document.getElementById('install-help').hidden = true;
  button.hidden = !hasTarget;
  button.disabled = false;
  hint.textContent = hasTarget ? '进入网页后也可以点击工具栏中的 Webpage to Figma 图标采集。' :
    '切换到要采集的网页，点击 Chrome 工具栏中的 Webpage to Figma 图标。图标收在拼图菜单里时，可先将它固定到工具栏。';
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const result = await chrome.runtime.sendMessage({type:'open-capture-popup'});
      if (!result?.opened) throw new Error(result?.error || '无法打开采集弹窗。');
      hint.textContent = result.manualPopup ? '请点击目标网页工具栏中的 Webpage to Figma 图标。' : '采集弹窗已打开。';
    } catch (error) {
      hint.textContent = (error.message || '无法打开采集弹窗。') + ' 可在目标网页点击扩展图标采集。';
    } finally {
      button.disabled = false;
    }
  });
  document.documentElement.dataset.webpageCaptureExtension = 'ready';
})();
