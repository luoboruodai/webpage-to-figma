function alignTextInk(node, spec) {
  if (!Number.isFinite(spec.inkAscent) || !Number.isFinite(spec.inkDescent)) return;
  var ink = node.absoluteRenderBounds;
  var bounds = node.absoluteBoundingBox;
  var height = spec.inkAscent + spec.inkDescent;
  if (!bounds || !ink || height <= 0 || Math.abs(ink.height - height) > 1/16) return;
  var actualTop = node.y + ink.y - bounds.y;
  var shift = spec.baseline - spec.inkAscent - actualTop;
  // Sub-eighth-pixel changes destabilize small hinted glyphs in the 1× export.
  if (Math.abs(shift) >= 1/8 && Math.abs(shift) <= 1) node.y += shift;
}

async function importWebCapture(doc, resolveFont, progress, fitContent, scoreInk) {
  if (!doc || doc.format !== 'web-to-figma' || doc.version !== 1 || !doc.root || !doc.assets) {
    throw new Error('Unsupported web capture document');
  }
  if (typeof resolveFont !== 'function') throw new Error('resolveFont is required');
  var warnings = Array.isArray(doc.warnings) ? doc.warnings.slice() : [];
  var root = null;
  var created = [];
  var count = 0;
  var imageHashes = Object.create(null);
  var loadedFonts = new Set();
  var baselineCache = new Map();
  var sampledLines = [];
  var sampledShapes = [];
  var icons = [], gradients = [];
  var gradientSamplePixels = 0, sampledVectorNodes = 0;
  var savedScroll = doc.captureState && doc.captureState.scroll || doc.viewport && doc.viewport.scroll || {};
  var inCaptureCoordinates = !fitContent || (!number(savedScroll.x,0) && !number(savedScroll.y,0));
  var shadowPixelWork = 0, shadowNodeWork = 0;

  function number(value, fallback) {
    var n = Number(value);
    return isFinite(n) ? n : fallback;
  }
  function size(node) {
    return { width: Math.max(1, number(node.width, 1)), height: Math.max(1, number(node.height, 1)) };
  }
  function color(value) {
    if (typeof value !== 'string') return null;
    var v = value.trim().toLowerCase();
    if (v === 'transparent' || v === 'none') return null;
    var m = /^#([0-9a-f]{3,8})$/i.exec(v);
    var r, g, b, a = 1;
    if (m) {
      var h = m[1];
      if (h.length === 3 || h.length === 4) {
        r = parseInt(h[0] + h[0], 16); g = parseInt(h[1] + h[1], 16); b = parseInt(h[2] + h[2], 16);
        if (h.length === 4) a = parseInt(h[3] + h[3], 16) / 255;
      } else if (h.length === 6 || h.length === 8) {
        r = parseInt(h.slice(0, 2), 16); g = parseInt(h.slice(2, 4), 16); b = parseInt(h.slice(4, 6), 16);
        if (h.length === 8) a = parseInt(h.slice(6, 8), 16) / 255;
      } else return null;
    } else {
      m = /^rgba?\(\s*([\d.]+)(?:\s*,\s*|\s+)([\d.]+)(?:\s*,\s*|\s+)([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/.exec(v);
      if (!m) return null;
      r = +m[1]; g = +m[2]; b = +m[3]; if (m[4] != null) a = +m[4];
    }
    return { r: Math.min(1, Math.max(0, r / 255)), g: Math.min(1, Math.max(0, g / 255)), b: Math.min(1, Math.max(0, b / 255)), a: Math.round(255 * Math.min(1, Math.max(0, a))) / 255 };
  }
  function paint(value) {
    var c = color(value);
    return c ? [{ type: 'SOLID', color: { r: c.r, g: c.g, b: c.b }, opacity: c.a }] : [];
  }
  function solidBackgroundPaint(spec) {
    var fills = paint(spec.background), src = fills[0], sample = spec.backgroundSample;
    if (!src || !sample || src.opacity <= 0 || src.opacity >= 1) return fills;
    if (![sample.backdrop, sample.composite].every(function (rgb) {
      return Array.isArray(rgb) && rgb.length === 3 &&
        rgb.every(function (v) { return Number.isInteger(v) && v >= 0 && v <= 255; });
    })) return fills;
    var a = Math.round(src.opacity * 255), keys = ['r', 'g', 'b'], display = {};
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i], colorByte = Math.round(src.color[key] * 255);
      var under = sample.backdrop[i] * (255 - a), target = sample.composite[i];
      var premultiplied = Math.round(colorByte * a / 255);
      if (premultiplied + Math.round(under / 255) !== target) return fills;
      // The closest source byte whose blend rounds to the measured display channel.
      var low = Math.ceil(((target - 0.5) * 255 - under) / a);
      var high = Math.floor(((target + 0.5) * 255 - under) / a);
      var value = Math.max(low, Math.min(high, colorByte));
      if (value < 0 || value > 255 || Math.round(value * a / 255) !== premultiplied) return fills;
      display[key] = value / 255;
    }
    if (keys.every(function (key) { return display[key] === src.color[key]; })) return fills;
    return [Object.assign({}, src, {color:display}), Object.assign({}, src, {visible:false})];
  }
  function backgroundPaint(spec) {
    var fills = solidBackgroundPaint(spec);
    if (!Array.isArray(spec.backgroundGradients)) return fills;
    var gradients = spec.backgroundGradients.map(function (fill) {
      if (!fill || !['GRADIENT_LINEAR', 'GRADIENT_RADIAL'].includes(fill.type) ||
          !Array.isArray(fill.gradientTransform) || fill.gradientTransform.length !== 2 ||
          !fill.gradientTransform.every(function (row) { return Array.isArray(row) && row.length === 3 && row.every(Number.isFinite); }) ||
          !Array.isArray(fill.gradientStops) || fill.gradientStops.length < 2) throw Error('Invalid gradient background');
      var last = -Infinity;
      for (var stop of fill.gradientStops) {
        if (!Number.isFinite(stop.position) || stop.position < last || stop.position < 0 || stop.position > 1 ||
            !stop.color || !['r','g','b','a'].every(function (channel) {
              return Number.isFinite(stop.color[channel]) && stop.color[channel] >= 0 && stop.color[channel] <= 1;
            })) throw Error('Invalid gradient stop');
        last = stop.position;
      }
      return {type:fill.type, gradientTransform:fill.gradientTransform, gradientStops:fill.gradientStops};
    });
    return fills.concat(gradients.reverse());
  }
  function bytesFor(value) {
    if (value instanceof Uint8Array) return value;
    if (!Array.isArray(value) && typeof value !== 'string') throw new Error('Invalid image asset');
    if (Array.isArray(value)) return new Uint8Array(value);
    var m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(value);
    if (!m) throw new Error('Image asset must be a PNG data URL');
    var alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    var input = m[1], output = [], buffer = 0, bits = 0, i, digit;
    for (i = 0; i < input.length; i++) {
      if (input[i] === '=') break;
      digit = alphabet.indexOf(input[i]);
      if (digit < 0) throw new Error('Invalid PNG base64');
      buffer = (buffer << 6) | digit; bits += 6;
      if (bits >= 8) { bits -= 8; output.push((buffer >> bits) & 255); }
    }
    return new Uint8Array(output);
  }
  function imageFill(key, mode) {
    if (!imageHashes[key]) imageHashes[key] = figma.createImage(bytesFor(doc.assets[key])).hash;
    return { type: 'IMAGE', imageHash: imageHashes[key], scaleMode: mode };
  }
  function applyCommon(node, spec) {
    node.name = String(spec.name || spec.kind);
    var sz = size(spec);
    node.resize(sz.width, sz.height);
    node.x = number(spec.x, 0);
    node.y = number(spec.y, 0);
    if (spec.opacity != null) node.opacity = Math.min(1, Math.max(0, number(spec.opacity, 1)));
    if (spec.visible === false) node.visible = false;
    if ('cornerRadius' in node && spec.radius != null) node.cornerRadius = Math.max(0, number(spec.radius, 0));
    if ('topLeftRadius' in node && Array.isArray(spec.radii) && spec.radii.length === 4) {
      ['topLeftRadius', 'topRightRadius', 'bottomRightRadius', 'bottomLeftRadius'].forEach(function (corner, index) {
        node[corner] = Math.max(0, number(spec.radii[index], 0));
      });
    }
    if ('strokes' in node && spec.stroke) {
      node.strokes = paint(spec.stroke);
      node.strokeWeight = Math.max(0, number(spec.strokeWidth, 1));
      if ('strokeTopWeight' in node && Array.isArray(spec.strokeWidths) && spec.strokeWidths.length === 4 &&
          spec.strokeWidths.every(function (width) { return Number.isFinite(width) && width >= 0; })) {
        ['strokeTopWeight', 'strokeRightWeight', 'strokeBottomWeight', 'strokeLeftWeight'].forEach(function (side, index) {
          node[side] = spec.strokeWidths[index];
        });
      }
      node.strokeAlign = 'INSIDE';
    }
    var shadows = Array.isArray(spec.shadows) ? spec.shadows : spec.shadow ? [spec.shadow] : [];
    if ('effects' in node && shadows.length) {
      var effects = [];
      for (var shadow of shadows) {
        var shadowColor = color(shadow.color);
        if (!shadowColor) continue;
        var blur = Math.max(0, number(shadow.blur, 0));
        var effect = {
          type: shadow.inset ? 'INNER_SHADOW' : 'DROP_SHADOW', visible: true, blendMode: 'NORMAL', color: shadowColor,
          offset: { x: number(shadow.x, 0), y: number(shadow.y, 0) },
          radius: blur, spread: number(shadow.spread, 0)
        };
        if (!shadow.inset) {
          effect.showShadowBehindNode = false;
          effect.radius += 0.18 * Math.max(0, blur - 2);
        }
        effects.push(effect);
      }
      node.effects = effects;
    }
  }
  function moveSpreadToBackground(frame) {
    if (frame.clipsContent || !frame.fills.length || !frame.effects.some(function (effect) {
      return effect.spread;
    })) return;
    // Figma only paints spread on a filled frame when it clips its children.
    var background = figma.createRectangle();
    created.push(background);
    frame.appendChild(background);
    background.name = '背景与阴影';
    background.resize(frame.width, frame.height);
    background.x = background.y = 0;
    background.constraints = {horizontal:'STRETCH', vertical:'STRETCH'};
    ['topLeftRadius', 'topRightRadius', 'bottomRightRadius', 'bottomLeftRadius'].forEach(function (key) {
      background[key] = frame[key];
    });
    background.fills = frame.fills;
    background.strokes = frame.strokes;
    if (typeof frame.strokeWeight === 'number') background.strokeWeight = frame.strokeWeight;
    ['strokeTopWeight', 'strokeRightWeight', 'strokeBottomWeight', 'strokeLeftWeight'].forEach(function (side) {
      if (Number.isFinite(frame[side])) background[side] = frame[side];
    });
    background.strokeAlign = frame.strokeAlign;
    background.effects = frame.effects;
    frame.fills = [];
    frame.strokes = [];
    frame.effects = [];
  }
  function wrapSoftShadows(frame) {
    var outer = frame.effects.filter(function (effect) { return effect.type === 'DROP_SHADOW'; });
    if (!outer.length || frame.fills.length !== 1 || frame.fills[0].type !== 'SOLID' ||
        frame.fills[0].opacity !== 1 || !outer.every(function (effect) {
          return effect.radius > 0 && effect.color.a > 0 && effect.color.a < 1;
        })) return frame;

    var wrapper = figma.createFrame();
    created.push(wrapper);
    frame.parent.appendChild(wrapper);
    wrapper.name = frame.name;
    wrapper.fills = [];
    wrapper.clipsContent = false;
    wrapper.resize(frame.width, frame.height);
    wrapper.x = frame.x;
    wrapper.y = frame.y;
    wrapper.opacity = frame.opacity;
    wrapper.visible = frame.visible;
    var stretch = {horizontal:'STRETCH', vertical:'STRETCH'};
    // Composite alpha after blurring the shape. Low-alpha native effects dither before the blur.
    for (var effect of outer.reverse()) {
      var layer = figma.createFrame();
      wrapper.appendChild(layer);
      layer.name = '投影';
      layer.fills = [];
      layer.clipsContent = false;
      layer.blendMode = 'NORMAL';
      layer.opacity = effect.color.a;
      layer.resize(frame.width, frame.height);
      layer.x = layer.y = 0;
      layer.constraints = stretch;
      var shape = figma.createRectangle();
      layer.appendChild(shape);
      shape.name = '阴影形状';
      shape.resize(frame.width, frame.height);
      shape.x = shape.y = 0;
      shape.constraints = stretch;
      shape.fills = frame.fills;
      ['topLeftRadius','topRightRadius','bottomLeftRadius','bottomRightRadius'].forEach(function (corner) {
        shape[corner] = frame[corner];
      });
      shape.effects = [Object.assign({}, effect, {color:Object.assign({}, effect.color, {a:1})})];
    }
    wrapper.appendChild(frame);
    frame.x = frame.y = 0;
    frame.constraints = stretch;
    frame.opacity = 1;
    frame.visible = true;
    frame.name = '内容';
    frame.effects = frame.effects.filter(function (effect) { return effect.type !== 'DROP_SHADOW'; });
    return wrapper;
  }
  function clipSampledImage(frame, spec, image) {
    if (image.type !== 'RECTANGLE' || image.fills.length !== 2) return;
    var border = spec.strokeWidth;
    // The display bitmap already contains the fractional edge pixels sampled by Chrome.
    // Keep those full pixels along straight edges, and clip the corners at the padding edge.
    var x = image.x, y = image.y;
    var left = x + Math.floor(border - x), top = y + Math.floor(border - y);
    var right = x + Math.ceil(frame.width - border - x);
    var bottom = y + Math.ceil(frame.height - border - y);
    if (right <= left || bottom <= top) return;
    var clip = figma.createFrame();
    created.push(clip);
    frame.appendChild(clip);
    clip.name = '图片内侧裁切';
    clip.fills = [];
    clip.clipsContent = true;
    clip.x = left;
    clip.y = top;
    clip.resize(right - left, bottom - top);
    clip.constraints = { horizontal: 'STRETCH', vertical: 'STRETCH' };
    var expandLeft = Math.max(0, border - left);
    var expandRight = Math.max(0, right - (frame.width - border));
    var expandTop = Math.max(0, border - top);
    var expandBottom = Math.max(0, bottom - (frame.height - border));
    ['topLeftRadius', 'topRightRadius', 'bottomRightRadius', 'bottomLeftRadius'].forEach(function (key, i) {
      var radius = Math.max(0, spec.radii[i] - border);
      var expandX = i === 0 || i === 3 ? expandLeft : expandRight;
      var expandY = i < 2 ? expandTop : expandBottom;
      // Match the CSS arc on its 45-degree normal while retaining the sampled straight edges.
      clip[key] = radius > 0 ? radius + (expandX + expandY) / (2 - Math.SQRT2) : 0;
    });
    clip.appendChild(image);
    image.x = x - left;
    image.y = y - top;
  }
  function attachMediaCorners(card, spec, parent) {
    var corners = spec.captureCorners;
    if (!Array.isArray(corners) || !spec.imagePaddingClip || !spec.children || spec.children.length !== 1 ||
        spec.children[0].kind !== 'image' || !corners.length || corners.length > 4) return card;
    var base = figma.createFrame();
    created.push(base);
    parent.appendChild(base);
    base.name = card.name;
    base.resize(card.width, card.height);
    base.x = card.x; base.y = card.y;
    base.fills = [];
    base.clipsContent = false;
    base.appendChild(card);
    card.x = card.y = 0;
    card.constraints = {horizontal:'STRETCH',vertical:'STRETCH'};
    var tiles = figma.createFrame();
    created.push(tiles);
    base.appendChild(tiles);
    tiles.name = '浏览器圆角采样 · 换图或改半径时可隐藏';
    tiles.resize(base.width,base.height);
    tiles.x = tiles.y = 0;
    tiles.fills = [];
    tiles.clipsContent = false;
    tiles.constraints = {horizontal:'STRETCH',vertical:'STRETCH'};
    var names = ['左上','右上','右下','左下'];
    for (var piece of corners) {
      if (!piece || !Object.prototype.hasOwnProperty.call(doc.assets,piece.asset) ||
          ![piece.x,piece.y,piece.width,piece.height].every(Number.isFinite) ||
          piece.width<=0 || piece.height<=0 || !Number.isInteger(piece.corner) || !names[piece.corner]) continue;
      var tile = figma.createRectangle();
      created.push(tile);
      tiles.appendChild(tile);
      tile.name = names[piece.corner]+'圆角';
      tile.resize(piece.width,piece.height);
      tile.x = piece.x; tile.y = piece.y;
      tile.fills = [imageFill(piece.asset,'FILL')];
      tile.constraints = {horizontal:piece.corner===0||piece.corner===3?'MIN':'MAX',vertical:piece.corner<2?'MIN':'MAX'};
    }
    return base;
  }
  function phaseBorder(card, spec, parent) {
    // Blink paints these clipped, one-image cards on a local pixel grid, then translates them.
    // Keep the original editable stroke; two native strips correct its fractional straight edges.
    if (spec.strokeWidths || !spec.imagePaddingClip || spec.borderUniformColor !== true || !spec.clip ||
        spec.strokeWidth !== 1 || spec.backgroundSample || spec.opacity != null && spec.opacity !== 1 ||
        spec.shadow || spec.shadows && spec.shadows.length || !Array.isArray(spec.radii) ||
        spec.radii.length !== 4 || !Array.isArray(spec.children) || spec.children.length !== 1 ||
        spec.children[0].kind !== 'image' || !spec.children[0].displayAsset ||
        !Array.isArray(spec.verifiedBorderEdges) || !spec.verifiedBorderEdges.length) return card;
    var background = color(spec.background), stroke = color(spec.stroke);
    if (!background || !stroke || background.a <= 0 || background.a >= 1 ||
        stroke.a <= 0 || stroke.a >= 1 || stroke.r !== 0 || stroke.g !== 0 || stroke.b !== 0) return card;
    var place = { x: card.x, y: card.y };
    for (var ancestor = parent; ancestor && ancestor !== root && ancestor !== figma.currentPage; ancestor = ancestor.parent) {
      place.x += ancestor.x;
      place.y += ancestor.y;
    }
    var width = card.width, height = card.height;
    if (width < 32 || height < 32 || Math.abs(width - Math.round(width)) > .001 ||
        Math.abs(place.y - Math.round(place.y)) > .001 ||
        spec.radii.some(function (radius) { return !Number.isFinite(radius) || radius < 0; })) return card;
    var phase = place.x - Math.floor(place.x);
    var verified = spec.verifiedBorderEdges.filter(function (edge) {
      return edge && (edge.side === 'left' || edge.side === 'right') &&
        Number.isInteger(edge.top) && Number.isInteger(edge.bottom) &&
        edge.top >= 0 && edge.bottom <= height && edge.bottom > edge.top &&
        Number.isInteger(edge.coverage) && edge.coverage > 0 && edge.coverage < 255 &&
        Math.abs(edge.coverage / 255 - (edge.side === 'left' ? 1-phase : phase)) <= 3/255;
    });
    if (!verified.length) return card;
    for (var backdrop = parent; backdrop && backdrop !== figma.currentPage; backdrop = backdrop.parent) {
      if (backdrop.opacity !== 1 || backdrop.effects && backdrop.effects.length) return card;
      var fills = (backdrop.fills || []).filter(function (fill) { return fill.visible !== false; });
      if (!fills.length) continue;
      if (fills.length !== 1 || fills[0].type !== 'SOLID' || fills[0].opacity !== 1 ||
          fills[0].color.r !== 1 || fills[0].color.g !== 1 || fills[0].color.b !== 1) return card;
      break;
    }
    if (!backdrop || backdrop === figma.currentPage) return card;
    var a = Math.round(background.a * 255), borderA = Math.round(stroke.a * 255);
    var edgeA = borderA + Math.round(a * (255 - borderA) / 255);
    var channels = ['r', 'g', 'b'].map(function (key) {
      return Math.round(Math.round(Math.round(background[key] * 255) * a / 255) * (255 - borderA) / 255);
    });
    function edgeColor(coverage) {
      return channels.map(function (premultiplied) {
        return (255 - Math.round(edgeA * coverage / 255) +
          Math.round(premultiplied * coverage / 255)) / 255;
      });
    }
    function clipCoverage(edge, pixelX) {
      var fraction = 1, partial = 0;
      var top = place.y + edge.top, bottom = place.y + edge.bottom;
      for (var ancestor = parent; ancestor && ancestor !== figma.currentPage; ancestor = ancestor.parent) {
        if (!ancestor.clipsContent) continue;
        var boxX = 0, boxY = 0;
        for (var current = ancestor; current && current !== root && current !== figma.currentPage; current = current.parent) {
          boxX += current.x;
          boxY += current.y;
        }
        if (top < boxY - .01 || bottom > boxY + ancestor.height + .01) return null;
        var leftCut = boxX > pixelX + .0001;
        var rightCut = boxX + ancestor.width < pixelX + 1 - .0001;
        var visible = Math.min(pixelX + 1, boxX + ancestor.width) - Math.max(pixelX, boxX);
        if (visible <= 0 || leftCut && rightCut) return null;
        if (['cornerRadius','topLeftRadius','topRightRadius','bottomRightRadius','bottomLeftRadius'].some(function (key) {
          var radius = ancestor[key];
          return radius != null && (typeof radius !== 'number' || !Number.isFinite(radius) || radius > 0);
        })) return null;
        if (visible < 1 - .0001) {
          if (++partial > 1) return null;
          fraction = visible;
        }
      }
      return fraction;
    }
    function displayColor(rgb, coverage) {
      if (coverage >= 1 - .0001) return rgb;
      var output = [];
      for (var channel of rgb) {
        var target = Math.round(channel * 255);
        var ideal = 255 - (255 - target) / coverage;
        var candidates = [Math.floor(ideal), Math.round(ideal), Math.ceil(ideal)].filter(function (value) {
          return value >= 0 && value <= 255 && Math.round(255 - (255 - value) * coverage) === target;
        });
        if (!candidates.length) return null;
        candidates.sort(function (x, y) { return Math.abs(x - ideal) - Math.abs(y - ideal); });
        output.push(candidates[0] / 255);
      }
      return output;
    }
    var drawable = [];
    for (var edge of verified) {
      var left = edge.side === 'left';
      var pixelX = Math.floor(place.x + (left ? 0 : width));
      var coverage = clipCoverage(edge, pixelX);
      if (coverage === null) continue;
      var rgb = displayColor(edgeColor(edge.coverage), coverage);
      if (rgb) drawable.push({edge:edge, pixelX:pixelX, rgb:rgb});
    }
    if (!drawable.length) return card;
    var wrapper = figma.createFrame();
    created.push(wrapper);
    parent.appendChild(wrapper);
    wrapper.name = card.name + ' · CSS 直边';
    wrapper.x = card.x;
    wrapper.y = card.y;
    wrapper.resize(width, height);
    wrapper.fills = [];
    wrapper.strokes = [];
    wrapper.clipsContent = false;
    wrapper.appendChild(card);
    card.x = 0;
    card.y = 0;
    card.constraints = {horizontal: 'STRETCH', vertical: 'STRETCH'};
    for (var item of drawable) {
      var edge = item.edge;
      var left = edge.side === 'left';
      var strip = figma.createRectangle();
      created.push(strip);
      wrapper.appendChild(strip);
      strip.name = (left ? '左直边' : '右直边') + ' · CSS 合成色';
      strip.x = item.pixelX - place.x;
      strip.y = edge.top;
      strip.resize(1, edge.bottom - edge.top);
      var rgb = item.rgb;
      strip.fills = [{type:'SOLID', color:{r:rgb[0], g:rgb[1], b:rgb[2]}, opacity:1}];
      strip.constraints = {horizontal:left ? 'MIN' : 'MAX', vertical:'MIN'};
    }
    return wrapper;
  }
  function applyScroll(node, direction, name) {
    if (!direction || !('overflowDirection' in node)) return;
    if (direction !== 'VERTICAL' && direction !== 'HORIZONTAL' && direction !== 'BOTH' && direction !== 'NONE') {
      warnings.push('Unknown scroll direction on ' + name);
      return;
    }
    try { node.overflowDirection = direction; }
    catch (error) { warnings.push('Scroll direction could not be applied to ' + name); }
  }
  async function resolveTextFont(spec, painted) {
    var font = await resolveFont(spec.fontFamily || 'serif', spec.fontStyle || 'Regular', painted);
    if (!font || !font.family || !font.style) throw new Error('无法解析网页文字的字体。');
    var key = JSON.stringify([font.family, font.style]);
    if (!loadedFonts.has(key)) {
      await figma.loadFontAsync(font);
      loadedFonts.add(key);
    }
    return font;
  }
  async function applyTextFonts(node, spec, offset) {
    var text = String(spec.characters || '');
    var runs = Array.isArray(spec.fontRuns) ? spec.fontRuns.filter(function (run) {
      return run && run.familyName && Number.isInteger(run.start) && Number.isInteger(run.end) &&
        run.start >= 0 && run.end > run.start && run.end <= text.length;
    }) : [];
    var painted;
    if (spec.resolvedFontFamily) {
      painted = {familyName: spec.resolvedFontFamily, postScriptName: spec.resolvedPostScriptName};
    } else if (runs.length && runs[0].start === 0) {
      painted = runs[0];
    } else if (Array.isArray(spec.renderedFonts)) {
      painted = spec.renderedFonts.filter(function (face) { return face && face.familyName; })
        .sort(function (a, b) { return b.glyphCount - a.glyphCount; })[0];
    }
    var baseFont = await resolveTextFont(spec, painted);
    if (offset === undefined) {
      offset = 0;
      node.fontName = baseFont;
      node.characters = text;
    } else {
      node.setRangeFontName(offset, offset + text.length, baseFont);
    }
    for (var run of runs) {
      var font = await resolveTextFont(spec, run);
      if (font.family !== baseFont.family || font.style !== baseFont.style) {
        node.setRangeFontName(offset + run.start, offset + run.end, font);
      }
    }
  }
  async function applySvgFonts(node, captured) {
    if (!Array.isArray(captured) || !captured.length || !('findAllWithCriteria' in node)) return;
    var remaining = captured.filter(function (part) { return part && part.characters; });
    for (var text of node.findAllWithCriteria({types: ['TEXT']})) {
      for (var start = 0; start < remaining.length; start++) {
        var end = start, offset = 0;
        while (end < remaining.length && text.characters.startsWith(remaining[end].characters, offset)) {
          offset += remaining[end++].characters.length;
        }
        if (!offset || offset !== text.characters.length) continue;
        var parts = remaining.splice(start, end - start);
        offset = 0;
        for (var part of parts) {
          await applyTextFonts(text, part, offset);
          offset += part.characters.length;
        }
        break;
      }
    }
  }
  function specForLine(spec, line) {
    var part = Object.assign({}, spec, line);
    var runs = Array.isArray(spec.fontRuns) ? spec.fontRuns : [];
    part.fontRuns = [];
    var offsets = line.sourceOffsets;
    var cursor = 0;
    for (var i = 0; i < line.characters.length; i++) {
      var source = offsets ? offsets[i] : line.start + i;
      while (cursor < runs.length && runs[cursor].end <= source) cursor++;
      var run = runs[cursor];
      if (!run || source < run.start || source >= run.end) continue;
      var previous = part.fontRuns[part.fontRuns.length - 1];
      if (previous && previous.end === i && previous.familyName === run.familyName &&
          previous.postScriptName === run.postScriptName) previous.end++;
      else part.fontRuns.push(Object.assign({}, run, {start: i, end: i + 1}));
    }
    return part;
  }
  async function nativeBaseline(node) {
    var fonts = node.getRangeAllFontNames(0, node.characters.length);
    var key = JSON.stringify([fonts, node.fontSize, node.lineHeight, node.height]);
    if (!baselineCache.has(key)) {
      var baseline = null;
      try {
        var svg = await node.exportAsync({format: 'SVG_STRING', svgOutlineText: false, useAbsoluteBounds: true});
        var match = /<tspan\b[^>]*?\sy="(-?[\d.]+)"/.exec(svg);
        if (match && Number.isFinite(Number(match[1]))) baseline = Number(match[1]);
      } catch (_) {
        // Some fonts export only outlined glyphs. Keep the measured line-box alignment.
      }
      baselineCache.set(key, baseline);
    }
    return baselineCache.get(key);
  }
  function matchSystemTracking(node, spec) {
    if (spec.letterSpacing != null || !/^[\x20-\x7e]{2,}$/.test(node.characters) ||
        !/^\.SF NS$/.test(spec.resolvedFontFamily || '') || !node.fontName ||
        node.fontName.family !== 'SF Pro' || !Number.isFinite(spec.width) || spec.width <= 0) return;
    var copies = Math.min(32, Math.floor(8192 / Math.max(1, node.width)));
    if (copies < 2) return;
    var probe = node.clone();
    try {
      // Auto-width rounds to whole pixels. Separate repeated runs to measure fractional advance.
      probe.visible = false;
      probe.characters = (node.characters + '\u200b').repeat(copies);
      var advance = probe.width / copies;
      var tracking = (spec.width - advance) / node.characters.length;
      if (Math.abs(spec.width - advance) > 1 / copies) {
        node.letterSpacing = { unit: 'PIXELS', value: tracking };
      }
    } finally { probe.remove(); }
  }
  async function makeText(spec, parent, measured) {
    var node = figma.createText();
    created.push(node);
    parent.appendChild(node);
    await applyTextFonts(node, spec);
    node.fontSize = Math.max(1, number(spec.fontSize, 16));
    if (spec.lineHeight != null) node.lineHeight = { unit: 'PIXELS', value: Math.max(1, number(spec.lineHeight, 16)) };
    if (spec.letterSpacing != null) node.letterSpacing = { unit: 'PIXELS', value: number(spec.letterSpacing, 0) };
    if (spec.textAlign) node.textAlignHorizontal = spec.textAlign;
    node.fills = paint(spec.color);
    node.textAutoResize = 'NONE';
    applyCommon(node, spec);
    if (measured || spec.autoWidth === true) node.textAutoResize = 'WIDTH_AND_HEIGHT';
    if (measured) {
      matchSystemTracking(node, spec);
      var extraWidth = spec.width - node.width;
      var anchor = spec.textAlign === 'CENTER' ? 0.5 : spec.textAlign === 'RIGHT' ? 1 : 0;
      node.x = spec.x + extraWidth * anchor;
      node.y = spec.y + (spec.height - node.height) / 2;
      if (Number.isFinite(spec.baseline) && node.characters.length) {
        var baseline = await nativeBaseline(node);
        if (baseline !== null) node.y = spec.baseline - baseline;
        alignTextInk(node, spec);
      }
    }
    if (node.characters.length && spec.url && typeof node.setRangeHyperlink === 'function' && /^https?:\/\//i.test(String(spec.url))) {
      node.setRangeHyperlink(0, node.characters.length, { type: 'URL', value: String(spec.url) });
    }
    if (scoreInk && sampledLines.length < 80 && canMeasureInk(node, root, spec.inkSample)) {
      sampledLines.push({node:node, sample:spec.inkSample, spec:spec});
    }
    return node;
  }
  async function make(spec, parent) {
    if (!spec || typeof spec !== 'object') throw new Error('Invalid capture node');
    var node, i;
    if (spec.kind === 'frame') {
      node = figma.createFrame();
      created.push(node);
      parent.appendChild(node);
      applyCommon(node, spec);
      node.fills = backgroundPaint(spec);
      node.clipsContent = !!spec.clip || !!spec.scroll;
      var outerFrame = wrapSoftShadows(node);
      moveSpreadToBackground(node);
      applyScroll(node, spec.scroll, node.name);
      var children = Array.isArray(spec.children) ? spec.children : [];
      for (i = 0; i < children.length; i++) await make(children[i], node);
      if (!spec.strokeWidths && children.length === 1 && spec.imagePaddingClip && Array.isArray(spec.radii) &&
          spec.radii.length === 4 && Number.isFinite(spec.strokeWidth) && spec.strokeWidth > 0) {
        clipSampledImage(node, spec, node.children[0]);
      }
      var wrappedShadow=outerFrame!==node;
      node = outerFrame === node ? phaseBorder(node, spec, parent) : outerFrame;
      var sample=spec.shapeSample;
      if (scoreInk && sampledShapes.length<8 && sample &&
          [sample.left,sample.top,sample.width,sample.height].every(Number.isInteger) &&
          sample.width>=16 && sample.width<=2048 && sample.height>=16 && sample.height<=768 &&
          sample.width*sample.height<=512*1024 && Number.isInteger(sample.sourceNodes) && sample.sourceNodes>0 && sample.sourceNodes<=128 &&
          shadowPixelWork+sample.width*sample.height*nativeShadowVariants.length<=4*1024*1024 &&
          shadowNodeWork+sample.sourceNodes*nativeShadowVariants.length<=2048 &&
          typeof sample.pixels==='string' && sample.pixels.length===sample.width*sample.height*4 &&
          typeof sample.mask==='string' && sample.mask.length===sample.width*sample.height && /^[01]+$/.test(sample.mask) &&
          Array.isArray(sample.background) && sample.background.length===3 &&
          sample.background.every(function(value){return Number.isInteger(value)&&value>=0&&value<=255;}) &&
          node.absoluteTransform && Math.abs(node.absoluteTransform[0][0]-1)<1e-6 && Math.abs(node.absoluteTransform[0][1])<1e-6 &&
          Math.abs(node.absoluteTransform[1][0])<1e-6 && Math.abs(node.absoluteTransform[1][1]-1)<1e-6) {
        shadowPixelWork+=sample.width*sample.height*nativeShadowVariants.length;
        shadowNodeWork+=sample.sourceNodes*nativeShadowVariants.length;
        sampledShapes.push({node:node,sample:sample,wrapped:wrappedShadow,
          scoreContext:{mode:'metrics',mask:sample.mask}});
      }
      if (spec.captureCorners) node = attachMediaCorners(node,spec,parent);
    } else if (spec.kind === 'text') {
      var lines = Array.isArray(spec.textLines) ? spec.textLines : [];
      if (lines.length) {
        for (var line of lines) node = await makeText(specForLine(spec, line), parent, true);
      } else node = await makeText(spec, parent, false);
    } else if (spec.kind === 'svg') {
      if (!spec.svg) throw new Error('SVG markup is missing');
      node = figma.createNodeFromSvg(String(spec.svg));
      created.push(node);
      parent.appendChild(node);
      applyCommon(node, spec);
      await applySvgFonts(node, spec.svgText);
    } else if (spec.kind === 'image') {
      if (!spec.asset || !(spec.asset in doc.assets)) throw new Error('Image asset is missing: ' + spec.asset);
      node = figma.createRectangle();
      created.push(node);
      parent.appendChild(node);
      applyCommon(node, spec);
      var original = imageFill(spec.asset, spec.scaleMode === 'FIT' ? 'FIT' : 'FILL');
      var box = spec.displayBox;
      node.fills = [original];
      if (box && spec.displayAsset && spec.displayAsset in doc.assets &&
          [box.x, box.y, box.width, box.height].every(Number.isFinite) && box.width > 0 && box.height > 0) {
        var display;
        try {
          display = imageFill(spec.displayAsset, 'FILL');
        } catch (_) {
          warnings.push('图片「' + node.name + '」已使用原图填充。');
        }
        if (display) {
          node.resize(box.width, box.height);
          node.x = box.x;
          node.y = box.y;
          original.visible = false;
          node.fills = [display, original];
        }
      }
    } else throw new Error('Unsupported capture node kind: ' + spec.kind);
    var ref = spec.paintSample;
    if (scoreInk && inCaptureCoordinates && ref && (spec.kind === 'svg' || spec.kind === 'frame' && spec.backgroundGradients) &&
        [ref.left,ref.top,ref.width,ref.height].every(Number.isInteger) && ref.width > 0 && ref.height > 0 &&
        Array.isArray(ref.background) && ref.background.length === 3 && ref.background.every(function(c){return Number.isInteger(c) && c>=0 && c<=255;}) &&
        typeof ref.pixels === 'string' && ref.pixels.length === ref.width*ref.height*4) {
      var trial = {node:node,sample:ref,scoreContext:{mode:'metrics'}};
      if (spec.kind === 'svg' && ref.width <= 68 && ref.height <= 68 && icons.length < 40 && canMeasureInk(node,root,ref)) {
        var parts = node.findAllWithCriteria({types:['VECTOR','FRAME','GROUP','BOOLEAN_OPERATION','RECTANGLE','ELLIPSE','TEXT','LINE','POLYGON','STAR']}).length + 1;
        if (parts <= 80 && sampledVectorNodes + parts <= 240) {
          sampledVectorNodes += parts;
          icons.push(trial);
        }
      }
      else if (spec.kind === 'frame' && ref.width <= 1000 && ref.height <= 480 &&
               gradientSamplePixels + ref.width*ref.height <= 200000 && node.findAll(function(){return true;}).length <= 80) {
        gradientSamplePixels += ref.width*ref.height;
        gradients.push(trial);
      }
    }
    count++;
    if (typeof progress === 'function') progress('已生成 ' + count + ' 个图层…');
    return node;
  }
  try {
    root = figma.createFrame();
    created.push(root);
    var right = 0;
    for (var i = 0; i < figma.currentPage.children.length; i++) {
      var existing = figma.currentPage.children[i];
      if (existing !== root) right = Math.max(right, existing.x + existing.width);
    }
    var first = doc.root;
    if (first.kind !== 'frame') throw new Error('Capture root must be a frame');
    applyCommon(root, first);
    root.name = String(doc.title || first.name || 'Web capture');
    root.x = Math.ceil(right) + (right ? 120 : 0);
    root.y = 0;
    var viewWidth = Math.max(1, number(doc.viewport && doc.viewport.width, first.width));
    var viewHeight = Math.max(1, number(doc.viewport && doc.viewport.height, first.height));
    var contentWidth = Math.max(1, number(first.width, viewWidth));
    var contentHeight = Math.max(1, number(first.height, viewHeight));
    if (fitContent) {
      viewWidth = contentWidth;
      viewHeight = contentHeight;
    }
    var scrollX = contentWidth > viewWidth + 1;
    var scrollY = contentHeight > viewHeight + 1;
    var pageScroll = scrollX && scrollY ? 'BOTH' : scrollX ? 'HORIZONTAL' : scrollY ? 'VERTICAL' : 'NONE';
    root.resize(viewWidth, viewHeight);
    root.fills = paint(first.backgroundGradients ? '#fff' : first.background || '#fff');
    root.clipsContent = true;
    applyScroll(root, pageScroll, root.name);
    var content = figma.createFrame();
    created.push(content);
    root.appendChild(content);
    content.name = 'Full page content';
    content.resize(contentWidth, contentHeight);
    content.x = fitContent ? 0 : -number(savedScroll.x,0);
    content.y = fitContent ? 0 : -number(savedScroll.y,0);
    content.fills = first.backgroundGradients ? backgroundPaint(first) : [];
    content.clipsContent = false;
    if (Array.isArray(first.children)) {
      for (var j = 0; j < first.children.length; j++) await make(first.children[j], content);
    }
    if (sampledShapes.length) {
      if (progress) progress('正在校准原生阴影…');
      try {
        await calibrateNativeShadows(root,sampledShapes,scoreInk);
        await measureInkVariants(root,sampledShapes,shadowRefinements.length,scoreInk,refineShadow,
          function(item,result){acceptMeasuredPaint(item,result,shadowRefinements.length,refineShadow);});
      }
      catch (_) { warnings.push('部分阴影使用了网页声明的原生效果。'); }
    }
    if (sampledLines.length) {
      if (progress) progress('正在对齐网页文字…');
      try {
        await calibrateTextInk(root, sampledLines, scoreInk);
        await calibrateInkEdges(root, sampledLines, scoreInk);
        await calibrateInnerInkEdges(root, sampledLines, scoreInk);
        await calibrateFineTextInk(root, sampledLines, scoreInk);
      }
      catch (_) { warnings.push('部分文字使用了浏览器测得的基线位置。'); }
    }
    if (icons.length || gradients.length) {
      if (progress) progress('正在核对图标和渐变…');
      try {
        await calibratePaint(root,icons,scoreInk,false);
        await calibratePaint(root,gradients,scoreInk,true);
      } catch (_) { warnings.push('部分图标或渐变使用了网页原始样式。'); }
    }
    figma.currentPage.selection = [root];
    figma.viewport.scrollAndZoomIntoView([root]);
    return { root: root, warnings: warnings, layers: count };
  } catch (error) {
    for (var k = created.length - 1; k >= 0; k--) {
      if (!created[k].removed) created[k].remove();
    }
    throw error;
  }
}
