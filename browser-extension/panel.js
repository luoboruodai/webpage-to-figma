'use strict';

const el=id=>document.getElementById(id);
let target=null;
let readable=null;
let refreshVersion=0;
let windowId;
let currentCapture=null;
let starting=false;
let stateReady=false;

const sizeControls = el('viewportSizes');
const sizeOptions = sizeControls.querySelectorAll('input[name="size"]');
const customWidth = el('customWidth');
const customHeight = el('customHeight');

function selectedPreset() {
  return sizeControls.querySelector('input[name="size"]:checked').value;
}
function readCaptureSize() {
  const preset = selectedPreset();
  if (preset === 'content') return null;
  if (preset === 'custom') {
    for (const field of [customWidth, customHeight]) {
      if (!field.reportValidity()) {
        field.focus();
        throw Error('宽须为 320–3840，高须为 240–2160，且均为整数。');
      }
    }
    return {width:customWidth.valueAsNumber, height:customHeight.valueAsNumber};
  }
  const [width, height] = preset.split('x').map(Number);
  return {width, height};
}
function updateSizeFields() {
  el('customFields').hidden = selectedPreset() !== 'custom';
}
function restoreSize() {
  try {
    const prefs = JSON.parse(localStorage.getItem('capture-size') || '{}');
    const option = Array.from(sizeOptions).find(input => input.value === prefs.preset);
    if (option) option.checked = true;
    for (const [field, value] of [[customWidth, prefs.width], [customHeight, prefs.height]]) {
      if (Number.isInteger(value) && value >= Number(field.min) && value <= Number(field.max)) field.value = value;
    }
  } catch (_) {}
  updateSizeFields();
}
sizeControls.addEventListener('change', () => {
  updateSizeFields();
  const preferences = {preset:selectedPreset()};
  if (customWidth.validity.valid && customHeight.validity.valid) {
    preferences.width = customWidth.valueAsNumber;
    preferences.height = customHeight.valueAsNumber;
  } else if (preferences.preset === 'custom') return;
  try { localStorage.setItem('capture-size', JSON.stringify(preferences)); } catch (_) {}
});
restoreSize();

function feedback(message,kind='') {
  el('status').textContent=message;
  el('status').dataset.kind=kind;
  if (kind==='error') document.body.dataset.captureState='error';
}
function permittedUrl(value) {
  try { return ['http:','https:'].includes(new URL(value).protocol); }
  catch (_) { return false; }
}
async function request(type,data={}) {
  const reply=await chrome.runtime.sendMessage({type,...data});
  if (!reply?.ok) throw Error(reply?.error || '采集服务未能响应，请重试。');
  return reply.value;
}
function renderCapture() {
  const state=currentCapture;
  const busy=starting || state?.busy===true;
  const matchesPage=target && state?.target?.id===target.id && state.target.url===target.url;
  const result=matchesPage ? state.result : null;
  document.body.dataset.captureState=busy ? 'working' :
    matchesPage && (state?.phase==='error' || state?.kind==='error') ? 'error' :
      result && state?.phase==='done' ? 'done' : 'ready';
  el('capture').disabled=busy || !stateReady || !target || readable===null;
  el('refresh').disabled=busy;
  sizeControls.disabled=busy;
  el('captureLabel').textContent=busy ? state?.phase==='download' ? '正在下载采集包…' : '正在采集页面…' :
    result ? '重新采集当前页面' : '截图并采集当前状态';
  el('capture').setAttribute('aria-busy',String(busy));
  if (state?.busy && !matchesPage) feedback('另一个网页正在采集，请稍候。');
  else if (matchesPage && state.status) feedback(state.status,state.kind);
  else if (target && readable===false) feedback('采集时会请求读取网页和截图的权限。');
  else feedback('');
  el('result').hidden=!result;
  el('download').disabled=busy || !result;
  if (!result) return;
  const existing=el('previewFrame').firstElementChild;
  if (!existing || existing.src!==result.previewUrl) {
    const preview=new Image();
    preview.alt='采集时的页面截图';
    preview.src=result.previewUrl;
    el('previewFrame').replaceChildren(preview);
  }
  el('summary').textContent=result.layers+' 个可编辑元素';
  if (result.width && result.height) el('summary').textContent += ' · '+result.width+' × '+result.height;
  el('captureTime').textContent=new Date(result.capturedAt).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'});
  const warnings=result.warnings || [];
  el('warningList').replaceChildren(...warnings.map(message=>{
    const item=document.createElement('li');item.textContent=message;return item;
  }));
  el('warningCount').textContent='查看 '+warnings.length+' 条采集说明';
  el('warnings').hidden=warnings.length===0;
}
function applyState(state) {
  if (currentCapture?.instance===state.instance && currentCapture.revision>state.revision) return;
  currentCapture=state;
  renderCapture();
}
async function refreshTarget() {
  const version = ++refreshVersion;
  const [tab] = await chrome.tabs.query({active:true, windowId});
  if (version !== refreshVersion) return;
  const url = tab && permittedUrl(tab.url) ? new URL(tab.url) : null;
  const launcher = url && ['localhost','127.0.0.1'].includes(url.hostname) &&
    url.port === '47831' && url.pathname === '/browser-capture';
  const next = url && !launcher ? tab : null;
  const samePage = next && target?.id === next.id && target.url === next.url;
  target = next;

  const size = el('pageSize');
  if (!samePage) {
    readable = null;
    size.hidden = true;
    size.parentElement.toggleAttribute('data-pending', Boolean(target));
  }
  const title = target ? target.title || url.hostname : '先切换到要采集的网页';
  el('pageTitle').textContent = el('pageTitle').title = title;
  el('pageUrl').textContent = el('pageUrl').title = target?.url || '';
  renderCapture();
  if (!target) return;

  let viewport;
  try {
    const frames = await chrome.scripting.executeScript({
      target:{tabId:target.id}, world:'ISOLATED',
      func:() => ({width:innerWidth, height:innerHeight})
    });
    viewport = frames.find(frame => frame.frameId === 0)?.result;
  } catch (_) { }
  if (version !== refreshVersion) return;
  readable = Boolean(viewport);
  if (viewport) size.textContent = viewport.width + ' × ' + viewport.height + ' px';
  size.hidden = !readable;
  size.parentElement.removeAttribute('data-pending');
  renderCapture();
}
async function startCapture() {
  if (starting || currentCapture?.busy || !target || readable===null) return;
  let viewport;
  try { viewport = readCaptureSize(); }
  catch (error) { feedback(error.message, 'error'); return; }
  starting=true;
  renderCapture();
  let failure;
  try {
    applyState(await request('start-capture',{tab:{id:target.id,windowId:target.windowId,url:target.url,title:target.title},
      requestPermission:!readable, viewport}));
  } catch (error) { failure=error.message || String(error); }
  finally {
    starting=false;
    renderCapture();
    if (failure) feedback(failure,'error');
  }
}
el('capture').addEventListener('click',startCapture);
el('refresh').addEventListener('click',()=>refreshTarget().catch(error=>feedback(error.message,'error')));
el('download').addEventListener('click',async()=>{
  try { applyState(await request('download-capture')); }
  catch (error) { feedback(error.message,'error'); }
});
el('closePopup')?.addEventListener('click',()=>window.close());
chrome.runtime.onMessage.addListener((message,sender)=>{
  if (message?.target==='capture-popup' && message.type==='capture-state' &&
      sender.id===chrome.runtime.id && sender.url===chrome.runtime.getURL('capture-runtime.html')) applyState(message.state);
});
chrome.tabs.onActivated.addListener(info=>{
  if (info.windowId===windowId) refreshTarget().catch(()=>{});
});
chrome.tabs.onUpdated.addListener((id,change)=>{
  if ((change.status==='complete' || change.url) && (target?.id===id || !target)) refreshTarget().catch(()=>{});
});
(async()=>{
  windowId=(await chrome.windows.getCurrent()).id;
  await Promise.all([refreshTarget(),request('get-capture-state').then(applyState)]);
  stateReady=true;
  renderCapture();
})().catch(error=>feedback(error.message,'error'));
