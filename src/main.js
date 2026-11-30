figma.showUI(__html__, { width: 400, height: 420, themeColors: true, title: "Webpage to Figma" });
var working = false;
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
    report("done", "已导入「" + result.root.name + "」（" + Math.round(result.root.width) + " × " + Math.round(result.root.height) + "），共 " + result.layers + " 个网页元素。", warnings);
  } catch (error) {
    report("error", String(error.message || error));
  } finally {
    working = false;
  }
};
