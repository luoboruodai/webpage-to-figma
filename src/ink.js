var inkOffsets = [
  [0, 0], [0, -1/16], [0, 1/16], [0, -1/8], [0, 1/8], [0, -3/16], [0, 3/16],
  [-1/16, 0], [1/16, 0], [-1/8, 0], [1/8, 0], [-1/16, -1/8], [1/16, -1/8],
  [-1/8, -1/8], [1/8, -1/8], [-1/8, 1/8], [1/8, 1/8]
];

function canMeasureInk(node, root, sample) {
  if (!(sample && [sample.left, sample.top, sample.width, sample.height].every(Number.isInteger) &&
    sample.width > 0 && sample.width <= 640 && sample.height > 0 && sample.height <= 96 &&
    Array.isArray(sample.background) && sample.background.length === 3 &&
    sample.background.every(function (v) { return Number.isInteger(v) && v >= 0 && v <= 255; }) &&
    typeof sample.pixels === 'string' && sample.pixels.length === sample.width * sample.height * 4)) return false;
  var bounds = node.absoluteRenderBounds;
  if (!bounds) return false;
  var left = bounds.x - root.x - sample.left, top = bounds.y - root.y - sample.top;
  return left >= 3/16 && top >= 3/16 &&
    left + bounds.width <= sample.width - 3/16 && top + bounds.height <= sample.height - 3/16;
}

// One 1x native sampling board serves placement, spacing and edge trials.
async function measureInkVariants(root, lines, variantCount, score, prepareCopy, acceptChoice) {
  var index = 0;
  while (index < lines.length) {
    var rows = [], width = 1, height = 0;
    while (index < lines.length) {
      var line = lines[index], sample = line.sample;
      var columns = Math.min(variantCount, Math.max(1, Math.floor(2048 / sample.width)));
      var rowHeight = Math.ceil(variantCount / columns) * sample.height;
      if (rows.length && height + rowHeight > 768) break;
      rows.push({line: line, columns: columns, top: height});
      width = Math.max(width, columns * sample.width);
      height += rowHeight;
      index++;
    }
    var sheet = figma.createFrame();
    var removeSheet = function () { if (!sheet.removed) sheet.remove(); };
    figma.on('close', removeSheet);
    try {
      root.appendChild(sheet);
      sheet.name = '文字位置测量';
      sheet.resize(width, height);
      sheet.x = 0;
      sheet.y = -height - 8;
      sheet.clipsContent = true;
      var samples = [];
      for (var row of rows) {
        var item = row.line, s = item.sample;
        var stripe = figma.createFrame();
        sheet.appendChild(stripe);
        stripe.resize(row.columns * s.width, Math.ceil(variantCount / row.columns) * s.height);
        stripe.x = 0;
        stripe.y = row.top;
        stripe.clipsContent = true;
        stripe.fills = [{type:'SOLID', color:{r:s.background[0]/255, g:s.background[1]/255, b:s.background[2]/255}}];
        var position = item.node.absoluteTransform;
        var localX = position[0][2] - root.x - s.left;
        var localY = position[1][2] - root.y - s.top;
        for (var j = 0; j < variantCount; j++) {
          var copy = item.node.clone();
          stripe.appendChild(copy);
          copy.x = (j % row.columns) * s.width + localX;
          copy.y = Math.floor(j / row.columns) * s.height + localY;
          prepareCopy(copy, item, j);
        }
        samples.push(Object.assign({top:row.top, columns:row.columns,
          width:s.width, height:s.height, pixels:s.pixels}, item.scoreContext || {}));
      }
      var png = await sheet.exportAsync({format:'PNG', constraint:{type:'SCALE',value:1}, useAbsoluteBounds:true});
      var choices = await score(png, samples, variantCount);
      if (!Array.isArray(choices) || choices.length !== rows.length) throw Error('无法读取文字对照结果');
      for (var i = 0; i < rows.length; i++) acceptChoice(rows[i].line, choices[i]);
    } finally {
      figma.off('close', removeSheet);
      removeSheet();
    }
  }
}

function cjkInkContext(line, root) {
  var node = line.node, spec = line.spec, sample = line.sample;
  if (!spec || typeof node.setRangeLetterSpacing !== 'function' ||
      !/^[\u3400-\u9fff]{2,12}$/.test(node.characters) ||
      !Number.isFinite(spec.fontSize) || spec.fontSize < 10 || spec.fontSize > 18 ||
      Math.abs(spec.width - spec.fontSize * node.characters.length) > 0.25 ||
      (spec.letterSpacing != null && Math.abs(spec.letterSpacing) > 1e-6) ||
      (spec.fontRuns && (spec.fontRuns.length > 1 ||
        (spec.fontRuns.length === 1 &&
          (spec.fontRuns[0].start !== 0 || spec.fontRuns[0].end !== node.characters.length)))) ||
      (spec.textAlign && spec.textAlign !== 'LEFT') ||
      node.textAutoResize !== 'WIDTH_AND_HEIGHT') return null;
  var position = node.absoluteTransform;
  return {mode:'placement-cjk', charCount:node.characters.length,
    charStart:position[0][2] - root.x - sample.left, charAdvance:spec.fontSize,
    background:sample.background, offsets:inkOffsets};
}

function applyCjkSpacing(node, proposal) {
  var choices = proposal.choices, baseX = inkOffsets[proposal.placement][0];
  var shifts = choices.map(function (choice) { return inkOffsets[choice][0] - baseX; });
  node.x += shifts[0];
  for (var i = 0; i < shifts.length; i++) {
    var next = i + 1 < shifts.length ? shifts[i + 1] : 0;
    node.setRangeLetterSpacing(i, i + 1, {unit:'PIXELS', value:next - shifts[i]});
  }
}

async function calibrateTextInk(root, lines, score) {
  var proposals = [];
  for (var line of lines) line.scoreContext = cjkInkContext(line, root);
  await measureInkVariants(root, lines, inkOffsets.length, score,
    function (copy, line, variant) {
      copy.x += inkOffsets[variant][0];
      copy.y += inkOffsets[variant][1];
    }, function (line, result) {
      var choice = typeof result === 'number' ? result : result && result.placement;
      if (!Number.isInteger(choice) || choice < 0 || choice >= inkOffsets.length) return;
      if (choice) {
        line.node.x += inkOffsets[choice][0];
        line.node.y += inkOffsets[choice][1];
      }
      if (result && Array.isArray(result.chars) && result.chars.length === line.node.characters.length &&
          inkOffsets[choice][1] === 0 && result.chars.some(function (part) { return part !== choice; })) {
        proposals.push({line:line, placement:choice, choices:result.chars});
      }
    });
  if (!proposals.length) return;
  var trials = proposals.map(function (proposal) {
    return {node:proposal.line.node, sample:proposal.line.sample,
      scoreContext:{mode:'metrics'}, proposal:proposal};
  });
  await measureInkVariants(root, trials, 2, score,
    function (copy, trial, variant) {
      if (variant === 1) {
        applyCjkSpacing(copy, trial.proposal);
        // The last character's tracking cancels the earlier advance changes.
        var right = copy.x - trial.sample.width + copy.width;
        var position = trial.node.absoluteTransform;
        var originalRight = position[0][2] - root.x - trial.sample.left + trial.node.width;
        if (Math.abs(right - originalRight) > 1/16) trial.invalidWidth = true;
      }
    }, function (trial, result) {
      if (trial.invalidWidth || !result || !Array.isArray(result.metrics) || result.metrics.length !== 2) return;
      var before = result.metrics[0], after = result.metrics[1];
      if (!before || !after || !Number.isFinite(before.mismatch) || !Number.isFinite(before.error) ||
          !Number.isFinite(after.mismatch) || !Number.isFinite(after.error) ||
          after.mismatch > before.mismatch || after.error > before.error ||
          (after.mismatch === before.mismatch && after.error === before.error)) return;
      applyCjkSpacing(trial.node, trial.proposal);
    });
}
