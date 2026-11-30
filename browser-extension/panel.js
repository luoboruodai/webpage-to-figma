'use strict';

const el=id=>document.getElementById(id);
let target=null;
let readable=false;
let windowId;
let currentCapture=null;
let starting=false;
let stateReady=false;

function feedback(message,kind='') {
  el('status').textContent=message;
  el('status').dataset.kind=kind;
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
  el('capture').disabled=busy || !stateReady || !target;
  el('refresh').disabled=busy;
  el('captureLabel').textContent=busy ? '正在采集页面…' : '截图并采集当前状态';
  el('capture').setAttribute('aria-busy',String(busy));
  const matchesPage=target && state?.target?.id===target.id && state.target.url===target.url;
  if (state?.busy && !matchesPage) feedback('另一个网页正在采集，请稍候。');
  else if (matchesPage && state.status) feedback(state.status,state.kind);
  else if (target && !readable) feedback('首次采集会请求允许读取网页和截图。');
  else feedback('');
  const result=matchesPage ? state.result : null;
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
  const [tab]=await chrome.tabs.query({active:true,windowId});
  const url=tab && permittedUrl(tab.url) ? new URL(tab.url) : null;
  const launcher=url && ['localhost','127.0.0.1'].includes(url.hostname) && url.port==='47831' && url.pathname==='/browser-capture';
  target=url && !launcher ? tab : null;
  readable=false;
  el('pageTitle').textContent=target ? target.title || url.hostname : '先切换到要采集的网页';
  el('pageUrl').textContent=target ? target.url : '在目标标签页点击工具栏中的采集插件';
  el('pageSize').hidden=true;
  renderCapture();
  if (!target) return;
  const id=target.id;
  try {
    const results=await chrome.scripting.executeScript({target:{tabId:id},world:'ISOLATED',
      func:()=>({width:innerWidth,height:innerHeight})});
    if (target?.id!==id) return;
    const viewport=results.find(item=>item.frameId===0)?.result;
    if (!viewport) return;
    readable=true;
    el('pageSize').textContent=viewport.width+' × '+viewport.height+' px';
    el('pageSize').hidden=false;
  } catch (_) { }
  renderCapture();
}
async function startCapture() {
  if (starting || currentCapture?.busy || !target) return;
  starting=true;
  renderCapture();
  let failure;
  try {
    applyState(await request('start-capture',{tab:{id:target.id,windowId:target.windowId,url:target.url,title:target.title},
      requestPermission:!readable}));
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
