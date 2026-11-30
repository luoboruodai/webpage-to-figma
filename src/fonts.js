function fontKey(name) {
  return String(name || '').trim().toLowerCase().replace(/[\s_.-]+/g, '');
}

function cssFamilies(stack) {
  var parts = String(stack || '').match(/(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^,'"]+)+/g) || [];
  return parts.map(function (part) {
    return part.trim().replace(/^(["'])(.*)\1$/, '$2').replace(/\\([,'"\\])/g, '$1');
  }).filter(Boolean);
}

function fontTraits(style) {
  var key = fontKey(style);
  var italic = /italic|oblique/.test(key);
  var weight = 400;
  var weights = [[/thin|hairline/,100], [/extralight|ultralight/,200], [/light/,300],
    [/medium/,500], [/semibold|demibold|^demi$/,600], [/extrabold|ultrabold/,800],
    [/black|heavy/,900], [/bold/,700]];
  var numeric = key.match(/[1-9]00/);
  if (numeric) weight = Number(numeric[0]);
  else {
    var named = weights.find(function (entry) { return entry[0].test(key); });
    if (named) weight = named[1];
  }
  return { weight: weight, italic: italic };
}

function preferredStyle(style, postScriptName) {
  if (fontKey(style) !== 'regular' || !postScriptName) return style;
  var suffix = postScriptName.split('-').pop().replace(/MT$/, '');
  return /bold|italic|oblique|light|medium|heavy|thin|black/i.test(suffix) ? suffix : style;
}

async function makeFontResolver(systemFamily) {
  var byFamily = new Map();
  var loaded = new Map();
  var cache = new Map();
  var substitutions = new Set();
  var fonts = await figma.listAvailableFontsAsync();
  fonts.forEach(function (item) {
    var font = item.fontName, key = fontKey(font.family);
    if (!byFamily.has(key)) byFamily.set(key, []);
    byFamily.get(key).push(font);
  });

  function familiesFor(name) {
    var key = fontKey(name);
    if (/^(sfmono|sfnsmono|sfmonoregular)$/.test(key)) return ['SF Mono', 'Menlo'];
    if (/^(sfpro|sfns|sfuitext|sfuidisplay|applesystemuifont)$/.test(key)) return [name, 'SF Pro', 'SF Pro Text', 'SF Pro Display'];
    if (key === 'applesystem' || key === 'blinkmacsystemfont') return ['SF Pro', 'SF Pro Text', 'SF Pro Display'];
    if (key === 'systemui' || key === 'uisansserif') {
      if (systemFamily && !['systemui','sansserif','serif'].includes(fontKey(systemFamily))) return familiesFor(systemFamily);
      return ['Arial', 'Inter'];
    }
    if (key === 'sansserif') return ['Arial', 'Helvetica', 'Inter'];
    if (key === 'serif' || key === 'uiserif') return ['Times New Roman', 'Times', 'Noto Serif'];
    if (key === 'monospace' || key === 'uimonospace') return ['Menlo', 'Consolas', 'Courier New', 'Roboto Mono'];
    return [name];
  }
  function styleDistance(font, requested, target) {
    if (fontKey(font.style) === fontKey(requested)) return -1;
    var traits = fontTraits(font.style);
    var slopePenalty = traits.italic === target.italic ? 0 : 3000;
    var widthPenalty = /condensed|narrow|expanded|extended/i.test(font.style) === /condensed|narrow|expanded|extended/i.test(requested) ? 0 : 1000;
    return slopePenalty + widthPenalty + Math.abs(traits.weight - target.weight);
  }
  async function load(font) {
    var key = JSON.stringify([font.family, font.style]);
    if (loaded.has(key)) return loaded.get(key);
    var probe;
    var usable = false;
    try {
      await figma.loadFontAsync(font);
      probe = figma.createText();
      probe.visible = false;
      probe.fontName = font;
      probe.characters = 'Aa';
      usable = !probe.hasMissingFont;
    } catch (_) {
      usable = false;
    } finally {
      if (probe) probe.remove();
    }
    loaded.set(key, usable);
    return usable;
  }
  async function resolve(stack, style, painted) {
    style = style || 'Regular';
    var actual = painted && painted.familyName;
    var psName = painted && painted.postScriptName;
    var key = JSON.stringify([stack, style, actual, psName]);
    if (cache.has(key)) return cache.get(key);
    var css = cssFamilies(stack);
    var requested = preferredStyle(style, psName);
    var target = fontTraits(requested);
    var sources = (actual ? [actual] : []).concat(css);
    var original = sources[0];
    var visited = new Set();
    // The final generic is reached only after every family supplied by the page.
    sources.push('sans-serif');
    for (var i = 0; i < sources.length; i++) {
      var candidates = familiesFor(sources[i]);
      if (i === 0 && actual && psName) {
        var familyFromPS = psName.replace(/^-?\./, '').split('-')[0].replace(/(?:PS)?MT$/, '');
        if (familyFromPS) candidates = candidates.concat(familiesFor(familyFromPS));
      }
      for (var name of candidates) {
        var family = fontKey(name);
        if (visited.has(family)) continue;
        visited.add(family);
        var faces = (byFamily.get(family) || []).slice().sort(function (a, b) {
          return styleDistance(a, requested, target) - styleDistance(b, requested, target);
        });
        for (var font of faces) {
          if (!await load(font)) continue;
          var chosen = fontTraits(font.style);
          if ((i > 0 && original) || chosen.italic !== target.italic || chosen.weight !== target.weight) {
            substitutions.add((original || name) + ' ' + requested + ' → ' + font.family + ' ' + font.style);
          }
          cache.set(key, font);
          return font;
        }
      }
    }
    throw Error('Figma 无法加载网页使用的字体或其备选字体：' + (original || stack) + ' ' + style);
  }
  resolve.substitutions = substitutions;
  return resolve;
}
