const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const capture = fs.readFileSync(path.join(__dirname, '../src/capture.js'), 'utf8');
const helpers = capture.slice(capture.indexOf('  function gradientParts('), capture.indexOf('  function backgroundImageSpec('));
const context = vm.createContext({px: value => parseFloat(value) || 0, getComputedStyle: element => element.style});
vm.runInContext(helpers, context);
const {nativeGradient, nativeBackgroundGradients} = context;
const css = 'rgb(255, 0, 0), rgb(0, 0, 255)';
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);
function gradientAt(fill, u, v) {
  const row = fill.gradientTransform[0];
  return row[0] * u + row[1] * v + row[2];
}
function style(overrides = {}) {
  return Object.assign({width:'200px',height:'100px',boxSizing:'border-box',backgroundImage:`linear-gradient(90deg, ${css})`,
    backgroundSize:'auto',backgroundAttachment:'scroll',backgroundOrigin:'padding-box',backgroundClip:'border-box',backgroundBlendMode:'normal',
    transform:'none',rotate:'none',scale:'none',perspective:'none'}, overrides);
}
function captured(overrides) {
  const computed = style(overrides);
  return nativeBackgroundGradients(computed, {width:200,height:100}, {style:computed,parentElement:null});
}

test('maps cardinal CSS directions and rectangular corner directions to native gradient coordinates', () => {
  for (const [direction, start, end] of [['90deg',[0,.5],[1,.5]], ['0deg',[.5,1],[.5,0]],
    ['to bottom',[.5,0],[.5,1]], ['to left',[1,.5],[0,.5]], ['to bottom right',[0,0],[1,1]]]) {
    const fill = nativeGradient(`linear-gradient(${direction}, ${css})`, 200, 100);
    close(gradientAt(fill, ...start), 0);
    close(gradientAt(fill, ...end), 1);
    close(gradientAt(fill, .5, .5), .5);
  }
});

test('supports px stops, distributed omitted stops, hard stops and positions outside the box', () => {
  const fill = nativeGradient('linear-gradient(90deg, rgb(255, 0, 0) -100px, rgb(0, 255, 0) 50px 100px, rgb(0, 0, 255) 300px)', 200, 100);
  assert.deepEqual(Array.from(fill.gradientStops, s => s.position), [0,.25,.5,1]);
  close(fill.gradientStops[0].color.r, 1 / 3);
  close(fill.gradientStops[0].color.g, 2 / 3);
  close(fill.gradientStops.at(-1).color.g, .5);
  const omitted = nativeGradient('linear-gradient(rgb(255, 0, 0), rgb(0, 255, 0), rgb(0, 0, 255))', 200, 100);
  assert.ok(omitted.gradientStops.some(stop => stop.position === .5 && stop.color.g === 1));
  const hard = nativeGradient('linear-gradient(rgb(255, 0, 0) 50%, rgb(0, 0, 255) 50%)', 200, 100);
  assert.equal(hard.gradientStops.filter(stop => stop.position === .5).length, 2);
});

test('preserves transparent-stop hue and samples partial-alpha premultiplied interpolation', () => {
  const transparent = nativeGradient('linear-gradient(rgb(255, 255, 255), rgba(0, 0, 0, 0))', 200, 100);
  assert.ok(transparent.gradientStops.every(stop => stop.color.r === 1 && stop.color.g === 1 && stop.color.b === 1));
  const varied = nativeGradient('linear-gradient(rgba(255, 0, 0, .25), rgba(0, 0, 255, .75))', 200, 100);
  const middle = varied.gradientStops.find(stop => stop.position === .5);
  close(middle.color.r, .25);
  close(middle.color.b, .75);
  close(middle.color.a, .5);
  const clearMiddle = nativeGradient('linear-gradient(rgb(255, 0, 0), rgba(0, 0, 0, 0) 50%, rgb(0, 0, 255))', 200, 100);
  const clear = clearMiddle.gradientStops.filter(stop => stop.position === .5);
  assert.equal(clear.length, 2);
  assert.equal(clear[0].color.r, 1);
  assert.equal(clear[1].color.b, 1);
});

test('radial paint maps its center, radii and CSS default ellipse onto Figma radial space', () => {
  const circle = nativeGradient(`radial-gradient(circle 50px at 25% 40%, ${css})`, 200, 100);
  close(gradientAt(circle, .25, .4), .5);
  close(gradientAt(circle, .5, .4), 1);
  const y = circle.gradientTransform[1];
  close(y[0] * .25 + y[1] * .9 + y[2], 1);
  const ellipse = nativeGradient(`radial-gradient(${css})`, 200, 100);
  const [a, b] = ellipse.gradientTransform;
  close(Math.hypot(a[0] + a[1] + a[2] - .5, b[0] + b[1] + b[2] - .5), .5);
});

test('background geometry retains half turns, border origin and stacked layer order', () => {
  const flipped = captured({transform:'matrix(-1, 0, 0, -1, 0, 0)'})[0];
  close(gradientAt(flipped, 0, .5), 1);
  close(gradientAt(flipped, 1, .5), 0);
  const bordered = captured({borderLeftWidth:'10px',borderRightWidth:'10px'})[0];
  close(gradientAt(bordered, .05, .5), 0);
  close(gradientAt(bordered, .95, .5), 1);
  const layered = captured({backgroundImage:`linear-gradient(90deg, ${css}), radial-gradient(${css})`,
    backgroundClip:'border-box, border-box',backgroundBlendMode:'normal, normal'});
  assert.deepEqual(Array.from(layered, fill => fill.type), ['GRADIENT_LINEAR','GRADIENT_RADIAL']);
});

test('unsupported geometry and interpolation retain the established fallback path', () => {
  assert.equal(nativeGradient(`linear-gradient(in oklab, ${css})`, 200, 100), null);
  assert.equal(nativeGradient(`conic-gradient(${css})`, 200, 100), null);
  assert.equal(nativeGradient('linear-gradient(rgb(255, 0, 0), 25%, rgb(0, 0, 255))', 200, 100), null);
  assert.equal(captured({backgroundSize:'50px 50px'}), null);
  assert.equal(captured({backgroundClip:'text'}), null);
  assert.equal(captured({transform:'matrix(0, 1, -1, 0, 0, 0)'}), null);
});
