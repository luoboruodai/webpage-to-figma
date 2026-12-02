async function prepareStateImage(doc, item, reference) {
  const {node, x, y, clip} = item;
  const layout = node.imageLayout;
  if (node.kind !== 'image' || !layout || node.displayAsset || !doc.assets[node.asset] ||
      !Array.isArray(layout.inset) || layout.inset.length !== 4 || !layout.inset.every(Number.isFinite)) return;

  const left = Math.floor(x), top = Math.floor(y);
  const width = Math.ceil(x + node.width) - left, height = Math.ceil(y + node.height) - top;
  if (!(width > 0 && height > 0 && width <= 4096 && height <= 4096)) return;
  const [paddingLeft, paddingTop, paddingRight, paddingBottom] = layout.inset;
  const boxWidth = node.width - paddingLeft - paddingRight;
  const boxHeight = node.height - paddingTop - paddingBottom;
  if (!(boxWidth > 0 && boxHeight > 0)) return;

  const image = new Image();
  image.src = doc.assets[node.asset];
  try { await image.decode(); } catch (_) { return; }
  if (!image.naturalWidth || !image.naturalHeight) return;
  const contain = Math.min(boxWidth / image.naturalWidth, boxHeight / image.naturalHeight);
  const scales = {contain, 'scale-down':Math.min(1, contain), none:1,
    cover:Math.max(boxWidth / image.naturalWidth, boxHeight / image.naturalHeight)};
  if (layout.fit !== 'fill' && !Object.hasOwn(scales, layout.fit)) return;
  const drawWidth = layout.fit === 'fill' ? boxWidth : image.naturalWidth * scales[layout.fit];
  const drawHeight = layout.fit === 'fill' ? boxHeight : image.naturalHeight * scales[layout.fit];

  function offset(value, free) {
    if (/^-?[\d.]+%$/.test(value)) return parseFloat(value) * free / 100;
    if (/^-?[\d.]+px$/.test(value)) return parseFloat(value);
    return {left:0, top:0, center:free / 2, right:free, bottom:free}[value];
  }
  const position = String(layout.position).trim().split(/\s+/);
  const dx = offset(position[0], boxWidth - drawWidth), dy = offset(position[1], boxHeight - drawHeight);
  if (position.length !== 2 || !Number.isFinite(dx) || !Number.isFinite(dy)) return;

  const tile = document.createElement('canvas');
  tile.width = width;
  tile.height = height;
  const out = tile.getContext('2d', {willReadFrequently:true});
  const innerLeft = x - left + paddingLeft, innerTop = y - top + paddingTop;
  out.beginPath();
  out.rect(innerLeft, innerTop, boxWidth, boxHeight);
  out.clip();
  out.imageSmoothingEnabled = layout.rendering !== 'pixelated';
  out.drawImage(image, innerLeft + dx, innerTop + dy, drawWidth, drawHeight);

  // Account for compositor rounding only where the independently scaled source agrees.
  const x0 = Math.max(0, Math.ceil(clip[0]), left), y0 = Math.max(0, Math.ceil(clip[1]), top);
  const x1 = Math.min(doc.viewport.width, Math.floor(clip[2]), left + width);
  const y1 = Math.min(doc.viewport.height, Math.floor(clip[3]), top + height);
  if (x1 > x0 && y1 > y0 && item.plain && (node.opacity == null || node.opacity === 1)) {
    const pixels = out.getImageData(x0 - left, y0 - top, x1 - x0, y1 - y0);
    const actual = reference.getImageData(x0, y0, x1 - x0, y1 - y0).data;
    const photo = layout.photo;
    const hasRegion = photo && Array.isArray(photo.bounds) && photo.bounds.length === 4 &&
      photo.bounds.every(Number.isFinite) && Array.isArray(photo.corners) &&
      photo.corners.every(corner => Array.isArray(corner) && corner.length === 4 && corner.every(Number.isFinite));
    const inPhoto = (x, y) => hasRegion && x >= photo.bounds[0] && y >= photo.bounds[1] &&
      x < photo.bounds[2] && y < photo.bounds[3] &&
      !photo.corners.some(([left,top,right,bottom]) => x >= left && x < right && y >= top && y < bottom);
    // Compare a small grid first. A changed or still-loading photo keeps its standalone source.
    let difference = 0, channels = 0;
    if (hasRegion) {
      for (let y = y0; y < y1; y += 4) for (let x = x0; x < x1; x += 4) {
        const i = ((y - y0) * (x1 - x0) + x - x0) * 4;
        if (!inPhoto(x,y) || pixels.data[i + 3] !== 255) continue;
        for (let c = 0; c < 3; c++) difference += Math.abs(actual[i + c] - pixels.data[i + c]);
        channels += 3;
      }
    }
    const useReference = channels >= 48 && difference / channels <= 8;
    for (let i = 0; i < actual.length; i += 4) {
      if (pixels.data[i + 3] !== 255) continue;
      const x = x0 + (i / 4) % (x1 - x0), y = y0 + Math.floor((i / 4) / (x1 - x0));
      if (!(useReference && inPhoto(x,y)) && (Math.abs(actual[i] - pixels.data[i]) > 2 ||
          Math.abs(actual[i + 1] - pixels.data[i + 1]) > 2 || Math.abs(actual[i + 2] - pixels.data[i + 2]) > 2)) continue;
      pixels.data[i] = actual[i];
      pixels.data[i + 1] = actual[i + 1];
      pixels.data[i + 2] = actual[i + 2];
    }
    out.putImageData(pixels, x0 - left, y0 - top);
  }
  let key = 'state-display-' + node.asset;
  while (Object.hasOwn(doc.assets, key)) key += '-';
  doc.assets[key] = tile.toDataURL('image/png');
  node.displayAsset = key;
  node.displayBox = {x:node.x + left - x, y:node.y + top - y, width, height};
}

function measuredSolid(value) {
  if (typeof value !== 'string') return null;
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/i.exec(value);
  if (!rgb || rgb[4] != null && +rgb[4] !== 1) return null;
  return rgb.slice(1,4).map(channel => Math.round(+channel));
}

function prepareNativeShadowSamples(nodes,pixels,width,height) {
  const painted=node=>node.kind!=='frame' || node.background || node.stroke || node.backgroundGradients || node.shadow || (node.shadows||[]).length;
  const encode=bytes=>{let binary='';for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));return btoa(binary)};
  let count=0,pixelWork=0,nodeWork=0;
  for(let index=0;index<nodes.length && count<8;index++) {
    const item=nodes[index],{node,x,y,clip,plain,backdrop}=item;
    const shadows=(node.shadows || (node.shadow?[node.shadow]:[])).filter(effect=>!effect.inset);
    if(!plain || node.kind!=='frame' || !measuredSolid(node.background) || !backdrop || !shadows.length || shadows.length>2 ||
      node.backgroundGradients || node.opacity!=null && node.opacity!==1 || !shadows.every(effect=>effect.blur>0 && effect.blur<=40))continue;
    const pad=Math.ceil(Math.max(...shadows.map(shadow=>shadow.blur*2+Math.abs(shadow.x)+Math.abs(shadow.y)+Math.abs(shadow.spread||0)+2)));
    const left=Math.max(0,Math.ceil(clip[0]),Math.floor(x-pad)),top=Math.max(0,Math.ceil(clip[1]),Math.floor(y-pad));
    const right=Math.min(width,Math.floor(clip[2]),Math.ceil(x+node.width+pad)),bottom=Math.min(height,Math.floor(clip[3]),Math.ceil(y+node.height+pad));
    const w=right-left,h=bottom-top,sourceNodes=item.end-index;
    if(w<16 || h<16 || w>2048 || h>768 || w*h>512*1024 || sourceNodes>128 ||
      pixelWork+w*h*13>4*1024*1024 || nodeWork+sourceNodes*13>2048)continue;
    const mask=new Uint8Array(w*h).fill(1);
    for(let otherIndex=0;otherIndex<nodes.length;otherIndex++) {
      if(otherIndex===index)continue;
      const other=nodes[otherIndex],n=other.node;
      if(n.visible===false || n.opacity===0 || !painted(n) || otherIndex<index && other.end>index)continue;
      const previousBackdrop=otherIndex<index && n.kind==='frame' && !n.stroke && !n.backgroundGradients && !n.shadow && !(n.shadows||[]).length && measuredSolid(n.background);
      if(previousBackdrop && previousBackdrop.every((value,c)=>value===backdrop[c]))continue;
      const effects=n.shadows || (n.shadow?[n.shadow]:[]);
      const margin=2+Math.max(0,...effects.filter(effect=>!effect.inset).map(effect=>(Number(effect.blur)||0)*2+Math.abs(Number(effect.x)||0)+Math.abs(Number(effect.y)||0)+Math.abs(Number(effect.spread)||0)));
      const x0=Math.max(left,Math.floor(other.x-margin),Math.ceil(other.clip[0])),y0=Math.max(top,Math.floor(other.y-margin),Math.ceil(other.clip[1]));
      const x1=Math.min(right,Math.ceil(other.x+n.width+margin),Math.floor(other.clip[2])),y1=Math.min(bottom,Math.ceil(other.y+n.height+margin),Math.floor(other.clip[3]));
      if(x1>x0 && y1>y0)for(let row=y0;row<y1;row++)mask.fill(0,(row-top)*w+x0-left,(row-top)*w+x1-left);
    }
    let measured=0,outer=0,backgroundProof=0;
    const rgb=new Uint8Array(w*h*3);
    for(let row=0;row<h;row++)for(let column=0;column<w;column++) {
      const i=row*w+column,offset=((row+top)*width+column+left)*4;
      for(let c=0;c<3;c++)rgb[i*3+c]=pixels[offset+c];
      if(!mask[i])continue;
      measured++;
      if(column+left<x || column+left>=x+node.width || row+top<y || row+top>=y+node.height)outer++;
      if((row===0 || column===0 || row===h-1 || column===w-1) && backdrop.every((value,c)=>value===pixels[offset+c]))backgroundProof++;
    }
    if(measured<128 || outer<64 || backgroundProof<16)continue;
    node.shapeSample={left,top,width:w,height:h,sourceNodes,background:backdrop,pixels:encode(rgb),mask:Array.from(mask,value=>value?'1':'0').join('')};
    pixelWork+=w*h*13;nodeWork+=sourceNodes*13;count++;
  }
}

function prepareNativeGeometry(nodes, reference, width, height) {
  const pixels = reference.getImageData(0,0,width,height).data;
  const same = (a,b) => a.every((value,index) => value === b[index]);
  const pixel = (x,y) => Array.from(pixels.slice((y*width+x)*4,(y*width+x)*4+3));
  function painted(item) {
    const node=item.node;
    return node.visible !== false && (node.opacity == null || node.opacity > 0) &&
      (node.kind !== 'frame' || node.background || node.stroke || node.backgroundGradients || node.shadow || (node.shadows||[]).length);
  }
  function blocks(item,x,y) {
    const node=item.node;
    const effects=node.shadows || (node.shadow ? [node.shadow] : []);
    const spread=Math.max(0,...effects.filter(effect=>!effect.inset).map(effect=>(Number(effect.blur)||0)*2+Math.abs(Number(effect.x)||0)+Math.abs(Number(effect.y)||0)+Math.abs(Number(effect.spread)||0)));
    return x >= Math.max(item.x-spread,item.clip[0]) && x < Math.min(item.x+node.width+spread,item.clip[2]) &&
      y >= Math.max(item.y-spread,item.clip[1]) && y < Math.min(item.y+node.height+spread,item.clip[3]);
  }
  prepareNativeShadowSamples(nodes,pixels,width,height);
  const claimed=new Set();
  for (let index=0;index<nodes.length;index++) {
    const item=nodes[index],{node,x,y,clip,plain}=item;
    const bg=measuredSolid(node.background);
    if (!plain || node.kind!=='frame' || !bg || node.stroke || node.backgroundGradients || node.shadow || (node.shadows||[]).length ||
        node.radius || (node.radii||[]).some(radius=>radius) || (node.opacity != null && node.opacity!==1) ||
        ![x,y,node.width,node.height].every(Number.isInteger) || node.width<12 || node.height<12 ||
        node.width>width || node.height>height || x+node.width<=0 || x>=width || y+node.height<=0 || y>=height) continue;
    const sides=[{vertical:false,fixed:y,first:x+2,last:x+node.width-2,inside:1},
      {vertical:true,fixed:x+node.width-1,first:y+2,last:y+node.height-2,inside:-1},
      {vertical:false,fixed:y+node.height-1,first:x+2,last:x+node.width-2,inside:-1},
      {vertical:true,fixed:x,first:y+2,last:y+node.height-2,inside:1}];
    const blockers=nodes.slice(index+1).filter(painted), widths=[0,0,0,0];
    let color=null;
    for (let side=0;side<4;side++) {
      const edge=sides[side],key=[edge.vertical,edge.fixed,edge.first,edge.last].join(',');
      if (claimed.has(key) || edge.last-edge.first<32) continue;
      let measured=null,count=0,valid=true;
      for (let along=edge.first;along<edge.last;along++) {
        const px=edge.vertical?edge.fixed:along,py=edge.vertical?along:edge.fixed;
        const ix=px+(edge.vertical?edge.inside:0),iy=py+(edge.vertical?0:edge.inside);
        if (px<clip[0] || px>=clip[2] || py<clip[1] || py>=clip[3] || px<0 || px>=width || py<0 || py>=height ||
            blockers.some(other=>blocks(other,px,py)||blocks(other,ix,iy))) continue;
        const outer=pixel(px,py),inner=pixel(ix,iy);
        if (!same(inner,bg) || same(outer,bg) || Math.max(...outer.map((value,c)=>Math.abs(value-bg[c])))>96 ||
            measured && !same(measured,outer)) {valid=false;break;}
        measured=outer;count++;
      }
      if (valid && count>=32 && count>=(edge.last-edge.first)*.6 && (!color || same(color,measured))) {
        color=measured;widths[side]=1;claimed.add(key);
      }
    }
    if (color && widths.some(Boolean)) {
      node.stroke='rgb('+color.join(', ')+')';node.strokeWidth=1;node.strokeWidths=widths;
    }
  }
}

function hasLaterPaint(nodes, start, left, top, right, bottom) {
  for (let i = start; i < nodes.length; i++) {
    const item = nodes[i], node = item.node;
    if (node.visible === false || node.opacity === 0 || node.kind === 'frame' &&
        !node.background && !node.stroke && !node.shadow && !node.shadows?.length && !node.backgroundGradients) continue;
    const effects = node.shadows || (node.shadow ? [node.shadow] : []);
    const margin = effects.reduce((pad, s) => Math.max(pad, Math.abs(s.x || 0) + Math.abs(s.y || 0) +
      2 * (s.blur || 0) + Math.abs(s.spread || 0)), 0);
    if (Math.max(left,item.x-margin,item.clip[0]) < Math.min(right,item.x+node.width+margin,item.clip[2]) &&
        Math.max(top,item.y-margin,item.clip[1]) < Math.min(bottom,item.y+node.height+margin,item.clip[3])) return true;
  }
  return false;
}

function sampleRgb(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(binary);
}

function preparePaintSamples(nodes, ctx, width, height) {
  let iconCount = 0, gradientArea = 0;
  for (let index = 0; index < nodes.length; index++) {
    const item = nodes[index], {node,backdrop,clip} = item;
    if (!item.plain || !backdrop || node.visible === false || node.opacity === 0 || node.shadow || node.shadows?.length) continue;
    const icon = node.kind === 'svg' && node.width <= 64 && node.height <= 64 && node.width >= 6 && node.height >= 6 &&
      iconCount < 40 && node.svg?.length < 24000 && !/<(?:text|image|filter|foreignObject)\b/i.test(node.svg);
    const gradient = node.kind === 'frame' && node.backgroundGradients?.length === 1 &&
      node.backgroundGradients[0].type === 'GRADIENT_LINEAR' && item.end-index <= 16 && !node.stroke;
    if (!icon && !gradient) continue;
    // Keep the 1x sampling sheet on the same eight-pixel grid as the exported viewport.
    const step = gradient ? 8 : 1;
    const left = Math.floor((item.x-1)/step)*step, top = Math.floor((item.y-1)/step)*step;
    const right = Math.ceil((item.x+node.width+1)/step)*step, bottom = Math.ceil((item.y+node.height+1)/step)*step;
    const w = right-left, h = bottom-top;
    if (!(w > 0 && h > 0 && left >= Math.max(0,clip[0]) && top >= Math.max(0,clip[1]) &&
          right <= Math.min(width,clip[2]) && bottom <= Math.min(height,clip[3]))) continue;
    if (gradient && (w > 1000 || h > 480 || gradientArea+w*h > 200000)) continue;
    if (hasLaterPaint(nodes,item.end,left,top,right,bottom)) continue;
    const rgba = ctx.getImageData(left,top,w,h).data, rgb = new Uint8Array(w*h*3);
    let ink = 0, solidRim = true;
    for (let i = 0; i < w*h && solidRim; i++) {
      const x = i%w, y = Math.floor(i/w), off = i*4;
      let painted = false;
      for (let c = 0; c < 3; c++) {
        rgb[i*3+c] = rgba[off+c];
        if (rgba[off+c] !== backdrop[c]) painted = true;
      }
      if (painted) {
        ink++;
        solidRim = x>0 && y>0 && x<w-1 && y<h-1;
      }
      if (rgba[off+3] !== 255) solidRim = false;
    }
    if (!solidRim || ink < 4) continue;
    node.paintSample = {left,top,width:w,height:h,background:backdrop,pixels:sampleRgb(rgb)};
    if (icon) iconCount++;
    else gradientArea += w*h;
  }
}

// Recover a reference for isolated text when a ZIP has only its viewport screenshot.
function prepareFlatTextSamples(nodes, context, width, height) {
  let pixelsUsed = 0, added = 0;
  for (const item of nodes) {
    const {node, clip, backdrop} = item;
    if (!item.plain || !backdrop || node.kind !== 'text' || node.textLines?.length !== 1 ||
        node.opacity != null && node.opacity !== 1 || node.shadow || node.shadows?.length) continue;
    const line = node.textLines[0], foreground = measuredSolid(node.color);
    if (line.inkSample || !foreground || !line.characters?.trim() || !Number.isFinite(line.baseline)) continue;
    const contrast = foreground.map((c, i) => c - backdrop[i]);
    const axis = contrast.reduce((best, c, i) => Math.abs(c) > Math.abs(contrast[best]) ? i : best, 0);
    if (Math.abs(contrast[axis]) < 24) continue;
    const left = Math.floor(item.x + line.x - node.x) - 3;
    const top = Math.floor(item.y + line.y - node.y) - 3;
    const right = Math.ceil(item.x + line.x - node.x + line.width) + 3;
    const bottom = Math.ceil(item.y + line.y - node.y + line.height) + 3;
    const w = right - left, h = bottom - top;
    if (!(w > 0 && h > 0 && w <= 640 && h <= 96 && left >= Math.max(0,clip[0]) &&
          top >= Math.max(0,clip[1]) && right <= Math.min(width,clip[2]) && bottom <= Math.min(height,clip[3])) ||
        w * h + pixelsUsed > 128 * 1024) continue;
    if (hasLaterPaint(nodes,item.end,left,top,right,bottom)) continue;
    const rgba = context.getImageData(left,top,w,h).data;
    const rgb = new Uint8Array(w * h * 3);
    let ink = 0, valid = true;
    for (let i = 0; i < w * h && valid; i++) {
      const off = i * 4, x = i % w, y = Math.floor(i / w);
      const coverage = (rgba[off+axis] - backdrop[axis]) / contrast[axis];
      const border = x === 0 || y === 0 || x === w-1 || y === h-1;
      valid = rgba[off+3] === 255 && coverage >= -0.01 && coverage <= 1.01;
      for (let c = 0; c < 3 && valid; c++) {
        const value = rgba[off+c];
        valid = border ? value === backdrop[c] : Math.abs(value - backdrop[c] - coverage * contrast[c]) <= 2;
        rgb[i*3+c] = value;
      }
      if (coverage > 0.45) ink++;
    }
    if (!valid || ink < 3) continue;
    line.inkSample = {left,top,width:w,height:h,background:backdrop,pixels:sampleRgb(rgb)};
    pixelsUsed += w*h;
    if (++added === 40) break;
  }
}

// Only a leaf photo owns these samples. All text and the editable source image stay in their original layers.
async function prepareMediaCorners(doc, referenceBytes) {
  if (!referenceBytes) return;
  const bitmap = await createImageBitmap(new Blob([referenceBytes], {type:'image/png'}));
  const {width,height} = doc.viewport;
  const scale = bitmap.width / width;
  if (!Number.isFinite(scale) || scale <= 0 || Math.abs(bitmap.height - height*scale) > 1) {
    bitmap.close();
    return;
  }
  const surface = document.createElement('canvas');
  surface.width = width;
  surface.height = height;
  const ctx = surface.getContext('2d',{willReadFrequently:true});
  ctx.drawImage(bitmap,0,0,width,height);
  bitmap.close();
  const scroll = doc.captureState && doc.captureState.scroll || doc.viewport.scroll || {};
  const startX = scroll.x || 0, startY = scroll.y || 0;
  const nodes = [];
  function visit(node,x,y,clip,plain,backdrop) {
    x += node.x || 0; y += node.y || 0;
    const right=x+node.width, bottom=y+node.height;
    const entry={node,x,y,clip,plain,backdrop,end:0};
    nodes.push(entry);
    if (node.clip || node.scroll) clip=[Math.max(clip[0],x),Math.max(clip[1],y),Math.min(clip[2],right),Math.min(clip[3],bottom)];
    const simple=plain && (node.opacity == null || node.opacity===1) && !node.shadow && !(node.shadows||[]).length;
    const nextBackdrop=node.backgroundGradients ? null : node.background ? measuredSolid(node.background) : backdrop;
    for (const child of node.children || []) visit(child,x,y,clip,simple,nextBackdrop);
    entry.end=nodes.length;
  }
  visit(doc.root,-startX,-startY,[0,0,width,height],true,null);
  prepareNativeGeometry(nodes,ctx,width,height);
  if (scale === 1) {
    prepareFlatTextSamples(nodes,ctx,width,height);
    preparePaintSamples(nodes,ctx,width,height);
  }
  if (doc.captureState) for (const item of nodes) await prepareStateImage(doc,item,ctx);
  let next=0;
  for (const item of nodes) {
    const {node,x,y,clip,end,plain}=item;
    if (!plain || !node.clip || !node.imagePaddingClip || !node.borderUniformColor ||
        !Array.isArray(node.radii) || node.radii.length!==4 || node.children.length!==1 ||
        node.children[0].kind!=='image' || !doc.assets[node.children[0].asset] ||
        (node.opacity!=null && node.opacity!==1) || node.shadow || (node.shadows||[]).length) continue;
    if (x+node.width<=0 || x>=width || y+node.height<=0 || y>=height) continue;
    const patches=[];
    for (let corner=0;corner<4;corner++) {
      const r=node.radii[corner];
      if (!(r>1) || r>Math.min(node.width,node.height)/2 || node.strokeWidth>r) continue;
      const left=corner===0 || corner===3, top=corner<2;
      const cx=left?x+r:x+node.width-r, cy=top?y+r:y+node.height-r;
      const x0=Math.max(Math.floor(left?x:cx),Math.ceil(clip[0]));
      const y0=Math.max(Math.floor(top?y:cy),Math.ceil(clip[1]));
      const x1=Math.min(Math.ceil(left?cx:x+node.width),Math.floor(clip[2]));
      const y1=Math.min(Math.ceil(top?cy:y+node.height),Math.floor(clip[3]));
      if (x1<=x0 || y1<=y0) continue;
      // Skip any corner that another painted element could cover in this capture.
      const covered=nodes.slice(end).some(e=>{
        const n=e.node;
        if(n.kind==='frame' && !n.background && !n.stroke && !n.shadow && !(n.shadows||[]).length) return false;
        return Math.max(x0,e.x,e.clip[0])<Math.min(x1,e.x+n.width,e.clip[2]) &&
          Math.max(y0,e.y,e.clip[1])<Math.min(y1,e.y+n.height,e.clip[3]);
      });
      if(covered) continue;
      const w=x1-x0,h=y1-y0, data=ctx.getImageData(x0,y0,w,h);
      const band=Math.min(r,Math.ceil(node.strokeWidth || 0)+3);
      let count=0;
      for(let j=0;j<h;j++) for(let i=0;i<w;i++) {
        const distance=Math.hypot(x0+i+0.5-cx,y0+j+0.5-cy);
        if(distance<r-band || distance>r+2) data.data[(j*w+i)*4+3]=0;
        else count++;
      }
      if(!count) continue;
      const tile=document.createElement('canvas');
      tile.width=w;tile.height=h;
      tile.getContext('2d').putImageData(data,0,0);
      let key;
      do {key='browser-corner-'+(++next);} while(Object.hasOwn(doc.assets,key));
      doc.assets[key]=tile.toDataURL('image/png');
      patches.push({asset:key,x:x0-x,y:y0-y,width:w,height:h,corner});
    }
    if(patches.length) node.captureCorners=patches;
  }
}
