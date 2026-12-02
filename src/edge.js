var inkEdgeOffsets = [
  [0, 0], [1/8, 0], [-1/8, 0], [0, 1/8], [0, -1/8],
  [1/4, 0], [-1/4, 0], [0, 1/4], [0, -1/4],
  [1/8, 0], [-1/8, 0], [0, 1/8], [0, -1/8]
];
var firstOuterInkEdge = 9;

function applyInkEdge(node, variant) {
  if (!variant) return;
  var fill = node.fills[0], shift = inkEdgeOffsets[variant];
  // Apply the CSS alpha once, after the glyph and its fractional edge are composited.
  node.opacity *= fill.opacity == null ? 1 : fill.opacity;
  node.fills = [Object.assign({}, fill, {opacity:1})];
  node.effects = [{
    type:'DROP_SHADOW', visible:true, blendMode:'NORMAL',
    showShadowBehindNode:variant < firstOuterInkEdge,
    offset:{x:shift[0], y:shift[1]}, radius:0, spread:0,
    color:{r:fill.color.r, g:fill.color.g, b:fill.color.b,
      a:variant < firstOuterInkEdge ? 1/8 : 1/4}
  }];
}

async function calibrateInkEdges(root, lines, score) {
  var eligible = lines.filter(function (line) {
    var n = line.node, s = line.sample, fills = n.fills, b = n.absoluteRenderBounds;
    if (!b || n.effects.length || n.strokes.length || !Array.isArray(fills) || fills.length !== 1 ||
        fills[0].type !== 'SOLID' || fills[0].visible === false ||
        (fills[0].blendMode && fills[0].blendMode !== 'NORMAL')) return false;
    var x = b.x - root.x - s.left, y = b.y - root.y - s.top;
    return x >= 1/4 && y >= 1/4 &&
      x + b.width <= s.width - 1/4 && y + b.height <= s.height - 1/4;
  }).map(function (line) {
    return {node:line.node, sample:line.sample, scoreContext:{mode:'metrics'}};
  });
  await measureInkVariants(root, eligible, inkEdgeOffsets.length, score,
    function (copy, line, variant) { applyInkEdge(copy, variant); },
    function (line, result) {
      var scores = result && result.metrics;
      if (!Array.isArray(scores) || scores.length !== inkEdgeOffsets.length) return;
      var best = 0;
      for (var i = 1; i < scores.length; i++) {
        var s = scores[i];
        if (!s || !Number.isFinite(s.mismatch) || !Number.isFinite(s.error)) continue;
        if (i < firstOuterInkEdge) {
          if (s.mismatch < scores[0].mismatch && s.error <= scores[0].error &&
              (s.mismatch < scores[best].mismatch ||
                (s.mismatch === scores[best].mismatch && s.error < scores[best].error))) best = i;
        } else if (s.error <= scores[0].error && s.error <= scores[best].error &&
            (s.mismatch < scores[best].mismatch ||
              (s.mismatch === scores[best].mismatch && s.error < scores[best].error))) best = i;
      }
      if (best) applyInkEdge(line.node, best);
    });
}

var innerInkOffsets = [
  [1/8,0],[-1/8,0],[0,1/8],[0,-1/8],
  [1/4,0],[-1/4,0],[0,1/4],[0,-1/4],
  [1/2,0],[-1/2,0],[0,1/2],[0,-1/2],
  [1,0],[-1,0],[0,1],[0,-1]
];
var innerInkVariantCount = innerInkOffsets.length + 3;
var firstGlyphInkVariant = innerInkVariantCount;
var inkCandidateCount = firstGlyphInkVariant + 6;

function knownInkOuterEffect(effect, fill) {
  if (!effect || effect.type !== 'DROP_SHADOW' || effect.visible === false ||
      effect.blendMode !== 'NORMAL' || effect.radius !== 0 || effect.spread !== 0 ||
      !effect.offset || !effect.color || !fill.color) return false;
  var outside = effect.showShadowBehindNode === false;
  var alpha = outside ? 1/4 : 1/8;
  if ((effect.showShadowBehindNode !== true && !outside) || effect.color.a !== alpha ||
      effect.color.r !== fill.color.r || effect.color.g !== fill.color.g ||
      effect.color.b !== fill.color.b) return false;
  var end = outside ? inkEdgeOffsets.length : firstOuterInkEdge;
  for (var i = outside ? firstOuterInkEdge : 1; i < end; i++) {
    if (effect.offset.x === inkEdgeOffsets[i][0] && effect.offset.y === inkEdgeOffsets[i][1]) return true;
  }
  return false;
}

function innerInkEligible(root, line) {
  var n = line.node, spec = line.spec;
  if (!spec || !Number.isFinite(spec.fontSize) || spec.fontSize < 10 || spec.fontSize > 18 ||
      !n || n.type !== 'TEXT' || typeof n.characters !== 'string' || !n.characters || /[\r\n]/.test(n.characters) ||
      !Array.isArray(n.fills) || n.fills.length !== 1 || !Array.isArray(n.effects) ||
      n.strokes.length || !n.absoluteTransform || !canMeasureInk(n,root,line.sample)) return false;
  var fill = n.fills[0], transform = n.absoluteTransform;
  if (fill.type !== 'SOLID' || fill.visible === false ||
      fill.blendMode && fill.blendMode !== 'NORMAL' ||
      !Array.isArray(transform) || !Array.isArray(transform[0]) || !Array.isArray(transform[1]) ||
      ![transform[0][0],transform[0][1],transform[1][0],transform[1][1]].every(Number.isFinite) ||
      Math.abs(transform[0][0]-1) > 1e-6 || Math.abs(transform[0][1]) > 1e-6 ||
      Math.abs(transform[1][0]) > 1e-6 || Math.abs(transform[1][1]-1) > 1e-6 ||
      n.effects.length > 1 || n.effects.length === 1 && !knownInkOuterEffect(n.effects[0],fill)) return false;
  return true;
}

function applyInnerInkEdge(node, sample, variant) {
  if (!variant || variant > innerInkOffsets.length) return;
  var offset = innerInkOffsets[variant-1];
  var alpha = variant <= 8 ? 1/4 : 1/8;
  node.effects = node.effects.concat([{
    type:'INNER_SHADOW', visible:true, blendMode:'NORMAL',
    offset:{x:offset[0],y:offset[1]}, radius:0, spread:0,
    color:{r:sample.background[0]/255,g:sample.background[1]/255,
      b:sample.background[2]/255,a:alpha}
  }]);
}

function applyOuterInkAlpha(node, variant) {
  if (variant < innerInkVariantCount-2 || !node.effects.length) return;
  var effect = node.effects[0];
  var factor = variant === innerInkVariantCount-2 ? 9/8 : 5/4;
  node.effects = [Object.assign({}, effect, {
    color:Object.assign({}, effect.color, {a:effect.color.a*factor})
  })];
}

function firstLastInkEligible(root, line) {
  var node = line.node;
  if (!cjkInkContext(line,root) || typeof node.getRangeLetterSpacing !== 'function' ||
      !node.fontName || typeof node.fontName.family !== 'string') return false;
  try {
    for (var i = 0; i < node.characters.length; i++) {
      var spacing = node.getRangeLetterSpacing(i,i+1);
      if (!spacing || spacing.value !== 0) return false;
    }
  } catch (_) { return false; }
  return true;
}

function applyFirstLastInk(node, variant) {
  var delta = (variant-firstGlyphInkVariant)%2 ? 1/16 : -1/16;
  var last = node.characters.length-1;
  var choice = variant-firstGlyphInkVariant;
  if (choice >= 4) {
    if (node.paragraphIndent !== 0) return false;
    node.paragraphIndent = delta;
    if (node.paragraphIndent !== delta) return false;
  } else if (choice < 2) node.x += delta;
  var leading = choice < 2 || choice >= 4;
  node.setRangeLetterSpacing(leading ? 0 : last-1, leading ? 1 : last,
    {unit:'PIXELS',value:leading ? -delta : delta});
  node.setRangeLetterSpacing(last,last+1,{unit:'PIXELS',value:leading ? delta : -delta});
  return true;
}

function validFirstLastInk(copy, original, initialX) {
  // Figma clips the sampling sheet outside the artboard, so its render bounds can be null.
  return copy.width === original.width && copy.height === original.height &&
    Math.abs(copy.x-initialX) <= 1/16;
}

async function calibrateInnerInkEdges(root, lines, score) {
  var eligible = lines.filter(function (line) { return innerInkEligible(root,line); })
    .map(function (line) { return {node:line.node,sample:line.sample,spec:line.spec,
      glyphEligible:firstLastInkEligible(root,line),invalidGlyph:{},scoreContext:{mode:'metrics'}}; });
  if (!eligible.length) return;
  await measureInkVariants(root,eligible,inkCandidateCount,score,
    function (copy,line,variant) {
      if (variant <= innerInkOffsets.length) applyInnerInkEdge(copy,line.sample,variant);
      else if (variant < firstGlyphInkVariant) applyOuterInkAlpha(copy,variant);
      else {
        if (!line.glyphEligible) { line.invalidGlyph[variant] = true; return; }
        var initialX = copy.x;
        try {
          if (!applyFirstLastInk(copy,variant) || !validFirstLastInk(copy,line.node,initialX)) line.invalidGlyph[variant] = true;
        } catch (_) { line.invalidGlyph[variant] = true; }
        if (line.invalidGlyph[variant]) copy.visible = false;
      }
    },
    function (line,result) {
      var metrics = result && result.metrics;
      if (!Array.isArray(metrics) || metrics.length !== inkCandidateCount) return;
      var base = metrics[0], best = 0;
      if (!base || !Number.isFinite(base.mismatch) || !Number.isFinite(base.error)) return;
      for (var i = 1; i < metrics.length; i++) {
        if (i >= firstGlyphInkVariant && (!line.glyphEligible || line.invalidGlyph[i]) ||
            i > innerInkOffsets.length && i < firstGlyphInkVariant && !line.node.effects.length) continue;
        var value = metrics[i];
        if (!value || !Number.isFinite(value.mismatch) || !Number.isFinite(value.error) ||
            value.mismatch >= base.mismatch || value.error > base.error) continue;
        if (!best || value.mismatch < metrics[best].mismatch ||
            value.mismatch === metrics[best].mismatch && value.error < metrics[best].error) best = i;
      }
      if (best <= innerInkOffsets.length) applyInnerInkEdge(line.node,line.sample,best);
      else if (best < firstGlyphInkVariant) applyOuterInkAlpha(line.node,best);
      else applyFirstLastInk(line.node,best);
    });
}

var nativeShadowVariants = [
  [1,1],[.8,1],[.9,1],[1.1,1],[1.2,1],
  [1,.8],[1,.9],[1,1.1],[1,1.2],
  [.9,.9],[.9,1.1],[1.1,.9],[1.1,1.1]
];

function applyNativeShadowVariant(node, wrapped, variant) {
  var factor=nativeShadowVariants[variant];
  if (!variant || !factor) return;
  if (wrapped) {
    var layers=node.children.slice(0,-1);
    if (!layers.length || !layers.every(function(layer) {
      var shape=layer.children[0];
      return shape && Array.isArray(shape.effects) && shape.effects.length===1 && shape.effects[0].type==='DROP_SHADOW';
    })) return;
    for (var layer of layers) {
      var shape=layer.children[0];
      layer.opacity=Math.min(1,layer.opacity*factor[1]);
      shape.effects=[Object.assign({},shape.effects[0],{radius:shape.effects[0].radius*factor[0]})];
    }
  } else {
    node.effects=node.effects.map(function (effect) {
      return effect.type==='DROP_SHADOW' ? Object.assign({},effect,{radius:effect.radius*factor[0],
        color:Object.assign({},effect.color,{a:Math.min(1,effect.color.a*factor[1])})}) : effect;
    });
  }
}

async function calibrateNativeShadows(root, shapes, score) {
  if (!shapes.length) return;
  await measureInkVariants(root,shapes,nativeShadowVariants.length,score,
    function(copy,line,variant) { applyNativeShadowVariant(copy,line.wrapped,variant); },
    function(line,result) {
      var values=result && result.metrics;
      if (!Array.isArray(values) || values.length!==nativeShadowVariants.length) return;
      var base=values[0],best=0;
      if (!base || !Number.isFinite(base.mismatch) || !Number.isFinite(base.error)) return;
      for (var i=1;i<values.length;i++) {
        var value=values[i];
        if (!value || !Number.isFinite(value.mismatch) || !Number.isFinite(value.error) ||
            value.mismatch>=base.mismatch || value.error>base.error) continue;
        if (!best || value.mismatch<values[best].mismatch ||
            value.mismatch===values[best].mismatch && value.error<values[best].error) best=i;
      }
      if (best) applyNativeShadowVariant(line.node,line.wrapped,best);
    });
}

var fineInkVariants = [
  {x:0,y:0},{x:-1/32,y:0},{x:1/32,y:0},{x:0,y:-1/32},{x:0,y:1/32},
  {x:-3/32,y:0},{x:3/32,y:0},{x:0,y:-3/32},{x:0,y:3/32},
  {x:-1/32,y:-1/32},{x:1/32,y:-1/32},{x:-1/32,y:1/32},{x:1/32,y:1/32},
  {alpha:-2/255},{alpha:-1/255},{alpha:1/255},{alpha:2/255},
  {color:-1/255},{color:1/255},
  {stroke:1/8,opacity:1/4},{stroke:1/8,opacity:1/2},{stroke:1/8,opacity:1},
  {stroke:1/4,opacity:1/2},{stroke:1/4,opacity:1},{stroke:1/2,opacity:1/2}
];

function applyFineInkVariant(node, variant) {
  var change=fineInkVariants[variant];
  if (!variant || !change) return;
  if (change.stroke) {
    var paint=node.fills[0];
    node.strokeAlign='CENTER';
    node.strokeWeight=change.stroke;
    node.strokes=[Object.assign({},paint,{opacity:(paint.opacity == null ? 1 : paint.opacity)*change.opacity})];
  } else if (change.alpha) node.opacity=Math.max(0,Math.min(1,node.opacity+change.alpha));
  else if (change.color) {
    var fill=node.fills[0],old=fill.color;
    var color={r:Math.max(0,Math.min(1,old.r+change.color)),g:Math.max(0,Math.min(1,old.g+change.color)),b:Math.max(0,Math.min(1,old.b+change.color))};
    node.fills=[Object.assign({},fill,{color:color})];
    node.effects=node.effects.map(function(effect) {
      if (effect.type!=='DROP_SHADOW' || !effect.color || effect.color.r!==old.r || effect.color.g!==old.g || effect.color.b!==old.b) return effect;
      return Object.assign({},effect,{color:Object.assign({},effect.color,color)});
    });
  } else {node.x+=change.x;node.y+=change.y;}
}

async function calibrateFineTextInk(root, lines, score) {
  var pixelWork=0;
  var eligible=lines.filter(function(line) {
    var node=line.node;
    var valid=node && node.type==='TEXT' && node.strokes.length===0 && Array.isArray(node.fills) && node.fills.length===1 &&
      node.fills[0].type==='SOLID' && node.fills[0].visible!==false && Array.isArray(node.effects) && canMeasureInk(node,root,line.sample);
    var work=valid ? line.sample.width*line.sample.height*fineInkVariants.length : 0;
    if (!valid || pixelWork+work>4*1024*1024) return false;
    pixelWork+=work;return true;
  }).map(function(line){return {node:line.node,sample:line.sample,scoreContext:{mode:'metrics'}};});
  await measureInkVariants(root,eligible,fineInkVariants.length,score,
    function(copy,line,variant){applyFineInkVariant(copy,variant);},
    function(line,result) {
      var metrics=result && result.metrics;
      if (!Array.isArray(metrics) || metrics.length!==fineInkVariants.length) return;
      var base=metrics[0],best=0;
      if (!base || !Number.isFinite(base.mismatch) || !Number.isFinite(base.error)) return;
      for(var i=1;i<metrics.length;i++) {
        var value=metrics[i];
        if (!value || !Number.isFinite(value.mismatch) || !Number.isFinite(value.error) ||
            value.mismatch>=base.mismatch || value.error>base.error) continue;
        if (!best || value.mismatch<metrics[best].mismatch || value.mismatch===metrics[best].mismatch && value.error<metrics[best].error) best=i;
      }
      if(best)applyFineInkVariant(line.node,best);
    });
}

var iconOffsets = [
  [0,0],[-.125,0],[.125,0],[0,-.125],[0,.125],[-.25,0],[.25,0],[0,-.25],[0,.25],
  [-.5,0],[.5,0],[0,-.5],[0,.5],[-.25,-.25],[-.25,.25],[.25,-.25],[.25,.25]
];
var nativeGradientSteps = [0,.125,-.125,.25,-.25,.375,-.375,.5,-.5];

function adjustGradient(node, variant) {
  if (!variant) return;
  var step = nativeGradientSteps[variant] / 255;
  function adjust(value) { return Math.min(1, Math.max(0,value+step)); }
  node.fills = node.fills.map(function(paint) {
    if (paint.type !== 'GRADIENT_LINEAR') return paint;
    return Object.assign({},paint,{gradientStops:paint.gradientStops.map(function(stop) {
      var c = stop.color;
      return Object.assign({},stop,{color:{r:adjust(c.r),g:adjust(c.g),b:adjust(c.b),a:c.a}});
    })});
  });
}

function acceptMeasuredPaint(item,result,variants,apply) {
  var values = result && result.metrics;
  if (!Array.isArray(values) || values.length !== variants || !values[0]) return;
  var best = 0, base = values[0];
  for (var i=1; i<values.length; i++) {
    var m=values[i];
    if (m && m.error <= base.error && m.mismatch < base.mismatch &&
        (m.mismatch < values[best].mismatch || m.mismatch === values[best].mismatch && m.error < values[best].error)) best = i;
  }
  if (best) apply(item.node,item,best);
}
async function calibratePaint(root, items, score, gradient) {
  if (!items.length) return;
  function apply(node, item, index) {
    if (gradient) adjustGradient(node,index);
    else { node.x += iconOffsets[index][0]; node.y += iconOffsets[index][1]; }
  }
  var variants = gradient ? nativeGradientSteps.length : iconOffsets.length;
  await measureInkVariants(root,items,variants,score,apply,function(item,result) {
    acceptMeasuredPaint(item,result,variants,apply);
  });
}

var shadowRefinements = [
  [0,0,0,0],[.5,0,0,0],[-.5,0,0,0],[1,0,0,0],[-1,0,0,0],
  [0,.25,0,0],[0,-.25,0,0],[0,.5,0,0],[0,-.5,0,0],
  [0,0,1/255,0],[0,0,-1/255,0],[0,0,0,.25],[0,0,0,-.25]
];
function refineShadow(copy,line,index) {
  if (!index) return;
  var delta=shadowRefinements[index];
  function adjust(effect,wrapped) {
    if (effect.type!=='DROP_SHADOW') return effect;
    var result=Object.assign({},effect,{
      radius:Math.max(0,effect.radius+delta[0]),spread:effect.spread+delta[3],
      offset:{x:effect.offset.x,y:effect.offset.y+delta[1]}
    });
    if (!wrapped) result.color=Object.assign({},effect.color,{a:Math.max(0,Math.min(1,effect.color.a+delta[2]))});
    return result;
  }
  if (line.wrapped) {
    for (var layer of copy.children.slice(0,-1)) {
      var shape=layer.children[0];
      shape.effects=shape.effects.map(function(e){return adjust(e,true);});
      layer.opacity=Math.max(0,Math.min(1,layer.opacity+delta[2]));
    }
  } else copy.effects=copy.effects.map(function(e){return adjust(e,false);});
}
