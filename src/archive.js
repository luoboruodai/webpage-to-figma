'use strict';
globalThis.WebpageArchive = (() => {
  const pngHeader = [137,80,78,71,13,10,26,10];
  const types = {png:'image/png', jpg:'image/jpeg', gif:'image/gif', webp:'image/webp', avif:'image/avif'};
  function valid(doc) {
    if (!doc || doc.format !== 'web-to-figma' || doc.version !== 1 || !doc.root || doc.root.kind !== 'frame' ||
        !doc.viewport || !(doc.viewport.width > 0 && doc.viewport.height > 0) ||
        !doc.assets || typeof doc.assets !== 'object' || Array.isArray(doc.assets)) throw Error('采集包缺少有效的网页图层数据。');
  }
  function checkPng(bytes) {
    if (!bytes || !pngHeader.every((n,i) => bytes[i] === n)) throw Error('采集包中的参考截图无效。');
  }
  function dataUrl(bytes,type) {
    let binary = '';
    for (let i=0;i<bytes.length;i+=32768) binary += String.fromCharCode(...bytes.subarray(i,i+32768));
    return 'data:'+type+';base64,'+btoa(binary);
  }
  async function pack(doc, reference) {
    valid(doc);
    checkPng(reference);
    const entries = Object.create(null), paths = Object.create(null);
    let i = 0;
    for (const [key, url] of Object.entries(doc.assets)) {
      const match = /^data:(image\/(?:png|jpeg|gif|webp|avif));base64,([\s\S]*)$/i.exec(url);
      if (!match) throw Error('图片资源无法打包。');
      const ext = Object.keys(types).find(k => types[k] === match[1].toLowerCase());
      const path = 'assets/'+(++i)+'.'+ext;
      paths[key] = path;
      entries[path] = [Uint8Array.from(atob(match[2]),c=>c.charCodeAt(0)),{level:0}];
    }
    entries['reference.png'] = [reference,{level:0}];
    entries['capture.json'] = fflate.strToU8(JSON.stringify({...doc,assets:paths,archiveVersion:1}));
    return fflate.zipSync(entries,{level:6});
  }
  async function unpack(bytes) {
    let total=0;
    const seen=new Set();
    const files=fflate.unzipSync(bytes,{filter(file) {
      if (!/^(?:capture\.json|reference\.png|assets\/\d+\.(?:png|jpg|gif|webp|avif))$/.test(file.name)) return false;
      total+=file.originalSize;
      if(total>512*1024*1024 || seen.has(file.name)) throw Error('采集包过大或包含重复文件。');
      seen.add(file.name);
      return true;
    }});
    if (!files['capture.json']) throw Error('请选择浏览器扩展生成的网页采集 ZIP。');
    const doc=JSON.parse(fflate.strFromU8(files['capture.json']));
    valid(doc);
    if(doc.archiveVersion!==1) throw Error('当前插件不支持此版本的采集包。');
    const assets=Object.create(null);
    for(const [key,path] of Object.entries(doc.assets)) {
      if(typeof path!=='string' || !/^assets\/\d+\.(png|jpg|gif|webp|avif)$/.test(path) || !files[path]) throw Error('采集包缺少图片资源。');
      assets[key]=dataUrl(files[path],types[path.split('.').pop()]);
    }
    doc.assets=assets;
    checkPng(files['reference.png']);
    return {doc,reference:files['reference.png']};
  }
  return {pack,unpack};
})();
