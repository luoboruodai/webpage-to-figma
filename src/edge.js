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
