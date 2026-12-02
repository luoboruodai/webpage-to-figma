/* Paste as a bookmarklet body, or run on the page. Downloads Web Capture v1 JSON. */
(async function () {
  'use strict';
  var snapshotState = window.__WEB_TO_FIGMA_CAPTURE_STATE__ === true;
  var warnings = [];
  var assets = {};
  var assetCount = 0;
  var pendingImages = [];
  var fontTextNodes = window.__WEB_TO_FIGMA_RETURN_CAPTURE__ === true && !snapshotState ? [] : null;
  if (fontTextNodes) window.__WEB_TO_FIGMA_FONT_TEXT_NODES__ = fontTextNodes;
  var imageNodes = fontTextNodes ? [] : null;
  if (imageNodes) window.__WEB_TO_FIGMA_IMAGE_NODES__ = imageNodes;
  var backgroundNodes = fontTextNodes ? [] : null;
  if (backgroundNodes) window.__WEB_TO_FIGMA_BACKGROUND_NODES__ = backgroundNodes;
  var maxWarnings = 100;
  function warn(message) { if (warnings.length < maxWarnings) warnings.push(message); }
  function px(value, fallback) {
    var n = parseFloat(value);
    return isFinite(n) ? n : (fallback || 0);
  }
  function rounded(value) { return Math.round(value * 100) / 100; }
  function rectOf(element) { return element.getBoundingClientRect(); }
  function dimensions(rect) { return { width: rounded(Math.max(0, rect.width)), height: rounded(Math.max(0, rect.height)) }; }
  function visible(element, style) {
    if (element.hidden || style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
    if (parseFloat(style.opacity) === 0) return false;
    return true;
  }
  function relative(rect, parent) { return { x: rounded(rect.left - parent.left), y: rounded(rect.top - parent.top) }; }
  function nameFor(element) {
    var name = element.tagName.toLowerCase();
    if (element.id) name += '#' + element.id.slice(0, 50);
    else if (element.classList && element.classList.length) name += '.' + String(element.classList[0]).slice(0, 50);
    return name;
  }
  function fontStyle(style) {
    var weight = parseInt(style.fontWeight, 10);
    var names = { 100: 'Thin', 200: 'Extra Light', 300: 'Light', 400: 'Regular', 500: 'Medium', 600: 'Semi Bold', 700: 'Bold', 800: 'Extra Bold', 900: 'Black' };
    var roundedWeight = isFinite(weight) ? Math.max(100, Math.min(900, Math.round(weight / 100) * 100)) : 400;
    var base = names[roundedWeight];
    return style.fontStyle === 'italic' || style.fontStyle === 'oblique' ? (base === 'Regular' ? 'Italic' : base + ' Italic') : base;
  }
  function shadows(style) {
    var value = style.boxShadow;
    if (!value || value === 'none') return [];
    var parts = [], start = 0, depth = 0;
    for (var i = 0; i < value.length; i++) {
      if (value[i] === '(') depth++;
      else if (value[i] === ')') depth--;
      else if (value[i] === ',' && depth === 0) { parts.push(value.slice(start, i)); start = i + 1; }
    }
    parts.push(value.slice(start));
    var output = [];
    for (var j = 0; j < parts.length; j++) {
      var color = /rgba?\([^)]*\)|#[0-9a-fA-F]{3,8}/.exec(parts[j]);
      if (!color) continue;
      var lengths = parts[j].replace(color[0], '').match(/-?\d+(?:\.\d+)?px/g) || [];
      if (lengths.length < 2) continue;
      output.push({ x: px(lengths[0]), y: px(lengths[1]), blur: px(lengths[2]),
        spread: px(lengths[3]), color: color[0], inset: /\binset\b/.test(parts[j]) });
    }
    return output;
  }
  function radii(style, width, height) {
    function corner(value) {
      var first = String(value || '0').split(/\s+/)[0];
      return rounded(Math.max(0, /%$/.test(first) ? px(first) * Math.min(width, height) / 100 : px(first)));
    }
    return [corner(style.borderTopLeftRadius), corner(style.borderTopRightRadius),
      corner(style.borderBottomRightRadius), corner(style.borderBottomLeftRadius)];
  }
  function decoration(spec, style) {
    if (style.backgroundColor && style.backgroundColor !== 'rgba(0, 0, 0, 0)' && style.backgroundColor !== 'transparent') spec.background = style.backgroundColor;
    if (style.borderTopStyle !== 'none' && px(style.borderTopWidth) > 0) {
      spec.stroke = style.borderTopColor;
      spec.strokeWidth = px(style.borderTopWidth);
    }
    var sides = ['Top', 'Right', 'Bottom', 'Left'];
    var widths = sides.map(function (side) { return style['border' + side + 'Style'] === 'none' ? 0 : px(style['border' + side + 'Width']); });
    var painted = sides.filter(function (side, index) { return widths[index] > 0; });
    if (painted.length && painted.every(function (side) {
      return style['border' + side + 'Style'] === 'solid' && style['border' + side + 'Color'] === style['border' + painted[0] + 'Color'];
    }) && widths.some(function (width) { return width !== widths[0]; })) {
      spec.stroke = style['border' + painted[0] + 'Color'];
      spec.strokeWidth = Math.max.apply(Math, widths);
      spec.strokeWidths = widths;
    }
    var corners = radii(style, spec.width, spec.height);
    if (corners.some(function (value) { return value > 0; })) {
      spec.radii = corners;
      spec.radius = corners[0];
    }
    var opacity = parseFloat(style.opacity);
    if (isFinite(opacity) && opacity !== 1) spec.opacity = opacity;
    var layers = shadows(style);
    if (layers.length) {
      spec.shadows = layers;
      for (var i = 0; i < layers.length; i++) {
        if (!layers[i].inset) { spec.shadow = layers[i]; break; }
      }
    }
  }
  function overflow(spec, style, element) {
    var x = style.overflowX, y = style.overflowY;
    var horizontal = (x === 'auto' || x === 'scroll') && element.scrollWidth > element.clientWidth + 1;
    var vertical = (y === 'auto' || y === 'scroll') && element.scrollHeight > element.clientHeight + 1;
    if (horizontal || vertical) spec.scroll = horizontal && vertical ? 'BOTH' : horizontal ? 'HORIZONTAL' : 'VERTICAL';
    if (x === 'hidden' || x === 'clip' || y === 'hidden' || y === 'clip' || spec.scroll) spec.clip = true;
  }
  function snappedBorderRect(element, style, rect) {
    // Blink snaps opposing border edges independently before compositing ancestor translations.
    if (style.backgroundImage !== 'none' || style.borderTopStyle !== 'solid') return null;
    var sides = ['Top', 'Right', 'Bottom', 'Left'];
    for (var side = 0; side < sides.length; side++) {
      if (style['border' + sides[side] + 'Style'] !== 'solid' ||
          px(style['border' + sides[side] + 'Width']) <= 0) return null;
    }
    var translateX = 0, translateY = 0;
    for (var current = element; current; current = current.parentElement) {
      var computed = current === element ? style : getComputedStyle(current);
      if (computed.position === 'fixed' || computed.opacity !== '1' ||
          computed.filter !== 'none' || computed.backdropFilter !== 'none' ||
          computed.mixBlendMode !== 'normal' || computed.isolation !== 'auto' ||
          computed.perspective !== 'none' || computed.clipPath !== 'none' ||
          computed.maskImage !== 'none' || computed.scale !== 'none' ||
          computed.rotate !== 'none' || computed.translate !== 'none' ||
          (computed.contain && /\bpaint\b/.test(computed.contain)) ||
          (current !== element && (current.scrollLeft || current.scrollTop))) return null;
      var transform = computed.transform;
      if (transform && transform !== 'none') {
        var matrix = /^matrix\(\s*([\d.e+-]+)\s*,\s*([\d.e+-]+)\s*,\s*([\d.e+-]+)\s*,\s*([\d.e+-]+)\s*,\s*([\d.e+-]+)\s*,\s*([\d.e+-]+)\s*\)$/.exec(transform);
        if (!matrix || Math.abs(+matrix[1] - 1) > 0.001 || Math.abs(+matrix[2]) > 0.001 ||
            Math.abs(+matrix[3]) > 0.001 || Math.abs(+matrix[4] - 1) > 0.001) return null;
        translateX += +matrix[5];
        translateY += +matrix[6];
      }
    }
    var scale = window.devicePixelRatio || 1;
    function snap(value, translation, scroll) {
      // The computed transform string loses precision at thirds, even when the layout origin is exactly half a pixel.
      var local = Math.round((value - translation + scroll) * 64) / 64;
      return Math.round(local * scale) / scale + translation - scroll;
    }
    var left = snap(rect.left, translateX, window.scrollX);
    var right = snap(rect.right, translateX, window.scrollX);
    var top = snap(rect.top, translateY, window.scrollY);
    var bottom = snap(rect.bottom, translateY, window.scrollY);
    if (right <= left || bottom <= top) return null;
    return { left: left, top: top, right: right, bottom: bottom,
      width: right - left, height: bottom - top };
  }
  var textMetricsContext;
  function recordBaselines(lines, style) {
    if (!lines.length || style.writingMode !== 'horizontal-tb') return;
    if (!textMetricsContext) textMetricsContext = document.createElement('canvas').getContext('2d');
    if (!textMetricsContext) return;
    var ctx = textMetricsContext;
    ctx.font = style.fontStyle + ' ' + style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily;
    for (var line of lines) {
      var m = ctx.measureText(line.characters);
      var ascent = m.fontBoundingBoxAscent;
      var descent = m.fontBoundingBoxDescent;
      if (Number.isFinite(ascent) && Math.abs(ascent + descent - line.height) < 0.1) {
        line.baseline = rounded(line.y + ascent);
        if (Number.isFinite(m.actualBoundingBoxAscent) && Number.isFinite(m.actualBoundingBoxDescent)) {
          line.inkAscent = m.actualBoundingBoxAscent;
          line.inkDescent = m.actualBoundingBoxDescent;
        }
      }
    }
  }
  function recordFontSource(spec, node, host, style, pseudo) {
    if (!fontTextNodes) return;
    var properties = ['font-family', 'font-size', 'font-weight', 'font-style', 'font-stretch',
      'font-variation-settings', 'font-feature-settings', 'font-kerning', 'font-optical-sizing',
      'font-synthesis', 'letter-spacing', 'word-spacing', 'text-transform', 'direction',
      'unicode-bidi', 'writing-mode'];
    var css = {};
    for (var property of properties) css[property] = style.getPropertyValue(property);
    var language = host.closest('[lang]');
    spec.fontProbeStyle = { css: css, lang: language ? language.lang : document.documentElement.lang };
    if (pseudo) {
      spec.fontProbeStyle.pseudo = pseudo;
      spec.fontProbeStyle.content = style.content;
    }
    spec.fontProbeIndex = fontTextNodes.length;
    fontTextNodes.push(node);
  }
  function textSpec(textNode, parentRect, parentElement) {
    var value = textNode.nodeValue;
    if (!value || !value.trim()) return null;
    var range = document.createRange();
    range.selectNodeContents(textNode);
    var rect = range.getBoundingClientRect();
    range.detach();
    if (!rect.width || !rect.height) return null;
    var style = getComputedStyle(parentElement);
    var pos = relative(rect, parentRect);
    var align = style.textAlign === 'center' ? 'CENTER' : style.textAlign === 'right' || style.textAlign === 'end' ? 'RIGHT' : 'LEFT';
    var spec = { kind: 'text', name: 'Text', x: pos.x, y: pos.y,
      width: rounded(rect.width), height: rounded(rect.height), characters: value,
      color: style.color, fontFamily: style.fontFamily, fontStyle: fontStyle(style),
      fontSize: px(style.fontSize, 16), textAlign: align };
    if (style.lineHeight !== 'normal') spec.lineHeight = px(style.lineHeight);
    if (style.letterSpacing !== 'normal') spec.letterSpacing = px(style.letterSpacing);
    var lines = collectTextLines(textNode, parentRect, style);
    if (lines.length) {
      if (parentElement.namespaceURI !== 'http://www.w3.org/2000/svg') recordBaselines(lines, style);
      spec.textLines = lines;
    }
    recordFontSource(spec, textNode, parentElement, style);
    return spec;
  }
  function collectTextLines(textNode, parentRect, style) {
    var value = textNode.nodeValue || '';
    if (!value) return [];
    var range = document.createRange();
    range.selectNodeContents(textNode);
    var rects = Array.prototype.slice.call(range.getClientRects());
    var visual = [];
    for (var i = 0; i < rects.length; i++) {
      var rect = rects[i];
      if (!rect.height) continue;
      var found = null;
      for (var j = 0; j < visual.length; j++) {
        if (Math.abs(visual[j].top - rect.top) < 2) { found = visual[j]; break; }
      }
      if (found) {
        found.left = Math.min(found.left, rect.left);
        found.right = Math.max(found.right, rect.right);
        found.bottom = Math.max(found.bottom, rect.bottom);
      } else visual.push({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom });
    }
    visual.sort(function (a, b) { return a.top - b.top; });
    if (!visual.length) return [];
    var boundaries = [0];
    if (typeof Intl.Segmenter === 'function') {
      var segments = new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(value);
      for (var segment of segments) boundaries.push(segment.index + segment.segment.length);
    } else {
      for (var offset = 0; offset < value.length;) {
        var code = value.codePointAt(offset);
        offset += code > 65535 ? 2 : 1;
        boundaries.push(offset);
      }
    }
    function lineAt(boundaryIndex) {
      var start = boundaries[boundaryIndex], end = boundaries[boundaryIndex + 1];
      if (end == null) return visual.length - 1;
      range.setStart(textNode, start);
      range.setEnd(textNode, end);
      var parts = range.getClientRects();
      if (!parts.length) return 0;
      var top = parts[0].top, nearest = 0, distance = Infinity;
      for (var k = 0; k < visual.length; k++) {
        var difference = Math.abs(top - visual[k].top);
        if (difference < distance) { nearest = k; distance = difference; }
      }
      return nearest;
    }
    var starts = [0];
    for (var line = 1; line < visual.length; line++) {
      var low = 0, high = boundaries.length - 2;
      while (low < high) {
        var middle = (low + high) >> 1;
        if (lineAt(middle) >= line) high = middle;
        else low = middle + 1;
      }
      starts.push(boundaries[low]);
    }
    starts.push(value.length);
    var collapse = /^(normal|nowrap|pre-line)$/.test(style.whiteSpace);
    var output = [];
    for (var row = 0; row < visual.length; row++) {
      var sourceStart = starts[row], sourceEnd = starts[row + 1];
      if (sourceEnd <= sourceStart) continue;
      var characters = '', sourceOffsets = [];
      function append(part, start) {
        characters += part;
        for (var n = 0; n < part.length; n++) sourceOffsets.push(start + n);
      }
      if (collapse) {
        var fragment = value.slice(sourceStart, sourceEnd);
        var spaces = /[\t\n\r\f ]+/g, match, cursor = 0;
        while ((match = spaces.exec(fragment))) {
          append(fragment.slice(cursor, match.index), sourceStart + cursor);
          var whiteStart = sourceStart + match.index, whiteEnd = whiteStart + match[0].length;
          range.setStart(textNode, whiteStart);
          range.setEnd(textNode, whiteEnd);
          if (range.getBoundingClientRect().width > 0.1) {
            characters += ' ';
            sourceOffsets.push(whiteStart);
          }
          cursor = match.index + match[0].length;
        }
        append(fragment.slice(cursor), sourceStart + cursor);
      } else {
        var preserved = value.slice(sourceStart, sourceEnd);
        var breaks = /[\r\n\f]+/g, hardBreak, kept = 0;
        while ((hardBreak = breaks.exec(preserved))) {
          append(preserved.slice(kept, hardBreak.index), sourceStart + kept);
          kept = hardBreak.index + hardBreak[0].length;
        }
        append(preserved.slice(kept), sourceStart + kept);
      }
      if (!characters) continue;
      var box = visual[row];
      var entry = { start: sourceStart, end: sourceEnd, characters: characters,
        x: rounded(box.left - parentRect.left), y: rounded(box.top - parentRect.top),
        width: rounded(box.right - box.left), height: rounded(box.bottom - box.top) };
      if (sourceOffsets.some(function (source, index) { return source !== sourceStart + index; })) entry.sourceOffsets = sourceOffsets;
      output.push(entry);
    }
    range.detach();
    return output;
  }
  function pngFromSource(source, width, height, label, quiet) {
    try {
      var w = Math.round(width), h = Math.round(height);
      if (!w || !h) return null;
      var canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      var context = canvas.getContext('2d');
      if (!context) return null;
      context.drawImage(source, 0, 0, w, h);
      var key = 'image-' + (++assetCount);
      assets[key] = canvas.toDataURL('image/png');
      return key;
    } catch (error) {
      if (!quiet) warn('Could not capture image ' + label + ': ' + (error && error.name || 'canvas error'));
      return null;
    }
  }
  function loadCorsImage(source, width, height, label) {
    return new Promise(function (resolve) {
      try {
        var embedded = /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/i.test(source);
        var parsed = new URL(source, location.href);
        if (!embedded && (!/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password)) { resolve(null); return; }
      } catch (error) { resolve(null); return; }
      var copy = new Image();
      var finished = false;
      var timer = setTimeout(function () { finish(null); }, 6000);
      function finish(result) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        copy.onload = copy.onerror = null;
        resolve(result);
      }
      if (!embedded) copy.crossOrigin = 'anonymous';
      copy.onload = function () {
        var key = pngFromSource(copy, width || copy.naturalWidth, height || copy.naturalHeight, label, true);
        finish(key ? { key: key, width: copy.naturalWidth, height: copy.naturalHeight } : null);
      };
      copy.onerror = function () { finish(null); };
      copy.src = source;
    });
  }
  function unobstructedPhoto(element, rect) {
    if (element.getRootNode() !== document) return null;
    var left = Math.max(0, rect.left), top = Math.max(0, rect.top);
    var right = Math.min(innerWidth, rect.right), bottom = Math.min(innerHeight, rect.bottom);
    if (right - left < 8 || bottom - top < 8) return null;
    var ancestors = new Set(), corners = [];
    for (var parent = element; parent; parent = parent.parentElement) {
      ancestors.add(parent);
      var style = getComputedStyle(parent);
      if (!visible(parent, style) || +style.opacity !== 1 || style.filter !== 'none' ||
          style.backdropFilter !== 'none' || style.mixBlendMode !== 'normal' || style.clipPath !== 'none' ||
          style.maskImage !== 'none' || parent.shadowRoot) return null;
      if (style.transform !== 'none') {
        var transform = new DOMMatrixReadOnly(style.transform);
        if (!transform.is2D || transform.a !== 1 || transform.b !== 0 || transform.c !== 0 || transform.d !== 1) return null;
      }
      for (var child of parent.childNodes) {
        if (child.nodeType !== Node.TEXT_NODE || !child.textContent.trim()) continue;
        var range = document.createRange();
        range.selectNodeContents(child);
        for (var ink of range.getClientRects()) {
          if (ink.left < right && ink.right > left && ink.top < bottom && ink.bottom > top) return null;
        }
      }
      for (var suffix of ['::before','::after']) {
        var pseudo = getComputedStyle(parent, suffix);
        if (pseudo.content !== 'none' && pseudo.content !== 'normal' && +pseudo.opacity > 0) return null;
      }
      if (parent === element || style.overflowX !== 'visible' || style.overflowY !== 'visible') {
        var box = parent.getBoundingClientRect();
        var l = box.left + px(style.borderLeftWidth), t = box.top + px(style.borderTopWidth);
        var r = box.right - px(style.borderRightWidth), b = box.bottom - px(style.borderBottomWidth);
        left = Math.max(left, l); top = Math.max(top, t);
        right = Math.min(right, r); bottom = Math.min(bottom, b);
        var radiiOnBox = radii(style, box.width, box.height);
        radiiOnBox.forEach(function(radius, index) {
          if (!(radius > 0)) return;
          var x = index === 0 || index === 3 ? l : r - radius;
          var y = index < 2 ? t : b - radius;
          corners.push([x - 1, y - 1, x + radius + 1, y + radius + 1]);
        });
      }
    }
    if (right - left < 8 || bottom - top < 8 ||
        document.elementFromPoint((left + right) / 2, (top + bottom) / 2) !== element) return null;
    for (var other of document.querySelectorAll('*')) {
      if (ancestors.has(other)) continue;
      var otherBox = other.getBoundingClientRect();
      if (otherBox.width <= 0 || otherBox.height <= 0 || otherBox.left >= right || otherBox.right <= left ||
          otherBox.top >= bottom || otherBox.bottom <= top || !visible(other, getComputedStyle(other))) continue;
      var occludes = true;
      // Descendants of a transparent hover control still report their own opacity as 1.
      for (var container = other.parentElement; container && !ancestors.has(container); container = container.parentElement) {
        var containerStyle = getComputedStyle(container);
        if (containerStyle.display === 'none' || +containerStyle.opacity === 0) {
          occludes = false;
          break;
        }
      }
      if (occludes) return null;
    }
    return {bounds:[Math.ceil(left + 1), Math.ceil(top + 1), Math.floor(right - 1), Math.floor(bottom - 1)],
      corners:corners};
  }
  function imageSpec(element, rect, parentRect) {
    var width = element.naturalWidth || element.videoWidth || element.width;
    var height = element.naturalHeight || element.videoHeight || element.height;
    if (!width || !height) return null;
    var label = nameFor(element);
    var style = getComputedStyle(element);
    var isImage = element.tagName.toLowerCase() === 'img';
    var key = pngFromSource(element, width, height, label, isImage);
    var pos = relative(rect, parentRect);
    var spec = { kind: key ? 'image' : 'frame', name: label, x: pos.x, y: pos.y,
      width: rounded(rect.width), height: rounded(rect.height), scaleMode: 'FILL' };
    if (key) spec.asset = key;
    else if (isImage) {
      spec.children = [];
      pendingImages.push(loadCorsImage(element.currentSrc || element.src, width, height, label).then(function (retry) {
        if (retry) { spec.kind = 'image'; spec.asset = retry.key; delete spec.children; }
        else {
          var warning='Could not capture image ' + label + ': unsupported image URL or browser canvas restriction';
          warn(warning);
          if (snapshotState) {spec.stateImageSource=element.currentSrc || element.src;spec.stateImageWarning=warning;}
        }
      }));
    } else return null;
    if (style.objectFit === 'contain') spec.scaleMode = 'FIT';
    if (snapshotState && isImage && style.transform==='none') {
      spec.imageLayout={fit:style.objectFit,position:style.objectPosition,rendering:style.imageRendering,
        inset:['Left','Top','Right','Bottom'].map(function(side){return px(style['padding'+side])+px(style['border'+side+'Width']);})};
      var photo = unobstructedPhoto(element, rect);
      if (photo) spec.imageLayout.photo = photo;
    }
    if (imageNodes && isImage) {
      function translation(value) {
        var match = /^matrix\(\s*([\d.e+-]+)\s*,\s*([\d.e+-]+)\s*,\s*([\d.e+-]+)\s*,\s*([\d.e+-]+)\s*,\s*([\d.e+-]+)\s*,\s*([\d.e+-]+)\s*\)$/.exec(value || '');
        if (!match || Math.abs(+match[1] - 1) > 0.001 || Math.abs(+match[2]) > 0.001 ||
            Math.abs(+match[3]) > 0.001 || Math.abs(+match[4] - 1) > 0.001) return null;
        return { x: +match[5], y: +match[6] };
      }
      var ancestors = [], unsupported = style.transform !== 'none', includeParent = false;
      for (var current = element.parentElement; current; current = current.parentElement) {
        var transform = getComputedStyle(current).transform;
        var transformed = !!transform && transform !== 'none';
        if (transformed || includeParent) {
          var move = transformed ? translation(transform) : { x: 0, y: 0 };
          if (!move) { unsupported = true; break; }
          var box = current.getBoundingClientRect();
          ancestors.unshift({ left: box.left, top: box.top, width: box.width,
            height: box.height, x: move.x, y: move.y, transformed: transformed });
        }
        includeParent = transformed;
      }
      spec._imageRender = { left: rect.left, top: rect.top, width: rect.width, height: rect.height,
        parentLeft: parentRect.left, parentTop: parentRect.top, fit: style.objectFit,
        position: style.objectPosition, rendering: style.imageRendering,
        padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft],
        border: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth],
        ancestors: ancestors, unsupportedTransform: unsupported,
        index: imageNodes.push(element) - 1 };
    }
    var opacity = parseFloat(style.opacity);
    if (isFinite(opacity) && opacity !== 1) spec.opacity = opacity;
    var corners = radii(style, spec.width, spec.height);
    if (corners.some(function (value) { return value > 0; })) { spec.radii = corners; spec.radius = corners[0]; }
    return spec;
  }
  function halfTurn(transform) {
    var match = /^matrix\(\s*([\d.e+-]+)\s*,\s*([\d.e+-]+)\s*,\s*([\d.e+-]+)\s*,\s*([\d.e+-]+)\s*,/i.exec(transform || '');
    return !!match && Math.abs(+match[1] + 1) < 0.001 && Math.abs(+match[2]) < 0.001 &&
      Math.abs(+match[3]) < 0.001 && Math.abs(+match[4] + 1) < 0.001;
  }
  function ancestorHalfTurns(element, includeSelf) {
    var count = 0;
    for (var current = includeSelf ? element : element.parentElement; current; current = current.parentElement) {
      if (halfTurn(getComputedStyle(current).transform)) count++;
    }
    return count % 2 === 1;
  }
  // Gradient geometry and stop interpolation adapted from Open HTML to Figma (MIT). See THIRD-PARTY.md.
  function gradientParts(value, separator) {
    var parts = [], token = '', depth = 0;
    for (var ch of value) {
      if (ch === '(') depth++;
      if (ch === ')') depth--;
      if (!depth && (separator === ' ' ? /\s/.test(ch) : ch === separator)) {
        if (token.trim()) parts.push(token.trim());
        token = '';
      } else token += ch;
    }
    if (token.trim()) parts.push(token.trim());
    return parts;
  }
  function gradientColor(value) {
    var match = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(value);
    if (!match) return null;
    return { r: Math.min(1, +match[1] / 255), g: Math.min(1, +match[2] / 255),
      b: Math.min(1, +match[3] / 255), a: match[4] == null ? 1 : Math.min(1, parseFloat(match[4]) / (/%$/.test(match[4]) ? 100 : 1)) };
  }
  function gradientLength(value, basis) {
    if (!/^[+-]?(?:\d*\.)?\d+(?:px|%)?$/.test(value)) return null;
    return parseFloat(value) * (/%$/.test(value) ? basis / 100 : 1);
  }
  function gradientStops(parts, length) {
    var stops = [];
    for (var part of parts) {
      var tokens = gradientParts(part, ' '), color = gradientColor(tokens.shift());
      if (!color || tokens.length > 2) return null;
      if (!tokens.length) stops.push({position:null, color:color});
      for (var token of tokens) {
        var offset = gradientLength(token, length);
        if (offset == null) return null;
        stops.push({position:/%$/.test(token) ? parseFloat(token) / 100 : offset / length, color:color});
      }
    }
    if (stops.length < 2) return null;
    if (stops[0].position == null) stops[0].position = 0;
    if (stops[stops.length - 1].position == null) stops[stops.length - 1].position = 1;
    var maximum = -Infinity;
    for (var stop of stops) {
      if (stop.position != null) { stop.position = Math.max(maximum, stop.position); maximum = stop.position; }
    }
    for (var i = 1; i < stops.length; i++) {
      if (stops[i].position != null) continue;
      var end = i;
      while (stops[end].position == null) end++;
      var start = stops[i - 1].position, span = stops[end].position - start;
      for (var j = i; j < end; j++) stops[j].position = start + span * (j - i + 1) / (end - i + 1);
    }
    function sameRgb(a, b) { return a.r === b.r && a.g === b.g && a.b === b.b; }
    function blend(a, b, t) {
      var alpha = a.a * (1 - t) + b.a * t;
      function channel(key) { return alpha ? (a[key] * a.a * (1 - t) + b[key] * b.a * t) / alpha : b[key]; }
      return {r:channel('r'),g:channel('g'),b:channel('b'),a:alpha};
    }
    var premultiplied = [];
    for (var index = 0; index < stops.length; index++) {
      var current = stops[index];
      if (current.color.a) { premultiplied.push(current); continue; }
      var previous = index > 0 && stops[index - 1].color.a ? stops[index - 1].color : null;
      var next = index < stops.length - 1 && stops[index + 1].color.a ? stops[index + 1].color : null;
      if (!previous && !next) premultiplied.push(current);
      if (previous) premultiplied.push({position:current.position, color:Object.assign({}, previous, {a:0})});
      if (next && (!previous || !sameRgb(previous, next))) premultiplied.push({position:current.position, color:Object.assign({}, next, {a:0})});
    }
    for (var interval = premultiplied.length - 1; interval > 0; interval--) {
      var a = premultiplied[interval - 1], b = premultiplied[interval];
      if (b.position <= a.position || sameRgb(a.color, b.color) || Math.abs(a.color.a - b.color.a) <= 0.001) continue;
      var samples = [];
      for (var sample = 1; sample < 16; sample++) samples.push({
        position:a.position + (b.position - a.position) * sample / 16,
        color:blend(a.color, b.color, sample / 16)});
      premultiplied.splice.apply(premultiplied, [interval, 0].concat(samples));
    }
    function at(position) {
      if (position < premultiplied[0].position) return premultiplied[0].color;
      for (var k = 1; k < premultiplied.length; k++) {
        var a = premultiplied[k - 1], b = premultiplied[k];
        if (position < b.position) return blend(a.color, b.color, (position - a.position) / (b.position - a.position));
        if (position === b.position && (k === premultiplied.length - 1 || premultiplied[k + 1].position > position)) return b.color;
      }
      return premultiplied[premultiplied.length - 1].color;
    }
    return [{position:0,color:at(0)}].concat(premultiplied.filter(function (stop) {
      return stop.position >= 0 && stop.position <= 1;
    }), [{position:1,color:at(1)}]);
  }
  function nativeGradient(layer, width, height) {
    var match = /^(linear|radial)-gradient\(([\s\S]*)\)$/.exec(layer);
    if (!match) return null;
    var parts = gradientParts(match[2], ','), config = '';
    if (!gradientColor(gradientParts(parts[0] || '', ' ')[0])) config = parts.shift();
    var transform, length;
    if (match[1] === 'linear') {
      var angle = 180;
      if (config) {
        var numeric = /^([+-]?[\d.]+)(deg|rad|turn|grad)$/.exec(config);
        if (numeric) angle = +numeric[1] * ({deg:1,rad:180 / Math.PI,turn:360,grad:0.9}[numeric[2]]);
        else if (/^to (?:top|bottom|left|right)(?: (?:top|bottom|left|right))?$/.test(config)) {
          var top = /top/.test(config), bottom = /bottom/.test(config), left = /left/.test(config), right = /right/.test(config);
          if ((top && bottom) || (left && right)) return null;
          if ((top || bottom) && (left || right)) {
            var diagonal = Math.atan2(height, width) * 180 / Math.PI;
            angle = top ? (right ? diagonal : 360 - diagonal) : (right ? 180 - diagonal : 180 + diagonal);
          } else angle = top ? 0 : right ? 90 : left ? 270 : 180;
        } else return null;
      }
      var radians = angle * Math.PI / 180, dx = Math.sin(radians), dy = -Math.cos(radians);
      length = Math.abs(width * dx) + Math.abs(height * dy);
      transform = [[width * dx / length, height * dy / length, 0.5 - (width * dx + height * dy) / (2 * length)],
        [-width * dy / length, height * dx / length, 0.5 - (height * dx - width * dy) / (2 * length)]];
    } else {
      var settings = config.split(/\s+at\s+|^at\s+/), shape = settings[0].trim();
      var location = gradientParts(settings[1] || 'center', ' ');
      if (location.length > 2) return null;
      if (/^(top|bottom)$/.test(location[0]) || /^(left|right)$/.test(location[1])) location.reverse();
      function axis(token, basis) {
        if (token == null || token === 'center') return basis / 2;
        if (token === 'left' || token === 'top') return 0;
        if (token === 'right' || token === 'bottom') return basis;
        return gradientLength(token, basis);
      }
      var cx = axis(location[0], width), cy = axis(location[1], height);
      if (cx == null || cy == null || cx < 0 || cx > width || cy < 0 || cy > height) return null;
      var tokens = gradientParts(shape, ' '), circle = tokens.includes('circle');
      var lengths = tokens.filter(function (token) { return gradientLength(token, width) != null; });
      if (tokens.some(function (token) { return !/^(circle|ellipse|closest-side|farthest-side|closest-corner|farthest-corner)$/.test(token) && gradientLength(token, width) == null; })) return null;
      if (lengths.length > 2 || (circle && lengths.length > 1)) return null;
      var rx, ry;
      if (lengths.length) {
        if (circle && /%$/.test(lengths[0])) return null;
        rx = gradientLength(lengths[0], width);
        ry = circle ? rx : gradientLength(lengths[1] || lengths[0], height);
      } else {
        var keyword = tokens.find(function (token) { return /-(side|corner)$/.test(token); }) || 'farthest-corner';
        var pick = /^closest/.test(keyword) ? Math.min : Math.max;
        var sx = pick(cx, width - cx), sy = pick(cy, height - cy);
        if (/side$/.test(keyword)) { rx = circle ? pick(sx, sy) : sx; ry = circle ? rx : sy; }
        else if (circle) rx = ry = Math.hypot(sx, sy);
        else { rx = sx * Math.SQRT2; ry = sy * Math.SQRT2; }
      }
      if (!(rx > 0 && ry > 0)) return null;
      length = rx;
      transform = [[width / (2 * rx), 0, 0.5 - cx / (2 * rx)], [0, height / (2 * ry), 0.5 - cy / (2 * ry)]];
    }
    var stops = gradientStops(parts, length);
    return stops ? {type:match[1] === 'linear' ? 'GRADIENT_LINEAR' : 'GRADIENT_RADIAL',
      gradientTransform:transform, gradientStops:stops} : null;
  }
  function nativeBackgroundGradients(style, rect, element) {
    var layers = gradientParts(style.backgroundImage, ','), fills = [];
    if (!gradientParts(style.backgroundClip, ',').every(function (value) { return value === 'border-box'; }) ||
        !gradientParts(style.backgroundBlendMode, ',').every(function (value) { return value === 'normal'; })) return null;
    var reversed = false;
    for (var current = element; current; current = current.parentElement) {
      var computed = current === element ? style : getComputedStyle(current);
      if (computed.rotate && computed.rotate !== 'none' || computed.perspective && computed.perspective !== 'none' ||
          computed.scale && computed.scale !== 'none') return null;
      if (computed.transform && computed.transform !== 'none') {
        var matrix = /^matrix\(([^)]+)\)$/.exec(computed.transform);
        var values = matrix && matrix[1].split(',').map(Number);
        if (!values || values.length !== 6 || !values.every(isFinite) || Math.abs(values[1]) > 1e-6 ||
            Math.abs(values[2]) > 1e-6 || values[0] * values[3] <= 0) return null;
        if (values[0] < 0) reversed = !reversed;
      }
    }
    var width = px(style.width), height = px(style.height);
    var left = px(style.borderLeftWidth), right = px(style.borderRightWidth), top = px(style.borderTopWidth), bottom = px(style.borderBottomWidth);
    if (style.boxSizing !== 'border-box') {
      width += px(style.paddingLeft) + px(style.paddingRight) + left + right;
      height += px(style.paddingTop) + px(style.paddingBottom) + top + bottom;
    }
    if (!(width > 0 && height > 0)) return null;
    function option(name, i) { var values = gradientParts(style[name], ','); return values[i % values.length]; }
    for (var i = 0; i < layers.length; i++) {
      if (!/^(auto|auto auto|cover|contain|100% 100%)$/.test(option('backgroundSize', i)) ||
          option('backgroundAttachment', i) !== 'scroll') return null;
      var origin = option('backgroundOrigin', i);
      if (origin !== 'padding-box' && origin !== 'border-box') return null;
      var x = origin === 'padding-box' ? left : 0, y = origin === 'padding-box' ? top : 0;
      var areaWidth = width - (origin === 'padding-box' ? left + right : 0);
      var areaHeight = height - (origin === 'padding-box' ? top + bottom : 0);
      if (!(areaWidth > 0 && areaHeight > 0)) return null;
      var fill = nativeGradient(layers[i], areaWidth, areaHeight);
      if (!fill) return null;
      for (var row of fill.gradientTransform) {
        row[2] -= row[0] * x / areaWidth + row[1] * y / areaHeight;
        row[0] *= width / areaWidth;
        row[1] *= height / areaHeight;
        if (reversed) { row[2] += row[0] + row[1]; row[0] *= -1; row[1] *= -1; }
      }
      fills.push(fill);
    }
    return fills;
  }
  function backgroundImageSpec(style, rect, label, element) {
    var gradient = /^linear-gradient\(\s*90deg\s*,\s*(rgba?\([^)]*\))\s+([\d.]+)%\s*,\s*(rgba?\([^)]*\))\s+([\d.]+)%\s*\)$/i.exec(style.backgroundImage.trim());
    if (gradient) {
      function stopColor(value) {
        var channels = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(value);
        if (!channels) return null;
        return { color: 'rgb(' + channels[1] + ',' + channels[2] + ',' + channels[3] + ')', opacity: channels[4] == null ? 1 : Math.max(0, Math.min(1, +channels[4])) };
      }
      var first = stopColor(gradient[1]), last = stopColor(gradient[3]);
      if (first && last) {
        if (first.opacity === 0 && last.opacity > 0) first.color = last.color;
        if (last.opacity === 0 && first.opacity > 0) last.color = first.color;
        var width = Math.max(1, rounded(rect.width)), height = Math.max(1, rounded(rect.height));
        var reversed = ancestorHalfTurns(element, true);
        var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '" viewBox="0 0 ' + width + ' ' + height + '"><defs><linearGradient id="fade" x1="' + (reversed ? '100%' : '0%') + '" y1="0%" x2="' + (reversed ? '0%' : '100%') + '" y2="0%"><stop offset="' + gradient[2] + '%" stop-color="' + first.color + '" stop-opacity="' + first.opacity + '"/><stop offset="' + gradient[4] + '%" stop-color="' + last.color + '" stop-opacity="' + last.opacity + '"/></linearGradient></defs><rect width="' + width + '" height="' + height + '" fill="url(#fade)"/></svg>';
        return { kind: 'svg', name: label + ' gradient', x: 0, y: 0, width: width, height: height, svg: svg };
      }
    }
    var match = /^url\((?:"([^"]+)"|'([^']+)'|([^)]*))\)$/.exec(style.backgroundImage.trim());
    if (!match) { warn('CSS background image omitted on ' + label + ': multiple layers or gradient'); return null; }
    var source = (match[1] || match[2] || match[3] || '').trim();
    var spec = { kind: 'frame', name: label + ' background image', x: 0, y: 0,
      width: rounded(rect.width), height: rounded(rect.height), children: [] };
    pendingImages.push(loadCorsImage(source, null, null, label).then(function (loaded) {
      if (loaded) {
        spec.kind = 'image';
        spec.asset = loaded.key;
        spec.scaleMode = style.backgroundSize === 'contain' ? 'FIT' : 'FILL';
        var dimensions = style.backgroundSize.trim().split(/\s+/);
        var sized = /^(?:[\d.]+px|[\d.]+%)$/.test(dimensions[0]);
        if (sized) {
          function length(token, container) {
            return /%$/.test(token) ? px(token) * container / 100 : /px$/.test(token) ? px(token) : null;
          }
          var drawWidth = length(dimensions[0], rect.width);
          var drawHeight = length(dimensions[1] || 'auto', rect.height);
          if (drawHeight == null) drawHeight = drawWidth * loaded.height / loaded.width;
          if (drawWidth > 0 && drawHeight > 0) {
            spec.width = rounded(drawWidth);
            spec.height = rounded(drawHeight);
            spec.scaleMode = 'FIT';
            var position = style.backgroundPosition.trim().split(/\s+/);
            function offset(token, container, drawn) {
              if (token === 'center') return (container - drawn) / 2;
              if (/%$/.test(token)) return (container - drawn) * px(token) / 100;
              return /px$/.test(token) ? px(token) : 0;
            }
            spec.x = rounded(offset(position[0] || '0%', rect.width, drawWidth));
            spec.y = rounded(offset(position[1] || '0%', rect.height, drawHeight));
          }
        }
        delete spec.children;
      } else warn('CSS background image omitted on ' + label + ': unsupported image URL or browser canvas restriction');
    }));
    return spec;
  }
  function svgSpec(element, rect, parentRect) {
    var svgText = [];
    function collectSvgText(node) {
      if (node.nodeType === Node.TEXT_NODE && node.parentElement && /^(text|tspan)$/i.test(node.parentElement.tagName)) {
        var text = textSpec(node, rect, node.parentElement);
        if (text) svgText.push(text);
      }
      for (var child = node.firstChild; child; child = child.nextSibling) collectSvgText(child);
    }
    collectSvgText(element);
    var clone = element.cloneNode(true);
    var properties = ['fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'opacity', 'font-family', 'font-size', 'font-style', 'font-weight', 'text-anchor', 'letter-spacing', 'stop-color', 'stop-opacity', 'color', 'display', 'visibility'];
    function inline(original, copy, inDefs) {
      var tag = original.tagName ? original.tagName.toLowerCase() : '';
      if (tag === 'script' || tag === 'foreignobject' || tag === 'style' || /^animate/.test(tag) || tag === 'set') { copy.remove(); return; }
      var computed = getComputedStyle(original);
      var insideDefs = inDefs || tag === 'defs';
      if (!insideDefs && original !== element && (computed.display === 'none' || computed.visibility === 'hidden' || parseFloat(computed.opacity) === 0)) { copy.remove(); return; }
      var attributes = Array.prototype.slice.call(copy.attributes || []);
      for (var a = 0; a < attributes.length; a++) {
        var attr = attributes[a], lower = attr.name.toLowerCase();
        if (/^on/.test(lower) || ((lower === 'href' || lower === 'xlink:href') && attr.value.charAt(0) !== '#') || (/url\(/i.test(attr.value) && !/url\(\s*['"]?#[-\w]+['"]?\s*\)/i.test(attr.value))) copy.removeAttribute(attr.name);
      }
      copy.removeAttribute('style');
      var transform = computed.getPropertyValue('transform');
      if (transform && transform !== 'none') copy.setAttribute('transform', transform);
      else copy.removeAttribute('transform');
      for (var p = 0; p < properties.length; p++) {
        var value = computed.getPropertyValue(properties[p]);
        if (value && (value.indexOf('url(') < 0 || /url\(\s*['"]?#[-\w]+['"]?\s*\)/i.test(value))) copy.style.setProperty(properties[p], value);
      }
      var originals = Array.prototype.slice.call(original.children);
      var copies = Array.prototype.slice.call(copy.children);
      for (var i = 0; i < originals.length; i++) inline(originals[i], copies[i], insideDefs);
    }
    inline(element, clone, false);
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('width', String(Math.max(1, rect.width)));
    clone.setAttribute('height', String(Math.max(1, rect.height)));
    if (!clone.getAttribute('viewBox')) clone.setAttribute('viewBox', '0 0 ' + Math.max(1, rect.width) + ' ' + Math.max(1, rect.height));
    if (ancestorHalfTurns(element, false)) {
      var viewBox = clone.getAttribute('viewBox').trim().split(/[\s,]+/).map(Number);
      if (viewBox.length === 4 && viewBox.every(isFinite)) {
        var group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        group.setAttribute('transform', 'matrix(-1 0 0 -1 ' + (2 * viewBox[0] + viewBox[2]) + ' ' + (2 * viewBox[1] + viewBox[3]) + ')');
        var originalChildren = Array.prototype.slice.call(clone.children);
        for (var c = 0; c < originalChildren.length; c++) {
          if (originalChildren[c].tagName.toLowerCase() !== 'defs') group.appendChild(originalChildren[c]);
        }
        clone.appendChild(group);
      }
    }
    var pos = relative(rect, parentRect);
    if (Number.isInteger(rect.width) && Number.isInteger(rect.height) &&
        (!Number.isInteger(rect.left) || !Number.isInteger(rect.top))) {
      var transformed = false;
      for (var host = element; host; host = host.parentElement) {
        var matrix = getComputedStyle(host).transform;
        if (matrix !== 'none' && matrix !== 'matrix(1, 0, 0, 1, 0, 0)') { transformed = true; break; }
      }
      if (!transformed) {
        var scale = window.devicePixelRatio || 1;
        pos.x = rounded(Math.round(rect.left * scale) / scale - parentRect.left);
        pos.y = rounded(Math.round(rect.top * scale) / scale - parentRect.top);
      }
    }
    var spec = { kind: 'svg', name: nameFor(element), x: pos.x, y: pos.y,
      width: rounded(rect.width), height: rounded(rect.height), svg: new XMLSerializer().serializeToString(clone) };
    if (svgText.length) spec.svgText = svgText;
    return spec;
  }
  function pseudoSpec(element, suffix, rect, parentStyle) {
    var style = getComputedStyle(element, suffix);
    if (!style || style.content === 'none' || style.content === 'normal' || style.display === 'none' || style.visibility === 'hidden') return null;
    var content = /^(["'])([\s\S]*)\1$/.exec(style.content || '');
    var value = '';
    if (content) {
      if (content[1] === '"') {
        try { value = JSON.parse(style.content); }
        catch (error) { if (!/\\/.test(content[2])) value = content[2]; }
      } else if (!/\\/.test(content[2])) value = content[2];
    }
    var width = px(style.width), height = px(style.height);
    if (!width || !height) return null;
    var x = 0, y = 0;
    if (style.position === 'absolute' || style.position === 'fixed') {
      x = style.left !== 'auto' ? px(style.left) : style.right !== 'auto' ? rect.width - px(style.right) - width : 0;
      y = style.top !== 'auto' ? px(style.top) : style.bottom !== 'auto' ? rect.height - px(style.bottom) - height : 0;
    } else {
      x = parentStyle.justifyContent === 'center' ? (rect.width - width) / 2 : px(parentStyle.paddingLeft);
      y = parentStyle.alignItems === 'center' ? (rect.height - height) / 2 : px(parentStyle.paddingTop);
    }
    x = rounded(x); y = rounded(y);
    if (value) {
      var text = { kind: 'text', name: nameFor(element) + suffix, x: x, y: y,
        width: rounded(width), height: rounded(height), characters: value,
        color: style.color, fontFamily: style.fontFamily, fontStyle: fontStyle(style),
        fontSize: px(style.fontSize, 16), textAlign: 'LEFT' };
      if (style.lineHeight !== 'normal') text.lineHeight = px(style.lineHeight);
      if (style.letterSpacing !== 'normal') text.letterSpacing = px(style.letterSpacing);
      text.textLines = [{ start: 0, end: value.length, characters: value,
        x: x, y: y, width: rounded(width), height: rounded(height) }];
      recordFontSource(text, element, element, style, suffix);
      return text;
    }
    var frame = { kind: 'frame', name: nameFor(element) + suffix, x: x, y: y,
      width: rounded(width), height: rounded(height), children: [] };
    decoration(frame, style);
    return frame.background || frame.stroke || frame.shadows ? frame : null;
  }
  function offsetPseudo(spec, originalRect, parentRect) {
    if (!spec || originalRect === parentRect) return;
    var dx = originalRect.left - parentRect.left;
    var dy = originalRect.top - parentRect.top;
    spec.x = rounded(spec.x + dx);
    spec.y = rounded(spec.y + dy);
    if (spec.textLines) {
      for (var i = 0; i < spec.textLines.length; i++) {
        spec.textLines[i].x = rounded(spec.textLines[i].x + dx);
        spec.textLines[i].y = rounded(spec.textLines[i].y + dy);
      }
    }
  }
  function orderChildren(children) {
    var ordered = children.map(function (node, index) { return { node: node, index: index, z: node.__stack || 0 }; });
    ordered.sort(function (a, b) { return a.z - b.z || a.index - b.index; });
    children.length = 0;
    for (var i = 0; i < ordered.length; i++) {
      delete ordered[i].node.__stack;
      children.push(ordered[i].node);
    }
  }
  function captureChild(child, parentRect, parentElement, output) {
    if (child.nodeType === Node.TEXT_NODE) {
      var text = textSpec(child, parentRect, parentElement);
      if (text) output.push(text);
    } else if (child.nodeType === Node.ELEMENT_NODE) {
      var item = captureElement(child, parentRect);
      if (Array.isArray(item)) Array.prototype.push.apply(output, item);
      else if (item) output.push(item);
    }
  }
  function controlAppearance(element, spec, style) {
    var tag = element.localName, type = element.type;
    if (tag === 'input' && (type === 'checkbox' || type === 'radio')) {
      var active = element.checked || element.indeterminate, radio = type === 'radio';
      var color = /^rgb/.test(style.accentColor) ? style.accentColor : 'rgb(0,117,255)';
      var shell = radio ? '<circle cx="8" cy="8" r="7"/>' : '<rect x="1" y="1" width="14" height="14" rx="3"/>';
      var mark = element.indeterminate ? '<path d="M4 8h8" stroke="white" stroke-width="2"/>' :
        radio ? '<circle cx="8" cy="8" r="3" fill="white"/>' :
        '<path d="m4 8 3 3 5-6" fill="none" stroke="white" stroke-width="2"/>';
      if (style.appearance !== 'none') spec.children.push({kind:'svg',name:radio?'Radio':'Checkbox',x:0,y:0,width:spec.width,height:spec.height,
        svg:'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><g stroke="'+(active?color:'#777')+'" fill="'+(active?color:'white')+'">'+shell+'</g>'+(active?mark:'')+'</svg>'});
      return;
    }
    if (tag === 'input' && /^(file|hidden|color|range|image|date|week|time|month|datetime-local)$/.test(type)) return;
    var value = tag === 'select' ? Array.from(element.selectedOptions).map(function (o) {return o.label;}).join('、') : element.value;
    if (type === 'password') value = '•'.repeat(Array.from(value || '').length);
    var placeholder = !value && element.placeholder;
    if (!value && !placeholder) return;
    var ts = placeholder ? getComputedStyle(element,'::placeholder') : style;
    var x = px(style.paddingLeft)+px(style.borderLeftWidth), top = px(style.paddingTop)+px(style.borderTopWidth);
    var line = px(style.lineHeight,px(style.fontSize,16)*1.2);
    var text = {kind:'text',name:tag+' · '+(placeholder?'占位文字':'当前值'),characters:String(value || placeholder),
      x:x-(element.scrollLeft||0),y:tag==='textarea'?top-element.scrollTop:(spec.height-line)/2,width:Math.max(1,spec.width-x-px(style.paddingRight)-px(style.borderRightWidth)),
      height:tag==='textarea'?Math.max(line,element.scrollHeight):line,fontFamily:ts.fontFamily,fontSize:px(ts.fontSize,16),fontStyle:fontStyle(ts),
      color:ts.color,lineHeight:line,textAlign:/^(center|right)$/.test(ts.textAlign)?ts.textAlign.toUpperCase():'LEFT'};
    spec.clip=true;
    spec.children.push(text);
  }
  function captureElement(element, parentRect) {
    var tag = element.tagName.toLowerCase();
    if (/^(script|style|noscript|template|meta|link|head)$/.test(tag)) return null;
    if (/^(iframe|object|embed)$/.test(tag)) {
      if (!snapshotState) return null;
      var box=rectOf(element), pos=relative(box,parentRect);
      if (!box.width || !box.height) return null;
      var embedded={kind:'frame',name:nameFor(element),x:pos.x,y:pos.y,width:rounded(box.width),height:rounded(box.height),clip:true,children:[]};
      var inner=element.contentDocument;
      if (inner && inner.body) {
        var origin={left:-element.clientLeft,top:-element.clientTop};
        embedded.background=getComputedStyle(inner.body).backgroundColor;
        for (var nested of inner.body.childNodes) captureChild(nested,origin,inner.body,embedded.children);
      } else warn('嵌入文档保留边界，内部图层无法读取：'+tag);
      return embedded;
    }
    var style = getComputedStyle(element);
    if (!visible(element, style)) return null;
    var rect = rectOf(element);
    if (style.display === 'contents' || (!rect.width && !rect.height)) {
      var flattened = [];
      var flat = snapshotState && tag==='slot' ? element.assignedNodes({flatten:true}) : [];
      if (!flat.length) flat=(snapshotState && element.shadowRoot || element).childNodes;
      for (var f of flat) captureChild(f, parentRect, element, flattened);
      return flattened;
    }
    if (tag === 'svg') return svgSpec(element, rect, parentRect);
    if (tag === 'img' && element.complete && element.naturalWidth) return imageSpec(element, rect, parentRect);
    if (tag === 'canvas' || (tag === 'video' && element.readyState >= 2)) return imageSpec(element, rect, parentRect);
    var pos = relative(rect, parentRect);
    var spec = { kind: 'frame', name: nameFor(element), x: pos.x, y: pos.y,
      width: rounded(rect.width), height: rounded(rect.height), children: [] };
    var stack = style.position !== 'static' ? parseInt(style.zIndex, 10) : 0;
    if (isFinite(stack) && stack !== 0) spec.__stack = stack;
    decoration(spec, style);
    if (backgroundNodes && spec.background && /^rgba\(/.test(spec.background) &&
        rect.width >= 12 && rect.height >= 12 && rect.right > 0 && rect.bottom > 0 &&
        rect.left < window.innerWidth && rect.top < window.innerHeight && style.backgroundImage === 'none') {
      var channels = spec.background.slice(5, -1).split(',').map(function (part) { return parseFloat(part); });
      if (channels.length === 4 && channels.every(isFinite) && channels[3] > 0 && channels[3] < 1 &&
          channels.slice(0, 3).some(function (channel) { return channel > 0 && channel < 255; })) {
        spec.backgroundProbeIndex = backgroundNodes.length;
        spec.backgroundProbeColor = spec.background;
        spec.backgroundProbeRect = [rounded(rect.left), rounded(rect.top), rounded(rect.width), rounded(rect.height)];
        backgroundNodes.push(element);
      }
    }
    overflow(spec, style, element);
    var borderRect = snappedBorderRect(element, style, rect);
    var childRect = borderRect || rect;
    if (borderRect) {
      var snappedPos = relative(borderRect, parentRect);
      spec.x = snappedPos.x;
      spec.y = snappedPos.y;
      spec.width = rounded(borderRect.width);
      spec.height = rounded(borderRect.height);
    }
    if (style.backgroundImage && style.backgroundImage !== 'none') {
      var gradients = nativeBackgroundGradients(style, rect, element);
      if (gradients) spec.backgroundGradients = gradients;
      else {
        var backgroundImage = backgroundImageSpec(style, rect, spec.name, element);
        if (backgroundImage) spec.children.push(backgroundImage);
      }
      if (spec.radius) spec.clip = true;
    }
    var before = pseudoSpec(element, '::before', rect, style);
    offsetPseudo(before, rect, childRect);
    if (before) spec.children.push(before);
    if (/^(input|textarea|select)$/.test(tag)) {
      if (snapshotState) controlAppearance(element,spec,style);
      orderChildren(spec.children); return spec;
    }
    if (element.isContentEditable && !snapshotState) return spec;
    var subtree = snapshotState && element.shadowRoot || element;
    var children = snapshotState && tag==='slot' ? element.assignedNodes({flatten:true}) : [];
    if (!children.length) children = subtree.childNodes;
    for (var child of children) captureChild(child, childRect, element, spec.children);
    var after = pseudoSpec(element, '::after', rect, style);
    offsetPseudo(after, rect, childRect);
    if (after) spec.children.push(after);
    if (borderRect && /^(hidden|clip)$/.test(style.overflowX) && /^(hidden|clip)$/.test(style.overflowY) &&
        spec.radii && spec.children.length === 1 && element.querySelector(':scope > img') &&
        (!style.overflowClipMargin || style.overflowClipMargin === '0px') && ['Right', 'Bottom', 'Left'].every(function (side) {
          return px(style['border' + side + 'Width']) === spec.strokeWidth;
        })) {
      spec.imagePaddingClip = true;
      if (['Right', 'Bottom', 'Left'].every(function (side) {
        return style['border' + side + 'Color'] === style.borderTopColor;
      })) spec.borderUniformColor = true;
    }
    orderChildren(spec.children);
    return spec;
  }
  var page = document.documentElement;
  var body = document.body;
  if (!body) throw new Error('This page has no body to capture');
  var documentWidth = Math.max(page.scrollWidth, body.scrollWidth, window.innerWidth);
  var documentHeight = Math.max(page.scrollHeight, body.scrollHeight, window.innerHeight);
  var origin = { left: -window.scrollX, top: -window.scrollY };
  var root = { kind: 'frame', name: 'Page', x: 0, y: 0,
    width: documentWidth, height: documentHeight, children: [] };
  var pageStyle = getComputedStyle(body);
  if (pageStyle.backgroundColor && pageStyle.backgroundColor !== 'rgba(0, 0, 0, 0)') root.background = pageStyle.backgroundColor;
  if (pageStyle.backgroundImage && pageStyle.backgroundImage !== 'none') {
    var bodyRect = rectOf(body);
    var canvasWidth = Math.abs(bodyRect.width - documentWidth) < 0.01 ||
      documentWidth === window.innerWidth && Math.abs(bodyRect.width - page.clientWidth) < 0.01;
    var fullPage = canvasWidth && Math.abs(bodyRect.left + window.scrollX) < 0.01 && Math.abs(bodyRect.top + window.scrollY) < 0.01 &&
      Math.abs(bodyRect.height - documentHeight) < 0.01;
    var pageGradients = fullPage ? nativeBackgroundGradients(pageStyle, bodyRect, body) : null;
    if (pageGradients) {
      for (var fill of pageGradients) for (var row of fill.gradientTransform) row[0] *= documentWidth / bodyRect.width;
      root.backgroundGradients = pageGradients;
    }
    else warn('CSS page background image omitted: unsupported canvas geometry or gradient');
  }
  var platform = String((navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || navigator.userAgent || '').toLowerCase();
  var systemFont = /android/.test(platform) ? 'Roboto' : /win/.test(platform) ? 'Segoe UI' : /mac|iphone|ipad|ipod/.test(platform) ? 'SF Pro' : 'sans-serif';
  for (var current = body.firstChild; current; current = current.nextSibling) captureChild(current, origin, body, root.children);
  orderChildren(root.children);
  await Promise.all(pendingImages);
  var capture = { format: 'web-to-figma', version: 1,
    title: document.title || location.hostname || 'Web capture',
    systemFont: systemFont,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    root: root, assets: assets, warnings: warnings };
  // Classic scrollbars occupy viewport pixels that have no corresponding DOM element.
  if (document.compatMode === 'CSS1Compat' && getComputedStyle(page).direction === 'ltr' &&
      !/both-edges/.test(getComputedStyle(page).scrollbarGutter || '')) {
    var gutterRight = window.innerWidth - page.clientWidth;
    var gutterBottom = window.innerHeight - page.clientHeight;
    var viewportGutters = {};
    if (gutterRight > 0 && gutterRight <= 48 && page.scrollHeight > page.clientHeight)
      viewportGutters.right = gutterRight;
    if (gutterBottom > 0 && gutterBottom <= 48 && page.scrollWidth > page.clientWidth)
      viewportGutters.bottom = gutterBottom;
    if (viewportGutters.right || viewportGutters.bottom) capture.viewportGutters = viewportGutters;
  }
  if (snapshotState) capture.viewport.scroll = {x:window.scrollX,y:window.scrollY};
  // The local renderer evaluates this script in a Chrome isolated world.
  // Ordinary bookmarklet execution keeps the download behavior below.
  if (window.__WEB_TO_FIGMA_RETURN_CAPTURE__ === true) return capture;
  var blob = new Blob([JSON.stringify(capture)], { type: 'application/json' });
  var url = URL.createObjectURL(blob);
  var link = document.createElement('a');
  link.href = url;
  link.download = 'web-capture-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json';
  link.style.display = 'none';
  body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
})();
