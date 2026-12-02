figma.showUI(__html__, { width: 400, height: 500, themeColors: true, title: "Webpage to Figma" });
var working = false;
var lastImported = null;
var nextInkRequest = 0;
var pendingInk = null;

function scoreNativeInk(png, samples, variants) {
  var id = ++nextInkRequest;
  return new Promise(function (resolve, reject) {
    var timer = setTimeout(function () {
      pendingInk = null;
      reject(Error('文字对照超时'));
    }, 12000);
    pendingInk = function (message) {
      if (message.id !== id) return;
      clearTimeout(timer);
      pendingInk = null;
      resolve(message.choices);
    };
    figma.ui.postMessage({type:'compare-ink', id:id, png:png, samples:samples, variants:variants});
  });
}

function report(type, message, details) {
  figma.ui.postMessage({ type: type, message: message, details: details || [] });
}

figma.ui.onmessage = async function (msg) {
  if (msg && msg.type === 'read-preferences') {
    try {
      var preferences = await figma.clientStorage.getAsync('import-preferences');
      if (preferences) figma.ui.postMessage({type:'preferences', preferences:preferences});
    } catch (_) {}
    return;
  }
  if (msg && msg.type === 'save-preferences') {
    try { await figma.clientStorage.setAsync('import-preferences', msg.preferences); } catch (_) {}
    return;
  }
  if (msg && msg.type === 'compare-output') {
    try {
      if (!lastImported || lastImported.removed || lastImported.id !== msg.nodeId)
        throw Error('画板已删除，请重新导入。');
      var scale = msg.scale;
      if (!(scale > 0 && scale <= 4) || Math.round(lastImported.width * scale) !== msg.width ||
          Math.round(lastImported.height * scale) !== msg.height || msg.width * msg.height > 16000000)
        throw Error('画板与参考截图尺寸不匹配，或超过 1600 万像素的对比范围。');
      var output = await lastImported.exportAsync({format:'PNG', constraint:{type:'SCALE',value:scale},useAbsoluteBounds:true});
      figma.ui.postMessage({type:'pixel-output', nodeId:msg.nodeId, png:output});
    } catch (e) { figma.ui.postMessage({type:'pixel-output', nodeId:msg.nodeId, error:String(e.message || e)}); }
    return;
  }
  if (msg && msg.type === 'ink-result') {
    if (pendingInk) pendingInk(msg);
    return;
  }
  if (msg && msg.type === "resize" && Number.isFinite(msg.height)) {
    figma.ui.resize(400, Math.max(260, Math.min(780, Math.ceil(msg.height))));
    return;
  }
  if (working || !msg || msg.type !== "import") return;
  working = true;
  try {
    var resolver = await makeFontResolver(msg.doc.systemFont);
    var lastUpdate = 0;
    var result = await importWebCapture(msg.doc, resolver, function (message) {
      if (Date.now() - lastUpdate < 160) return;
      lastUpdate = Date.now();
      report("progress", message);
    }, msg.fitContent === true, scoreNativeInk);
    var warnings = result.warnings.concat(Array.from(resolver.substitutions));
    var frame = result.root;
    for (var strip of msg.scrollbars || []) {
      var scrollbar;
      try {
        var image = figma.createImage(strip.bytes);
        scrollbar = figma.createRectangle();
        frame.appendChild(scrollbar);
        scrollbar.name = strip.side === 'right' ? '浏览器纵向滚动条' : '浏览器横向滚动条';
        scrollbar.resize(strip.width,strip.height);
        scrollbar.x=strip.x; scrollbar.y=strip.y;
        scrollbar.fills=[{type:'IMAGE',imageHash:image.hash,scaleMode:'FILL'}];
        scrollbar.constraints = {horizontal:strip.side === 'right' ? 'MAX' : 'STRETCH',
          vertical:strip.side === 'bottom' ? 'MAX' : 'STRETCH'};
      } catch (error) {
        if (scrollbar && !scrollbar.removed) scrollbar.remove();
        warnings.push('未能生成浏览器滚动条外观：'+String(error.message || error));
      }
    }
    frame.exportSettings = [{format:'PNG',constraint:{type:'SCALE',value:1},suffix:''}];
    lastImported = frame;
    figma.ui.postMessage({type:'done', nodeId:frame.id, width:frame.width, height:frame.height,
      message:'已导入「' + frame.name + '」 · ' + Math.round(frame.width) + ' × ' +
        Math.round(frame.height) + ' · ' + result.layers + ' 个网页元素', details:warnings});
  } catch (error) {
    report("error", String(error.message || error));
  } finally {
    working = false;
  }
};
