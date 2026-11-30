const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('applies a measured edge to the original text only when its ink fits the sample', async () => {
  const fill = {type:'SOLID', color:{r:0.1,g:0.2,b:0.3}, opacity:0.8};
  const original = {
    type:'TEXT', characters:'新建会话', fontName:{family:'PingFang SC',style:'Medium'},
    fills:[fill], effects:[], strokes:[], opacity:0.5,
    absoluteRenderBounds:{x:112,y:211,width:28,height:12}
  };
  const sample = {left:10,top:10,width:32,height:16};
  const unselected = {...original}, decorated = {...original,effects:[{type:'INNER_SHADOW'}]};
  const cropped = {...original,absoluteRenderBounds:{x:110,y:211,width:28,height:12}};
  const mixed = {...original,fills:Symbol('mixed')};
  const lines = [original,unselected,decorated,cropped,mixed].map(node => ({node,sample}));
  const measure = async (root, eligible, count, score, prepare, accept) => {
    assert.deepEqual(Array.from(eligible, l => l.node), [original,unselected]);
    assert.equal(count, 13);
    const copy = {...original};
    prepare(copy, eligible[0], 1);
    assert.equal(copy.effects.length, 1);
    assert.equal(copy.effects[0].showShadowBehindNode, true);
    assert.equal(copy.effects[0].color.a, 1/8);
    const outer = {...original};
    prepare(outer, eligible[0], 9);
    assert.equal(outer.effects[0].showShadowBehindNode, false);
    assert.equal(outer.effects[0].color.a, 1/4);
    assert.equal(outer.effects[0].offset.x, 1/8);
    assert.equal(outer.opacity, 0.4);
    assert.equal(original.effects.length, 0);
    assert.equal(eligible[0].scoreContext.mode,'metrics');
    const base = {mismatch:515,error:39975};
    const scores = Array(count).fill(base);
    scores[1] = {mismatch:509,error:39906};
    scores[2] = {mismatch:501,error:39978};
    accept(eligible[0], {metrics:scores});
    accept(eligible[1], {metrics:Array(count).fill(base)});
  };
  const source = fs.readFileSync(path.join(__dirname,'../src/edge.js'),'utf8');
  const calibrate = vm.runInNewContext(source+'\ncalibrateInkEdges',{measureInkVariants:measure});
  await calibrate({x:100,y:200}, lines, () => {});
  assert.equal(original.type,'TEXT');
  assert.equal(original.characters,'新建会话');
  assert.equal(original.fontName.family,'PingFang SC');
  assert.equal(original.fills[0].color,fill.color);
  assert.equal(original.fills[0].opacity,1);
  assert.equal(original.opacity,0.4);
  assert.equal(original.effects[0].radius,0);
  assert.equal(original.effects[0].offset.x,1/8);
  assert.equal(unselected.fills[0],fill);
  assert.equal(unselected.effects.length,0);
});

test('accepts a new outer edge only when it beats the best old edge without increasing RGB error', async () => {
  const source = fs.readFileSync(path.join(__dirname,'../src/edge.js'),'utf8');
  const run = async (newScore) => {
    const node = {type:'TEXT', fills:[{type:'SOLID',color:{r:0,g:0,b:0},opacity:0.9}],
      effects:[],strokes:[],opacity:1,absoluteRenderBounds:{x:12,y:12,width:12,height:10}};
    const line = {node,sample:{left:10,top:10,width:20,height:16}};
    const measure = async (root, eligible, count, score, prepare, accept) => {
      assert.equal(count,13);
      const base = {mismatch:515,error:39975};
      const metrics = Array(count).fill(base);
      metrics[1] = {mismatch:509,error:39906};
      metrics[9] = newScore;
      accept(eligible[0], {metrics});
    };
    const calibrate = vm.runInNewContext(source+'\ncalibrateInkEdges',{measureInkVariants:measure});
    await calibrate({x:0,y:0},[line],()=>{});
    return node;
  };
  const worseError = await run({mismatch:508,error:39907});
  assert.equal(worseError.effects[0].showShadowBehindNode,true);
  assert.equal(worseError.effects[0].color.a,1/8);

  const betterSameCount = await run({mismatch:509,error:39905});
  assert.equal(betterSameCount.effects[0].showShadowBehindNode,false);
  assert.equal(betterSameCount.effects[0].color.a,1/4);

  const betterCount = await run({mismatch:508,error:39906});
  assert.equal(betterCount.effects[0].showShadowBehindNode,false);
  assert.equal(betterCount.effects[0].offset.x,1/8);
});

function innerInkLine(effect) {
  const fill = {type:'SOLID',color:{r:0.1,g:0.2,b:0.3},opacity:1};
  const node = {
    type:'TEXT',characters:'营销推广',fontName:{family:'PingFang SC',style:'Regular'},
    fills:[fill],effects:effect ? [effect] : [],strokes:[],opacity:0.8,
    letterSpacing:{unit:'PIXELS',value:0},
    absoluteTransform:[[1,0,112],[0,1,211]],
    absoluteRenderBounds:{x:112,y:211,width:28,height:12}
  };
  const sample = {left:10,top:10,width:32,height:16,
    background:[251,250,249],pixels:'A'.repeat(32*16*4)};
  return {node,sample,spec:{fontSize:14}};
}

function outerInkEffect() {
  return {type:'DROP_SHADOW',visible:true,blendMode:'NORMAL',
    showShadowBehindNode:false,offset:{x:1/8,y:0},radius:0,spread:0,
    color:{r:0.1,g:0.2,b:0.3,a:1/4}};
}

function innerCalibration(measure) {
  const inkSource = fs.readFileSync(path.join(__dirname,'../src/ink.js'),'utf8');
  const edgeSource = fs.readFileSync(path.join(__dirname,'../src/edge.js'),'utf8');
  const canMeasureInk = vm.runInNewContext(inkSource+'\ncanMeasureInk');
  const cjkInkContext = vm.runInNewContext(inkSource+'\ncjkInkContext');
  return vm.runInNewContext(edgeSource+'\ncalibrateInnerInkEdges',
    {measureInkVariants:measure,canMeasureInk,cjkInkContext});
}

test('scores 16 inner shadows and two exclusive outer alpha variants in one pass', async () => {
  const line = innerInkLine(outerInkEffect());
  const originalEffect = line.node.effects[0], originalFill = line.node.fills[0];
  const measure = async (root, eligible, count, score, prepare, accept) => {
    assert.equal(eligible.length,1);
    assert.equal(count,25);
    assert.equal(eligible[0].scoreContext.mode,'metrics');
    const first = {...line.node,effects:[originalEffect]};
    prepare(first,eligible[0],1);
    assert.equal(first.effects.length,2);
    assert.equal(first.effects[1].type,'INNER_SHADOW');
    assert.equal(first.effects[1].offset.x,1/8);
    assert.equal(first.effects[1].color.a,1/4);
    assert.equal(first.effects[1].color.r,251/255);
    const larger = {...line.node,effects:[originalEffect]};
    prepare(larger,eligible[0],9);
    assert.equal(larger.effects[1].offset.x,1/2);
    assert.equal(larger.effects[1].color.a,1/8);
    const alpha = {...line.node,effects:[originalEffect]};
    prepare(alpha,eligible[0],17);
    assert.equal(alpha.effects.length,1);
    assert.equal(alpha.effects[0].color.a,9/32);
    const secondAlpha = {...line.node,effects:[originalEffect]};
    prepare(secondAlpha,eligible[0],18);
    assert.equal(secondAlpha.effects[0].color.a,5/16);
    assert.equal(line.node.effects[0],originalEffect);
    const metrics = Array.from({length:count},() => ({mismatch:100,error:1000}));
    metrics[1] = {mismatch:90,error:990};
    metrics[9] = {mismatch:80,error:1001}; // Better count cannot increase color error.
    metrics[17] = {mismatch:88,error:985};
    metrics[18] = {mismatch:85,error:990};
    accept(eligible[0],{metrics});
  };
  const calibrate = innerCalibration(measure);
  await calibrate({x:100,y:200},[line],()=>{});
  assert.equal(line.node.effects.length,1);
  assert.equal(line.node.effects[0].type,'DROP_SHADOW');
  assert.equal(line.node.effects[0].color.a,5/16);
  assert.equal(line.node.fills[0],originalFill);
  assert.equal(line.node.opacity,0.8);
  assert.equal(line.node.letterSpacing.value,0);
  assert.equal(line.node.characters,'营销推广');
});

test('applies inner shadow after the calibrated outer edge when it wins', async () => {
  const line = innerInkLine(outerInkEffect());
  const originalOuter = line.node.effects[0];
  const measure = async (root, eligible, count, score, prepare, accept) => {
    const metrics = Array.from({length:count},() => ({mismatch:100,error:1000}));
    metrics[4] = {mismatch:89,error:999};
    metrics[17] = {mismatch:91,error:995};
    accept(eligible[0],{metrics});
  };
  const calibrate = innerCalibration(measure);
  await calibrate({x:100,y:200},[line],()=>{});
  assert.equal(line.node.effects.length,2);
  assert.equal(line.node.effects[0],originalOuter);
  assert.equal(line.node.effects[1].type,'INNER_SHADOW');
  assert.equal(line.node.effects[1].offset.y,-1/8);
});

test('skips legacy or uncertain text, and never accepts a nonimproving trial', async () => {
  const valid = innerInkLine();
  const old = innerInkLine(); delete old.sample.pixels;
  const rotated = innerInkLine(); rotated.node.absoluteTransform[0][1] = 0.1;
  const unknown = innerInkLine({type:'INNER_SHADOW'});
  const mixed = innerInkLine(); mixed.node.fills = Symbol('mixed');
  const outside = innerInkLine(); outside.node.absoluteRenderBounds.x = 110;
  const measure = async (root, eligible, count, score, prepare, accept) => {
    assert.equal(eligible.length,1);
    assert.equal(eligible[0].node,valid.node);
    assert.equal(count,25);
    const metrics = Array.from({length:count},() => ({mismatch:100,error:1000}));
    metrics[1] = {mismatch:99,error:1001};
    metrics[2] = {mismatch:100,error:900};
    metrics[17] = {mismatch:90,error:900}; // No existing outer effect.
    accept(eligible[0],{metrics});
  };
  const calibrate = innerCalibration(measure);
  await calibrate({x:100,y:200},[valid,old,rotated,unknown,mixed,outside],()=>{});
  assert.equal(valid.node.effects.length,0);
});

function fullWidthInkLine() {
  const line = innerInkLine(outerInkEffect());
  const node = line.node;
  node.characters = '新建会话';
  node.x = 12;
  node.paragraphIndent = 0;
  node.width = 56;
  node.height = 20;
  node.textAutoResize = 'WIDTH_AND_HEIGHT';
  node.absoluteRenderBounds = {x:112,y:211,width:56,height:16};
  node.getRangeLetterSpacing = () => ({unit:'PIXELS',value:0});
  node.rangeSpacing = [];
  node.setRangeLetterSpacing = function(start,end,value) {
    this.rangeSpacing.push({start,end,value});
  };
  line.sample = {left:10,top:10,width:64,height:24,
    background:[251,250,249],pixels:'A'.repeat(64*24*4)};
  line.spec = {fontSize:14,width:56,textAlign:'LEFT'};
  return line;
}

test('selects a first-character microshift with unchanged native text dimensions', async () => {
  const line = fullWidthInkLine(), outer = line.node.effects[0];
  const measure = async (root, eligible, count, score, prepare, accept) => {
    assert.equal(count,25);
    assert.equal(eligible[0].glyphEligible,true);
    const copy = {...line.node,rangeSpacing:[]};
    prepare(copy,eligible[0],19);
    assert.equal(copy.x,12-1/16);
    assert.deepEqual(copy.rangeSpacing.map(item => item.value.value),[1/16,-1/16]);
    assert.equal(copy.visible,undefined);
    const metrics = Array.from({length:count},() => ({mismatch:100,error:1000}));
    metrics[19] = {mismatch:99,error:990};
    metrics[21] = {mismatch:98,error:1001};
    accept(eligible[0],{metrics});
  };
  await innerCalibration(measure)({x:100,y:200},[line],()=>{});
  assert.equal(line.node.x,12-1/16);
  assert.deepEqual(line.node.rangeSpacing.map(item => item.value.value),[1/16,-1/16]);
  assert.equal(line.node.effects[0],outer);
  assert.equal(line.node.width,56);
  assert.equal(line.node.characters,'新建会话');
});

test('preserves the text box when a measured paragraph indent wins on a clipped sheet', async () => {
  const line = fullWidthInkLine();
  const measure = async (root, eligible, count, score, prepare, accept) => {
    const copy = {...line.node,absoluteRenderBounds:null,rangeSpacing:[]};
    prepare(copy,eligible[0],23);
    assert.equal(copy.paragraphIndent,-1/16);
    assert.equal(copy.x,12);
    assert.equal(eligible[0].invalidGlyph[23],undefined);
    const metrics = Array.from({length:count},() => ({mismatch:100,error:1000}));
    metrics[23] = {mismatch:99,error:980};
    accept(eligible[0],{metrics});
  };
  await innerCalibration(measure)({x:100,y:200},[line],()=>{});
  assert.equal(line.node.width,56);
  assert.equal(line.node.x,12);
  assert.equal(line.node.paragraphIndent,-1/16);
});

test('rejects width growth and existing per-character tracking', async () => {
  const line = fullWidthInkLine();
  const tracked = fullWidthInkLine();
  tracked.node.getRangeLetterSpacing = index => ({unit:'PIXELS',value:index === 0 ? 1/16 : 0});
  const measure = async (root, eligible, count, score, prepare, accept) => {
    assert.equal(eligible.length,2);
    assert.equal(eligible[0].glyphEligible,true);
    assert.equal(eligible[1].glyphEligible,false);
    const copy = {...line.node,rangeSpacing:[],setRangeLetterSpacing(start,end,value) {
      this.rangeSpacing.push({start,end,value});
      this.width = 57;
    }};
    prepare(copy,eligible[0],19);
    assert.equal(eligible[0].invalidGlyph[19],true);
    assert.equal(copy.visible,false);
    const metrics = Array.from({length:count},() => ({mismatch:100,error:1000}));
    metrics[19] = {mismatch:90,error:900};
    accept(eligible[0],{metrics});
    accept(eligible[1],{metrics});
  };
  await innerCalibration(measure)({x:100,y:200},[line,tracked],()=>{});
  assert.equal(line.node.rangeSpacing.length,0);
  assert.equal(tracked.node.rangeSpacing.length,0);
});
