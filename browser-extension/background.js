'use strict';

const runtimeUrl = chrome.runtime.getURL('capture-runtime.html');
const popupUrl = chrome.runtime.getURL('panel.html');
let creatingRuntime;
let startingCapture = false;

function internalSender(sender, url) {
  return sender.id === chrome.runtime.id && sender.url === url;
}
function permittedUrl(value) {
  try { return ['http:', 'https:'].includes(new URL(value).protocol); }
  catch (_) { return false; }
}
async function execute(tabId, func, args = []) {
  const result = await chrome.scripting.executeScript({target:{tabId}, world:'ISOLATED', func, args});
  return result.find(item => item.frameId === 0)?.result;
}
function pageState() {
  return {url:location.href, title:document.title, viewport:{width:innerWidth,height:innerHeight},
    scroll:{x:scrollX,y:scrollY}, devicePixelRatio,
    document:{width:Math.max(document.documentElement.scrollWidth,innerWidth),
      height:Math.max(document.documentElement.scrollHeight,innerHeight)}};
}
function pausePageAnimations(id) {
  if (typeof document.getAnimations !== 'function') return 0;
  const snapshots = window.__WEB_TO_FIGMA_ANIMATION_SNAPSHOTS__ ||= new Map();
  const animations = [];
  let timer;
  function release() {
    clearTimeout(timer);
    window.removeEventListener('pagehide', release);
    snapshots.delete(id);
    for (const animation of animations) {
      try { if (animation.playState === 'paused') animation.play(); } catch (_) { }
    }
    if (!snapshots.size) delete window.__WEB_TO_FIGMA_ANIMATION_SNAPSHOTS__;
  }
  snapshots.set(id, {release,expiresAt:performance.now()+12000});
  timer = setTimeout(release, 12000);
  window.addEventListener('pagehide', release, {once:true});
  for (const animation of document.getAnimations()) {
    try {
      if (animation.playState !== 'running' || animation.currentTime === null) continue;
      const time = animation.currentTime;
      animations.push(animation);
      animation.pause();
      animation.currentTime = time;
    } catch (_) { }
  }
  return animations.length;
}
function pageAnimationsHeld(id) {
  const snapshot = window.__WEB_TO_FIGMA_ANIMATION_SNAPSHOTS__?.get(id);
  return Boolean(snapshot && performance.now() < snapshot.expiresAt);
}
function resumePageAnimations(id) {
  window.__WEB_TO_FIGMA_ANIMATION_SNAPSHOTS__?.get(id)?.release();
}
function sameState(before, after) {
  return before.url === after.url && before.viewport.width === after.viewport.width &&
    before.viewport.height === after.viewport.height && before.scroll.x === after.scroll.x &&
    before.scroll.y === after.scroll.y && before.devicePixelRatio === after.devicePixelRatio;
}

async function ensureRuntime() {
  const contexts = await chrome.runtime.getContexts({contextTypes:['OFFSCREEN_DOCUMENT'],documentUrls:[runtimeUrl]});
  if (contexts.length) return;
  if (!creatingRuntime) {
    creatingRuntime = chrome.offscreen.createDocument({url:'capture-runtime.html',reasons:['BLOBS'],
      justification:'Keep the user-started webpage capture and ZIP download running when the toolbar popup closes.'})
      .finally(() => { creatingRuntime = null; });
  }
  await creatingRuntime;
}
async function runtimeMessage(type, data = {}) {
  await ensureRuntime();
  const response = await chrome.runtime.sendMessage({target:'capture-runtime',type,...data});
  if (!response?.ok) throw Error(response?.error || '采集运行器未能响应，请重试。');
  return response.value;
}
function snapshotProgress(id, status) {
  chrome.runtime.sendMessage({target:'capture-runtime',type:'snapshot-progress',id,status}).catch(() => {});
}
function validateViewport(viewport) {
  if (viewport === undefined || viewport === null) return viewport;
  if (!Number.isInteger(viewport.width) || viewport.width < 320 || viewport.width > 3840 ||
      !Number.isInteger(viewport.height) || viewport.height < 240 || viewport.height > 2160)
    throw Error('采集尺寸须为整数，宽 320–3840，高 240–2160。');
  return {width:viewport.width, height:viewport.height};
}
async function verifyTarget(tab) {
  const current = await chrome.tabs.get(tab.id);
  const [active] = await chrome.tabs.query({active:true, windowId:tab.windowId});
  if (active?.id !== tab.id || current.url !== tab.url || !permittedUrl(current.url))
    throw Error('当前标签页已改变，请确认网页后再次采集。');
}
async function settleViewport() {
  await document.fonts.ready;
  await new Promise(resolve => {
    const timer = setTimeout(resolve, 1000);
    requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); resolve(); }));
  });
}
async function snapshot(tab, id, viewport) {
  viewport = validateViewport(viewport);
  if (!viewport) return snapshotCurrent(tab, id);
  await verifyTarget(tab);
  const original = await execute(tab.id, pageState);
  const debuggee = {tabId:tab.id};
  const targets = await chrome.debugger.getTargets();
  if (targets.some(target => target.tabId === tab.id && target.attached))
    throw Error('此网页正在使用开发者工具或其他调试器，请关闭后再按尺寸采集。');
  let attached = false;
  try {
    await chrome.debugger.attach(debuggee, '1.3');
    attached = true;
    await verifyTarget(tab);
    snapshotProgress(id, '正在按 ' + viewport.width + ' × ' + viewport.height + ' 排版…');
    await chrome.debugger.sendCommand(debuggee, 'Emulation.setDeviceMetricsOverride', {
      width:viewport.width, height:viewport.height, deviceScaleFactor:1, mobile:false
    });
    await execute(tab.id, settleViewport);
    await verifyTarget(tab);
    const measured = await execute(tab.id, pageState);
    if (measured.viewport.width !== viewport.width || measured.viewport.height !== viewport.height)
      throw Error('Chrome 未能应用所选视口尺寸，请重试。');
    return await snapshotCurrent(tab, id, debuggee);
  } finally {
    if (attached) {
      try { await chrome.debugger.sendCommand(debuggee, 'Emulation.clearDeviceMetricsOverride'); }
      finally {
        await chrome.debugger.detach(debuggee).catch(() => {});
        await execute(tab.id, (url, scroll) => {
          if (location.href === url) window.scrollTo({left:scroll.x, top:scroll.y, behavior:'instant'});
        }, [original.url, original.scroll]).catch(() => {});
      }
    }
  }
}
async function snapshotCurrent(tab, id, debuggee) {
  const currentTab = await chrome.tabs.get(tab.id);
  const [active] = await chrome.tabs.query({active:true,windowId:tab.windowId});
  if (active?.id !== tab.id || currentTab.url !== tab.url || !permittedUrl(currentTab.url))
    throw Error('当前标签页已改变，请确认网页后再次采集。');
  const before = await execute(tab.id,pageState);
  const animationId = crypto.randomUUID();
  let screenshot, doc, capturedAt;
  try {
    const animationCount = await execute(tab.id,pausePageAnimations,[animationId]);
    snapshotProgress(id,'正在截图当前页面状态…');
    capturedAt = new Date().toISOString();
    if (debuggee) {
      const png = await chrome.debugger.sendCommand(debuggee, 'Page.captureScreenshot', {
        format:'png', fromSurface:true, captureBeyondViewport:true,
        clip:{x:before.scroll.x, y:before.scroll.y,
          width:before.viewport.width, height:before.viewport.height, scale:1}
      });
      screenshot = 'data:image/png;base64,' + png.data;
    } else screenshot = await chrome.tabs.captureVisibleTab(tab.windowId,{format:'png'});
    const [afterShot] = await chrome.tabs.query({active:true,windowId:tab.windowId});
    if (afterShot?.id !== tab.id) throw Error('截图时切换了标签页，请回到目标页再次采集。');
    if (animationCount && !await execute(tab.id,pageAnimationsHeld,[animationId]))
      throw Error('页面动画暂停已超时，请保持页面稳定后重新采集。');
    snapshotProgress(id,'正在采集文字、图片和页面元素…');
    await execute(tab.id,() => { window.__WEB_TO_FIGMA_RETURN_CAPTURE__=true; window.__WEB_TO_FIGMA_CAPTURE_STATE__=true; });
    try {
      const results = await chrome.scripting.executeScript({target:{tabId:tab.id},world:'ISOLATED',files:['capture.js']});
      doc = results.find(item => item.frameId === 0)?.result;
    } finally {
      await execute(tab.id,() => {
        delete window.__WEB_TO_FIGMA_RETURN_CAPTURE__;
        delete window.__WEB_TO_FIGMA_CAPTURE_STATE__;
        delete window.__WEB_TO_FIGMA_FONT_TEXT_NODES__;
        delete window.__WEB_TO_FIGMA_IMAGE_NODES__;
        delete window.__WEB_TO_FIGMA_BACKGROUND_NODES__;
      }).catch(() => {});
    }
    if (doc?.format !== 'web-to-figma' || doc.version !== 1 || !doc.root)
      throw Error('网页元素采集未完成，请等待页面加载后重试。');
    if (animationCount && !await execute(tab.id,pageAnimationsHeld,[animationId]))
      throw Error('页面动画暂停已超时，请保持页面稳定后重新采集。');
    const after = await execute(tab.id,pageState);
    const [endTab] = await chrome.tabs.query({active:true,windowId:tab.windowId});
    if (endTab?.id !== tab.id || !sameState(before,after))
      throw Error('采集时网页地址、尺寸或滚动位置发生了变化，请保持页面状态后重试。');
  } finally {
    await execute(tab.id,resumePageAnimations,[animationId]).catch(() => {});
  }
  return {doc,screenshot,before,capturedAt};
}
async function captureApi(message) {
  switch (message.operation) {
    case 'snapshot': return snapshot(message.tab,message.id,message.viewport);
    case 'has-origin': return chrome.permissions.contains({origins:[message.origin]});
    case 'download':
      if (!String(message.url).startsWith('blob:'+chrome.runtime.getURL(''))) throw Error('采集包地址无效。');
      return chrome.downloads.download({url:message.url,filename:message.filename,saveAs:false});
    case 'download-status': return (await chrome.downloads.search({id:message.id}))[0] || null;
    case 'close-runtime':
      await chrome.offscreen.closeDocument();
      return true;
    default: throw Error('未知的采集操作。');
  }
}
async function waitForTarget(tabId,url) {
  const tab=await chrome.tabs.get(tabId);
  if (tab.url===url && tab.status==='complete') return;
  await new Promise(resolve=>{
    function done() { clearTimeout(timer);chrome.tabs.onUpdated.removeListener(onUpdated);resolve(); }
    function onUpdated(id,change,current) {
      if (id===tabId && current.url===url && change.status==='complete') done();
    }
    const timer=setTimeout(done,15000);
    chrome.tabs.onUpdated.addListener(onUpdated);
  });
}
async function launchPopup(sender) {
  const url = new URL(sender.url);
  const destination = url.searchParams.get('url');
  if (!destination) throw Error('请切换到目标网页，再点击 Chrome 工具栏中的采集插件。');
  let target;
  try { target = new URL(destination); } catch (_) { }
  if (!target || !permittedUrl(target.href) || target.username || target.password)
    throw Error('目标网页链接无效，请使用 http 或 https 地址。');
  const tab = await chrome.tabs.get(sender.tab.id);
  const [active] = await chrome.tabs.query({active:true,windowId:tab.windowId});
  if (active?.id !== tab.id) throw Error('请回到启动页后再次打开采集插件。');
  if (tab.url !== target.href) await chrome.tabs.update(tab.id,{url:target.href});
  if (typeof chrome.action.openPopup !== 'function') return {opened:true,popup:false,manualPopup:true};
  try {
    await waitForTarget(tab.id,target.href);
    const [current]=await chrome.tabs.query({active:true,windowId:tab.windowId});
    if (current?.id!==tab.id || current.url!==target.href) return {opened:true,popup:false,manualPopup:true};
    await chrome.action.openPopup({windowId:tab.windowId});
    return {opened:true,popup:true};
  } catch (_) {
    return {opened:true,popup:false,manualPopup:true};
  }
}
function isLauncher(sender) {
  if (!sender.tab) return false;
  try {
    const url = new URL(sender.url);
    return ['localhost','127.0.0.1'].includes(url.hostname) && url.port === '47831' && url.pathname === '/browser-capture';
  } catch (_) { return false; }
}
chrome.runtime.onMessage.addListener((message,sender,respond) => {
  let task;
  if (message?.target === 'capture-background' && internalSender(sender,runtimeUrl)) task=captureApi(message);
  else if (message?.type === 'open-capture-popup' && isLauncher(sender)) task=launchPopup(sender);
  else if (internalSender(sender,popupUrl)) {
    if (message?.type === 'get-capture-state') task=runtimeMessage('get-state');
    else if (message?.type === 'download-capture') task=runtimeMessage('download-result');
    else if (message?.type === 'start-capture') {
      if (startingCapture) task=Promise.reject(Error('已有采集正在启动，请稍候。'));
      else {
        startingCapture=true;
        // Request immediately in the popup's message gesture, before asynchronous setup.
        let permission;
        try {
          permission=(message.requestPermission ? chrome.permissions.request({origins:['<all_urls>']}) : Promise.resolve(true))
            .then(granted=>({granted}),error=>({granted:false,error:error.message}));
        } catch (error) { permission=Promise.resolve({granted:false,error:error.message}); }
        task=(async () => {
          const viewport=validateViewport(message.viewport);
          const state=await runtimeMessage('prepare-capture',{tab:message.tab,viewport});
          permission.then(result=>runtimeMessage('capture-permission',{id:state.id,...result}))
            .catch(()=>{}).finally(()=>{startingCapture=false;});
          return state;
        })().catch(error=>{startingCapture=false;throw error;});
      }
    }
  }
  if (!task) return;
  Promise.resolve(task).then(value=>respond({ok:true,value}),error=>respond({ok:false,error:error.message || String(error)}));
  return true;
});
chrome.downloads.onChanged.addListener(delta => {
  if (!delta.state && !delta.error) return;
  chrome.runtime.sendMessage({target:'capture-runtime',type:'download-update',downloadId:delta.id,
    state:delta.state?.current,error:delta.error?.current}).catch(() => {});
});
chrome.windows.onRemoved.addListener(windowId => {
  chrome.runtime.sendMessage({target:'capture-runtime',type:'release-window',windowId}).then(response=>{
    if (response?.ok && response.value?.close) chrome.offscreen.closeDocument().catch(()=>{});
  }).catch(()=>{});
});
