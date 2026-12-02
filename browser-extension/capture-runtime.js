'use strict';

let state={id:null,busy:false,phase:'idle',status:'',kind:'',target:null,result:null};
let archiveUrl=null;
let previewUrl=null;
let releaseAfterFinish=false;
let revision=0;
const instance=crypto.randomUUID();
const backgroundUrl=chrome.runtime.getURL('background.js');

function publicState() { return {...state,revision,instance,result:state.result ? {...state.result} : null}; }
function notify() {
  revision++;
  chrome.runtime.sendMessage({target:'capture-popup',type:'capture-state',state:publicState()}).catch(()=>{});
}
function update(values) { Object.assign(state,values);notify(); }
async function api(operation,data={}) {
  const reply=await chrome.runtime.sendMessage({target:'capture-background',operation,...data});
  if (!reply?.ok) throw Error(reply?.error || '采集服务未能响应，请重试。');
  return reply.value;
}
function clearResult() {
  if (archiveUrl) URL.revokeObjectURL(archiveUrl);
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  archiveUrl=null;
  previewUrl=null;
}
function discard() {
  clearResult();
  state={id:null,busy:false,phase:'idle',status:'',kind:'',target:null,result:null};
  releaseAfterFinish=false;
  notify();
}
function finish(values) {
  update({busy:false,...values});
  if (releaseAfterFinish) {
    discard();
    api('close-runtime').catch(()=>{});
  }
}
async function recoverImages(doc) {
  const pending = [];
  function visit(node) {
    if (typeof node.stateImageSource === 'string') pending.push(node);
    for (const child of node.children || []) visit(child);
  }
  visit(doc.root);
  for (const node of pending) {
    const source = node.stateImageSource;
    delete node.stateImageSource;
    const warning = node.stateImageWarning;
    delete node.stateImageWarning;
    let url;
    try { url = new URL(source); } catch (_) { continue; }
    if (!['http:','https:'].includes(url.protocol) || url.username || url.password) continue;
    const origin = url.origin+'/*';
    if (!await api('has-origin',{origin})) continue;
    try {
      const response = await fetch(url.href,{credentials:'include',redirect:'error',signal:AbortSignal.timeout(6000)});
      if (!response.ok) continue;
      if (response.url && !await api('has-origin',{origin:new URL(response.url).origin+'/*'})) continue;
      const bitmap = await createImageBitmap(await response.blob());
      try {
        if (!bitmap.width || !bitmap.height) continue;
        const canvas = new OffscreenCanvas(bitmap.width,bitmap.height);
        canvas.getContext('2d').drawImage(bitmap,0,0);
        const blob = await canvas.convertToBlob({type:'image/png'});
        const data = await new Promise((resolve,reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(blob);
        });
        let index = 1;
        while ('state-image-'+index in doc.assets) index++;
        const key = 'state-image-'+index;
        doc.assets[key] = data;
        node.kind = 'image';
        node.asset = key;
        delete node.children;
        if (warning && Array.isArray(doc.warnings)) {
          const at = doc.warnings.indexOf(warning);
          if (at !== -1) doc.warnings.splice(at,1);
        }
      } finally { bitmap.close(); }
    } catch (_) { }
  }
}
function countLayers(root) {
  return 1 + (root.children || []).reduce((sum, child) => sum+countLayers(child), 0);
}
function captureFilename(title) {
  const safe = title.replace(/[\\/:*?"<>|\x00-\x1f]/g,'-').trim().slice(0,65) || '网页采集';
  return safe+'-'+new Date().toISOString().replace(/[:.]/g,'-')+'.zip';
}

async function downloadResult() {
  if (!archiveUrl || !state.result) throw Error('请先完成网页采集。');
  update({busy:true,phase:'download',kind:'',status:'正在保存采集包…'});
  try {
    const id=await api('download',{url:archiveUrl,filename:state.result.filename});
    state.result.downloadId=id;
    notify();
    const current=await api('download-status',{id});
    if (current) acceptDownload({downloadId:id,state:current.state,error:current.error});
  } catch (error) {
    finish({phase:'error',kind:'error',status:'采集已完成，下载未启动。请点击「再次下载采集包」。'});
    throw error;
  }
  return publicState();
}
function acceptDownload(change) {
  if (state.phase!=='download' || change.downloadId!==state.result?.downloadId) return;
  if (change.state==='complete') finish({phase:'done',kind:'',status:'采集包已下载。'});
  else if (change.state==='interrupted' || change.error)
    finish({phase:'error',kind:'error',status:'下载未完成。请点击「再次下载采集包」。'});
}
async function runCapture(id) {
  try {
    update({phase:'snapshot',status:'正在读取当前页面…'});
    const captured=await api('snapshot',{tab:state.target,id,viewport:state.viewport});
    if (state.id!==id) return;
    const {doc,screenshot,before,capturedAt}=captured;
    const reference=new Uint8Array(await (await fetch(screenshot)).arrayBuffer());
    const image=await createImageBitmap(new Blob([reference],{type:'image/png'}));
    if (state.viewport && (image.width !== state.viewport.width || image.height !== state.viewport.height ||
        doc.viewport?.width !== state.viewport.width || doc.viewport?.height !== state.viewport.height)) {
      image.close();
      throw Error('截图或网页元素尺寸与所选画板不符，请重新采集。');
    }
    doc.captureState={url:before.url,title:before.title,capturedAt,viewport:before.viewport,
      scroll:before.scroll,document:before.document,devicePixelRatio:before.devicePixelRatio,
      screenshot:{width:image.width,height:image.height,scope:'viewport',file:'reference.png'},
      source:'chrome-action-popup'};
    if (state.viewport !== undefined) doc.captureState.frameMode = state.viewport === null ? 'content' : 'viewport';
    image.close();
    doc.warnings=Array.isArray(doc.warnings) ? doc.warnings : [];
    update({phase:'images',status:'正在整理页面图片…'});
    await recoverImages(doc);
    if (state.id!==id) return;
    update({phase:'archive',status:'正在打包采集文件…'});
    const archive=await globalThis.WebpageArchive.pack(doc,reference);
    if (state.id!==id) return;
    archiveUrl=URL.createObjectURL(new Blob([archive],{type:'application/zip'}));
    previewUrl=URL.createObjectURL(new Blob([reference],{type:'image/png'}));
    state.result={previewUrl,filename:captureFilename(before.title),title:before.title,capturedAt,
      width:before.viewport.width,height:before.viewport.height,layers:countLayers(doc.root),
      warnings:doc.warnings,downloadId:null};
    notify();
    await downloadResult();
  } catch (error) {
    if (state.id===id && state.busy) finish({phase:'error',kind:'error',status:error.message || String(error)});
  }
}
async function handle(message) {
  if (message.type==='get-state') {
    if (state.phase==='download' && state.result?.downloadId!=null) {
      const current=await api('download-status',{id:state.result.downloadId});
      if (current) acceptDownload({downloadId:current.id,state:current.state,error:current.error});
    }
    return publicState();
  }
  if (message.type==='prepare-capture') {
    if (state.busy) throw Error('已有采集或下载正在进行，请稍候。');
    const tab=message.tab;
    if (!Number.isInteger(tab?.id) || !Number.isInteger(tab?.windowId) || !/^https?:\/\//.test(tab.url || ''))
      throw Error('请选择要采集的网页。');
    clearResult();
    releaseAfterFinish=false;
    state={id:crypto.randomUUID(),busy:true,phase:'permission',status:'正在准备网页采集…',kind:'',
      target:{id:tab.id,windowId:tab.windowId,url:tab.url,title:tab.title || ''},viewport:message.viewport,result:null};
    notify();
    return publicState();
  }
  if (message.type==='capture-permission') {
    if (message.id!==state.id || state.phase!=='permission') return publicState();
    if (!message.granted) finish({phase:'error',kind:'error',status:message.error || '网页读取权限尚未授予。请再次采集并允许访问网页。'});
    else runCapture(state.id);
    return publicState();
  }
  if (message.type==='snapshot-progress') {
    if (message.id===state.id && state.phase==='snapshot') update({status:message.status});
    return true;
  }
  if (message.type==='download-result') {
    if (state.busy) throw Error('采集包正在处理中，请稍候。');
    return downloadResult();
  }
  if (message.type==='download-update') { acceptDownload(message);return true; }
  if (message.type==='release-window') {
    if (message.windowId!==state.target?.windowId) return {close:false};
    if (state.busy) { releaseAfterFinish=true;return {close:false}; }
    discard();
    return {close:true};
  }
  throw Error('未知的采集请求。');
}
chrome.runtime.onMessage.addListener((message,sender,respond) => {
  if (message?.target!=='capture-runtime' || sender.id!==chrome.runtime.id ||
      sender.tab || sender.url && sender.url!==backgroundUrl) return;
  handle(message).then(value=>respond({ok:true,value}),error=>respond({ok:false,error:error.message || String(error)}));
  return true;
});
