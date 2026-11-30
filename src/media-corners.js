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
  function visit(node,x,y,clip,plain) {
    x += node.x || 0; y += node.y || 0;
    const right=x+node.width, bottom=y+node.height;
    const entry={node,x,y,clip,plain,end:0};
    nodes.push(entry);
    if (node.clip || node.scroll) clip=[Math.max(clip[0],x),Math.max(clip[1],y),Math.min(clip[2],right),Math.min(clip[3],bottom)];
    const simple=plain && (node.opacity == null || node.opacity===1) && !node.shadow && !(node.shadows||[]).length;
    for (const child of node.children || []) visit(child,x,y,clip,simple);
    entry.end=nodes.length;
  }
  visit(doc.root,-startX,-startY,[0,0,width,height],true);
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
