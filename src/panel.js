const el = id => document.getElementById(id);
const rendererToken = '__WEB_TO_FIGMA_RENDERER_TOKEN__';
const renderer = 'http://localhost:47831';
let busy = false;

function setBusy(value) {
  busy = value;
  document.querySelectorAll('button, input, textarea, select').forEach(control => { control.disabled = value; });
  el('actionText').textContent = value ? '正在导入…' : '导入设计稿';
  el('urlForm').setAttribute('aria-busy', String(value));
}
function feedback(message = '', state = '', details = []) {
  el('feedback').hidden = !message;
  el('feedback').dataset.state = state;
  el('status').textContent = message;
  el('details').hidden = !details.length;
  el('details').open = false;
  el('detailsTitle').textContent = '查看 ' + details.length + ' 条导入说明';
  el('detailsBody').textContent = details.join('\n');
}
function send(message) { parent.postMessage({pluginMessage:message}, '*'); }
function fail(error) {
  setBusy(false);
  feedback(String(error.message || error), 'error');
}
function normalizeUrl(value) {
  const raw = value.trim();
  if (!raw) throw Error('请先粘贴要导入的网页链接。');
  const hasScheme = /^[a-z][\w+.-]*:/i.test(raw);
  let url;
  try { url = new URL(hasScheme ? raw : 'https://' + raw); } catch (_) {  }
  if (!url || !['http:', 'https:'].includes(url.protocol) || !url.hostname || /\s/.test(raw) || url.username || url.password || (!hasScheme && !url.hostname.includes('.'))) {
    throw Error('请输入有效的 http 或 https 网页链接。');
  }
  return url.href;
}
async function toImageBytes(src) {
  if (typeof src !== 'string' || !/^data:image\/(png|jpeg|gif|webp|avif);base64,/i.test(src)) throw Error('有图片使用了无法识别的格式。');
  if (/^data:image\/(png|jpeg|gif);/i.test(src)) {
    const binary = atob(src.slice(src.indexOf(',') + 1));
    return Uint8Array.from(binary, char => char.charCodeAt(0));
  }
  const img = new Image();
  img.src = src;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  canvas.getContext('2d').drawImage(img, 0, 0);
  const blob = await new Promise((resolve, reject) => canvas.toBlob(result => result ? resolve(result) : reject(Error('图片转换失败。')), 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}
function prepareSvgPaints(markup) {
  if (typeof markup !== 'string' || !/<use\b|rgba\(/i.test(markup)) return markup;
  const svg = new DOMParser().parseFromString(markup, 'image/svg+xml');
  if (svg.documentElement.localName !== 'svg' ||
      svg.documentElement.namespaceURI !== 'http://www.w3.org/2000/svg') return markup;
  let changed = false;
  const useColors = new Set(Array.from(svg.querySelectorAll('use'), use => use.style.color || use.getAttribute('color')));
  const properties = ['fill','fill-opacity','stroke','stroke-opacity','stroke-width','stroke-linecap',
    'stroke-linejoin','stroke-dasharray','fill-rule','clip-rule','color','opacity'];
  for (const element of svg.querySelectorAll('[style]')) {
    if (!element.style) continue;
    const definition = element.closest('defs,symbol');
    if (definition && (useColors.size !== 1 || !useColors.has(element.style.color))) continue;
    for (const property of ['fill','stroke']) {
      const value = element.style.getPropertyValue(property);
      const channels = /^rgba\(\s*(\d+(?:\.\d+)?),\s*(\d+(?:\.\d+)?),\s*(\d+(?:\.\d+)?),\s*([\d.]+)\s*\)$/i.exec(value);
      if (!channels) continue;
      const opacityName = property + '-opacity';
      const opacity = element.style.getPropertyValue(opacityName) || element.getAttribute(opacityName);
      if (element.childElementCount || !opacity) continue;
      if (!/^\d*\.?\d+%?$/.test(opacity)) continue;
      const multiplier = opacity.endsWith('%') ? parseFloat(opacity) / 100 : Number(opacity);
      element.style.setProperty(property, 'rgb(' + channels.slice(1, 4).join(',') + ')');
      element.style.setProperty(opacityName, String(multiplier * Math.round(Number(channels[4]) * 255) / 255));
      changed = true;
    }
    // Figma reads presentation attributes when it expands a path referenced through <use>.
    if (definition) {
      for (const property of properties) {
        const value = element.style.getPropertyValue(property);
        if (value && element.getAttribute(property) !== value) {
          element.setAttribute(property, value);
          changed = true;
        }
      }
    }
  }
  return changed ? new XMLSerializer().serializeToString(svg.documentElement) : markup;
}
async function importDoc(doc, fitContent, screenshot) {
  if (!doc || doc.format !== 'web-to-figma' || doc.version !== 1 || !doc.root || !doc.assets) throw Error('无法识别采集数据，请选择 Webpage to Figma 的采集文件。');
  if (!screenshot && doc.viewportReference) screenshot = await toImageBytes(doc.viewportReference);
  delete doc.viewportReference;
  if (screenshot) await prepareMediaCorners(doc,screenshot);
  const keys = Object.keys(doc.assets);
  let next = 0, done = 0;
  async function prepareImages() {
    while (next < keys.length) {
      const key = keys[next++];
      doc.assets[key] = await toImageBytes(doc.assets[key]);
      done++;
      if (done % 12 === 0 || done === keys.length) feedback('正在准备图片 ' + done + ' / ' + keys.length + '…');
    }
  }
  await Promise.all(Array.from({length:Math.min(4, keys.length)}, prepareImages));
  const layers = [doc.root];
  while (layers.length) {
    const layer = layers.pop();
    if (layer.kind === 'svg') layer.svg = prepareSvgPaints(layer.svg);
    if (Array.isArray(layer.children)) for (const child of layer.children) layers.push(child);
  }
  feedback('正在生成可编辑图层…');
  send({type:'import', doc, fitContent});
}
async function capture(endpoint, payload) {
  if (!/^[a-f\d]{64}$/i.test(rendererToken)) throw Error('请运行安装包中对应系统的 Install 脚本，然后在 Figma 打开已配对的插件。');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 150000);
  try {
    const response = await fetch(renderer + endpoint, {
      method:'POST', credentials:'omit', cache:'no-store', signal:controller.signal,
      headers:{'Content-Type':'application/json','X-Web-To-Figma-Token':rendererToken},
      body:JSON.stringify(payload)
    });
    const doc = await response.json();
    if (response.status === 401 || response.status === 403) throw Error('插件与本机渲染器配对失败。请重新运行对应系统的 Install 脚本，再打开安装后的插件。');
    if (!response.ok) throw Error(doc.error || ('渲染器返回错误 ' + response.status + '。'));
    return doc;
  } catch (error) {
    if (error.name === 'AbortError') throw Error('网页加载超时。请确认链接可访问，然后重试。');
    if (error instanceof TypeError) throw Error('连接不到本机渲染器。请运行安装包中对应系统的 Install 脚本，再试一次。');
    throw error;
  } finally { clearTimeout(timeout); }
}
let localMode = false;
let selectedFiles = new Map();
function setSource(local) {
  localMode = local;
  el('urlMode').setAttribute('aria-pressed', String(!local));
  el('htmlMode').setAttribute('aria-pressed', String(local));
  el('htmlPane').hidden = !local;
  el('urlPane').hidden = local;
  feedback();
}
el('urlMode').onclick = () => setSource(false);
el('htmlMode').onclick = () => setSource(true);
el('pickHtml').onclick = () => el('htmlFiles').click();
el('pickFolder').onclick = () => el('htmlFolder').click();
const resourceFile = /\.(?:css|png|jpe?g|gif|webp|avif|svg|woff2?|ttf|otf)$/i;
function selectHtmlFiles(files) {
  const next = new Map();
  for (const file of files) {
    const path = file.webkitRelativePath ? file.webkitRelativePath.split('/').slice(1).join('/') : file.name;
    if (path.split('/').some(part => part.startsWith('.') || part === 'node_modules')) continue;
    if (/\.html?$/i.test(path) || resourceFile.test(path)) next.set(path, file);
  }
  const entries = [...next.keys()].filter(path => /\.html?$/i.test(path)).sort();
  if (files.length && !entries.length) {
    feedback('所选文件中没有 HTML 页面。', 'error');
    return;
  }
  selectedFiles = next;
  el('entrySelect').replaceChildren(...entries.map(path => new Option(path, path)));
  const index = entries.find(path => /^index\.html?$/i.test(path));
  if (index) el('entrySelect').value = index;
  el('pasteArea').hidden = !!entries.length;
  el('entryArea').hidden = el('clearHtml').hidden = !entries.length;
  feedback();
}
for (const id of ['htmlFiles','htmlFolder']) el(id).onchange = event => {
  if (event.target.files.length) selectHtmlFiles([...event.target.files]);
  event.target.value = '';
};
el('clearHtml').onclick = () => { selectHtmlFiles([]); el('htmlInput').focus(); };
function assetBase64(file) {
  return new Promise((resolve,reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(Error('无法读取资源：' + file.name));
    reader.readAsDataURL(file);
  });
}
async function localInput() {
  const entry = selectedFiles.size ? el('entrySelect').value : 'pasted.html';
  const file = selectedFiles.get(entry);
  const assets = Object.create(null);
  let bytes = file ? file.size : new Blob([el('htmlInput').value]).size;
  for (const [path, asset] of selectedFiles) if (resourceFile.test(path)) bytes += asset.size;
  if (bytes > 16 * 1024 * 1024) throw Error('HTML 和所选样式、字体、图片合计最多 16 MiB。');
  let html = (file ? await file.text() : el('htmlInput').value).trim();
  // Code-fence recognition adapted from Open HTML to Figma (MIT).
  if (!file) html = html.replace(/^```(?:html)?[^\S\n]*\r?\n([\s\S]*?)\r?\n?```$/i,'$1').trim();
  if (!/^</.test(html)) throw Error('请提供 HTML 标记。React / JSX 组件需先导出为 HTML。');
  for (const [path, asset] of selectedFiles) if (resourceFile.test(path)) assets[path] = await assetBase64(asset);
  return {entry, html, assets};
}
el('viewportSizes').onchange = () => {
  el('customFields').hidden = document.querySelector('input[name=size]:checked').value !== 'custom';
};
el('urlForm').onsubmit = async event => {
  event.preventDefault();
  if (busy) return;
  let url;
  if (!localMode) {
    try { url = normalizeUrl(el('url').value); }
    catch (error) {
      el('url').setAttribute('aria-invalid','true');
      el('urlField').classList.add('invalid');
      el('url').setAttribute('aria-describedby','status');
      feedback(error.message,'error');
      el('url').focus();
      return;
    }
  }
  const size = document.querySelector('input[name=size]:checked').value;
  const fitContent = size === 'content';
  let dimensions = size.split('x').map(Number);
  if (fitContent) dimensions = [Math.max(320, Math.min(3840, screen.availWidth || 1440)), Math.max(240, Math.min(2160, screen.availHeight || 900))];
  if (size === 'custom') {
    const inputs = [el('customWidth'),el('customHeight')];
    if (inputs.some(input => !input.value || !input.reportValidity())) {
      feedback('请输入整数尺寸：宽 320–3840，高 240–2160 px。','error');
      return;
    }
    dimensions = inputs.map(input => input.valueAsNumber);
  }
  const [width,height] = dimensions;
  setBusy(true);
  try {
    const payload = localMode ? await localInput() : {url};
    feedback(localMode ? '正在渲染本地 HTML…' : '正在本机 Chrome 中渲染 ' + new URL(url).hostname + '…');
    await importDoc(await capture(localMode ? '/capture-html' : '/capture', {...payload,width,height}), fitContent);
  } catch (error) { fail(error); }
};
function resetUrlFeedback() {
  el('url').removeAttribute('aria-invalid');
  el('url').removeAttribute('aria-describedby');
  el('urlField').classList.remove('invalid');
  feedback();
}
el('url').oninput = resetUrlFeedback;
el('browserCapture').onclick = async () => {
  const button=el('browserCapture');
  button.disabled=true;
  try {
    const url = el('url').value.trim() ? normalizeUrl(el('url').value) : '';
    const response=await fetch(renderer+'/open-browser',{method:'POST',credentials:'omit',
      headers:{'Content-Type':'application/json','X-Web-To-Figma-Token':rendererToken},body:JSON.stringify({url})});
    const reply=await response.json();
    if(!response.ok || !reply.opened) throw Error(reply.error || '未能打开浏览器采集。');
    feedback('已打开 Chrome。在目标网页点击扩展图标采集，再回到这里打开 ZIP。');
  } catch(error) { feedback(error instanceof TypeError?'连接不到本机渲染器，请运行安装包中对应系统的 Install 脚本。':error.message,'error'); }
  finally {button.disabled=false;}
};
el('choose').onclick = () => el('file').click();
el('file').onchange = async () => {
  const file = el('file').files[0];
  el('file').value = '';
  if (!file) return;
  setBusy(true);
  feedback('正在读取采集文件…');
  try {
    const signature=new Uint8Array(await file.slice(0,4).arrayBuffer());
    if(signature[0]===0x50 && signature[1]===0x4b) {
      const {doc,reference}=await WebpageArchive.unpack(new Uint8Array(await file.arrayBuffer()));
      await importDoc(doc,document.querySelector('input[name=size]:checked').value === 'content',reference);
    } else {
      await importDoc(JSON.parse(await file.text()), document.querySelector('input[name=size]:checked').value === 'content');
    }
  }
  catch (error) { fail(error instanceof SyntaxError ? Error('文件内容不是有效的 JSON，请重新选择采集文件。') : error); }
};
function chooseInkPlacement(rgba, stride, sample, variants) {
  const reference = atob(sample.pixels);
  if (reference.length !== 3 * sample.width * sample.height) return 0;
  let best = 0, baseError = 0, bestError = Infinity, bestMismatch = Infinity;
  for (let variant = 0; variant < variants; variant++) {
    const {mismatch, error} = inkVariantMetrics(rgba, stride, sample, variant,
      reference, 0, sample.width);
    if (variant === 0) baseError = error;
    if (error <= baseError && (mismatch < bestMismatch || (mismatch === bestMismatch && error < bestError))) {
      best = variant;
      bestError = error;
      bestMismatch = mismatch;
    }
  }
  return best;
}

function inkVariantMetrics(rgba, stride, sample, variant, reference, from, until) {
  const left = variant % sample.columns * sample.width;
  const top = sample.top + Math.floor(variant / sample.columns) * sample.height;
  let mismatch = 0, error = 0;
  for (let y = 0; y < sample.height; y++) {
    let offset = ((top + y) * stride + left + from) * 4;
    let ref = (y * sample.width + from) * 3;
    for (let x = from; x < until; x++, offset += 4) {
      const delta = Math.abs(rgba[offset] - reference.charCodeAt(ref++)) +
        Math.abs(rgba[offset+1] - reference.charCodeAt(ref++)) +
        Math.abs(rgba[offset+2] - reference.charCodeAt(ref++));
      error += delta;
      if (delta) mismatch++;
    }
  }
  return {mismatch, error};
}

function blankInkColumn(rgba, stride, sample, variant, reference, x) {
  const left = variant % sample.columns * sample.width + x;
  const top = sample.top + Math.floor(variant / sample.columns) * sample.height;
  for (let y = 0; y < sample.height; y++) {
    const offset = ((top + y) * stride + left) * 4;
    const ref = (y * sample.width + x) * 3;
    for (let channel = 0; channel < 3; channel++) {
      if (reference.charCodeAt(ref + channel) !== sample.background[channel] ||
          rgba[offset + channel] !== sample.background[channel]) return false;
    }
  }
  return true;
}

function chooseCjkCharacters(rgba, stride, sample, placement) {
  const reference = atob(sample.pixels);
  if (reference.length !== 3 * sample.width * sample.height ||
      !Array.isArray(sample.offsets) || !sample.offsets[placement] ||
      sample.offsets[placement][1] !== 0 || !Number.isInteger(sample.charCount) ||
      sample.charCount < 2 || sample.charCount > 12 ||
      !Number.isFinite(sample.charStart) || !Number.isFinite(sample.charAdvance) ||
      !Array.isArray(sample.background) || sample.background.length !== 3) return null;
  const seams = [];
  for (let i = 1; i < sample.charCount; i++) {
    const ideal = sample.charStart + i * sample.charAdvance;
    const center = Math.round(ideal);
    let seam = -1;
    for (let x = center - 2; x <= center + 2; x++) {
      if (x <= 0 || x >= sample.width - 1 ||
          !blankInkColumn(rgba, stride, sample, placement, reference, x)) continue;
      if (seam < 0 || Math.abs(x - ideal) < Math.abs(seam - ideal)) seam = x;
    }
    if (seam < 0 || (seams.length && seam <= seams[seams.length-1])) return null;
    seams.push(seam);
  }
  const bounds = [0, ...seams.map(x => x + 1), sample.width];
  const choices = [];
  let improved = false;
  for (let i = 0; i < sample.charCount; i++) {
    const from = bounds[i], until = bounds[i+1];
    const baseline = inkVariantMetrics(rgba, stride, sample, placement, reference, from, until);
    let best = baseline, choice = placement;
    for (let variant = 0; variant < sample.offsets.length; variant++) {
      const offset = sample.offsets[variant];
      if (!offset || offset[1] !== 0 || Math.abs(offset[0]) > 1/8 ||
          (i > 0 && !blankInkColumn(rgba, stride, sample, variant, reference, seams[i-1])) ||
          (i < seams.length && !blankInkColumn(rgba, stride, sample, variant, reference, seams[i]))) continue;
      const value = inkVariantMetrics(rgba, stride, sample, variant, reference, from, until);
      if (value.mismatch > baseline.mismatch || value.error > baseline.error) continue;
      if (value.mismatch < best.mismatch || (value.mismatch === best.mismatch && value.error < best.error)) {
        best = value;
        choice = variant;
      }
    }
    if (choice !== placement) improved = true;
    choices.push(choice);
  }
  return improved ? choices : null;
}

async function scoreInkSheet(message) {
  const bitmap = await createImageBitmap(new Blob([message.png], {type:'image/png'}));
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d', {willReadFrequently:true});
    ctx.drawImage(bitmap, 0, 0);
    const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    return message.samples.map(sample => {
      if (sample.mode === 'metrics') {
        const reference = atob(sample.pixels);
        if (reference.length !== 3 * sample.width * sample.height) return null;
        return {metrics:Array.from({length:message.variants}, (_, variant) =>
          inkVariantMetrics(rgba, canvas.width, sample, variant, reference, 0, sample.width))};
      }
      const placement = chooseInkPlacement(rgba, canvas.width, sample, message.variants);
      if (sample.mode === 'placement-cjk') return {
        placement, chars:chooseCjkCharacters(rgba, canvas.width, sample, placement)
      };
      return placement;
    });
  } finally { bitmap.close(); }
}

window.addEventListener('message', async event => {
  if (!event.data || !event.data.pluginMessage) return;
  const message = event.data.pluginMessage;
  if (message.type === 'compare-ink') {
    let choices = null;
    try { choices = await scoreInkSheet(message); }
    catch (_) { choices = null; }
    send({type:'ink-result', id:message.id, choices});
    return;
  }
  if (!['error','done','progress'].includes(message.type)) return;
  feedback(message.message, message.type, message.details || []);
  if (message.type !== 'progress') setBusy(false);
});

let lastHeight = 0;
new ResizeObserver(() => {
  const height = Math.min(Math.ceil(document.body.getBoundingClientRect().height), Math.max(330, (screen.availHeight || 800) - 110));
  if (height > 0 && height !== lastHeight) {
    lastHeight = height;
    send({type:'resize', height});
  }
}).observe(document.body);
