const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function mockFigma() {
  const page = { children: [], selection: [], appendChild(node) { this.children.push(node); node.parent = this; } };
  function node(type) {
    const item = { type, name: '', x: 0, y: 0, width: 1, height: 1, visible: true, opacity: 1, children: [], removed: false,
      resize(width, height) { this.width = width; this.height = height; },
      appendChild(child) {
        if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1);
        this.children.push(child); child.parent = this;
      },
      remove() {
        this.removed = true;
        if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1);
        this.children.forEach(child => { child.removed = true; });
      } };
    if (type === 'FRAME' || type === 'RECTANGLE') {
      for (const side of ['Top','Right','Bottom','Left']) item['stroke' + side + 'Weight'] = 0;
    }
    if (type === 'FRAME') {
      item.effects = [];
      item.strokes = [];
      item.topLeftRadius = 0;
      let direction = 'NONE';
      Object.defineProperty(item, 'overflowDirection', {
        get() { return direction; },
        set(value) {
          assert.ok(['NONE', 'VERTICAL', 'HORIZONTAL', 'BOTH'].includes(value), 'invalid Figma scroll enum');
          direction = value;
        }
      });
    }
    if (type === 'TEXT') {
      item.effects = [];
      item.strokes = [];
      item.fontRanges = [];
      item.setRangeFontName = (start, end, font) => item.fontRanges.push({start, end, font});
      item.setRangeHyperlink = (start, end, target) => { item.link = {start, end, target}; };
    }
    page.appendChild(item);
    return item;
  }
  const figma = { currentPage: page, on() {}, off() {},
    viewport: { scrollAndZoomIntoView(nodes) { this.last = nodes; } },
    createFrame: () => node('FRAME'),
    createText: () => node('TEXT'),
    createRectangle: () => node('RECTANGLE'),
    createNodeFromSvg: () => node('SVG'),
    createImage: bytes => { assert.ok(bytes instanceof Uint8Array); return { hash: 'image-hash' }; },
    loadFontAsync: async () => {} };
  return figma;
}

function importer(figma) {
  const source = ['ink.js','edge.js','import.js'].map(file => fs.readFileSync(path.join(__dirname, '../src', file), 'utf8')).join('\n');
  return vm.runInNewContext(source + '\nimportWebCapture', { figma, Uint8Array, isFinite, Array, String, Number, Math });
}

function document() {
  return { format: 'web-to-figma', version: 1, title: 'Example', viewport: { width: 800, height: 600 },
    assets: { icon: 'data:image/png;base64,iVBORw0KGgo=' },
    root: { kind: 'frame', name: 'Page', x: 0, y: 0, width: 1000, height: 900, background: 'rgb(255, 255, 255)', children: [
      { kind: 'frame', name: 'Card', x: 20, y: 30, width: 300, height: 200, clip: true, scroll: 'VERTICAL', children: [
        { kind: 'text', name: 'Title', x: 10, y: 12, width: 120, height: 24, characters: 'Hello', fontFamily: 'Inter, sans-serif', fontStyle: 'Bold', fontSize: 20, color: 'rgb(0, 0, 0)', autoWidth: true, url: 'https://example.com/' },
        { kind: 'image', name: 'Icon', x: 10, y: 48, width: 40, height: 40, asset: 'icon' },
        { kind: 'svg', name: 'Vector', x: 60, y: 48, width: 40, height: 40, svg: '<svg></svg>' }
      ] }
    ] } };
}

test('imports editable node kinds beside existing artwork', async () => {
  const figma = mockFigma();
  const existing = figma.createFrame(); existing.x = 100; existing.width = 400;
  const progress = [];
  const result = await importer(figma)(document(), async () => ({ family: 'Inter', style: 'Bold' }), message => progress.push(message));
  assert.equal(result.root.x, 620);
  assert.equal(result.root.width, 800);
  assert.equal(result.root.height, 600);
  assert.equal(result.root.overflowDirection, 'BOTH');
  const content = result.root.children[0];
  assert.equal(content.width, 1000);
  assert.equal(content.height, 900);
  const card = content.children[0];
  assert.equal(card.overflowDirection, 'VERTICAL');
  assert.equal(card.children[0].characters, 'Hello');
  assert.equal(card.children[0].textAutoResize, 'WIDTH_AND_HEIGHT');
  assert.equal(card.children[0].link.target.value, 'https://example.com/');
  assert.equal(card.children[1].fills[0].imageHash, 'image-hash');
  assert.equal(card.children[2].type, 'SVG');
  assert.equal(progress.length, 4);
});

test('uses vertical scroll for a full-width page taller than its viewport', async () => {
  const figma = mockFigma();
  const doc = document();
  doc.root.width = doc.viewport.width;
  const result = await importer(figma)(doc, async () => ({ family: 'Inter', style: 'Bold' }));
  assert.equal(result.root.overflowDirection, 'VERTICAL');
});

test('clips a sampled cover to the rounded padding edge without resampling its straight edges', async () => {
  const figma = mockFigma();
  const doc = document();
  const card = doc.root.children[0];
  const img = card.children[1];
  Object.assign(img, {displayAsset: 'icon', displayBox: {x: -0.33, y: 1, width: 245, height: 325}});
  Object.assign(card, {imagePaddingClip: true, width: 245, height: 326, strokeWidth: 1,
    radii: [16, 16, 8, 0], children: [img]});
  const {root} = await importer(figma)(doc, async () => ({family: 'Inter', style: 'Regular'}));
  const clip = root.children[0].children[0].children[0];
  assert.equal(clip.clipsContent, true);
  assert.equal(clip.width, 244);
  assert.equal(clip.height, 324);
  assert.ok(Math.abs(clip.x - 0.67) < 1e-5);
  const diagonal = 2 - Math.SQRT2;
  assert.ok(Math.abs(clip.x + clip.topLeftRadius * diagonal - (1 + 15 * diagonal)) < 1e-6);
  assert.ok(Math.abs(clip.topRightRadius * diagonal - (15 * diagonal + 0.67)) < 1e-6);
  assert.ok(Math.abs(clip.bottomRightRadius * diagonal - (7 * diagonal + 0.67)) < 1e-6);
  assert.equal(clip.bottomLeftRadius, 0);
  assert.equal(clip.children[0].x, -1);
  assert.equal(clip.children[0].y, 0);
  assert.equal(clip.children[0].fills.length, 2);
});

test('keeps fractional CSS card edges as editable native strips over a proven white backdrop', async () => {
  const figma = mockFigma();
  const doc = document();
  doc.viewport = {width:1440,height:900};
  doc.root.width = 1440;
  doc.root.height = 900;
  const card = (x, background, leftCoverage, rightCoverage) => ({kind:'frame', name:'Cover card', x, y:612, width:245, height:326,
    background, stroke:'rgba(0, 0, 0, 0.13)', strokeWidth:1, radii:[16,16,16,16],
    clip:true, imagePaddingClip:true, borderUniformColor:true,
    verifiedBorderEdges:[{side:'left',top:15,bottom:281,coverage:leftCoverage},
      {side:'right',top:15,bottom:281,coverage:rightCoverage}], children:[
      {kind:'image',name:'Cover',x:0.5,y:1,width:243.33,height:324.44,asset:'icon',
        displayAsset:'icon',displayBox:{x:-0.33,y:1,width:245,height:325}}
    ]});
  doc.root.background = 'rgb(251, 250, 249)';
  doc.root.children = [{kind:'frame',name:'White page',x:0,y:0,width:1440,height:900,
    background:'rgb(255, 255, 255)',children:[
      card(707.33,'rgba(197, 152, 112, 0.3)',171,84),
      card(968.67,'rgba(205, 203, 206, 0.3)',85,170),
      card(110.4,'rgba(197, 152, 112, 0.3)',153,102)
    ]}];
  const {root} = await importer(figma)(doc, async () => ({family:'Arial',style:'Regular'}));
  const [second, third, arbitrary] = root.children[0].children[0].children;
  const rgb = strip => Object.values(strip.fills[0].color).map(v => Math.round(v*255));
  assert.equal(second.type, 'FRAME');
  assert.equal(second.clipsContent, false);
  assert.equal(second.children[0].name, 'Cover card');
  assert.equal(second.children[0].children[0].name, '图片内侧裁切');
  assert.equal(second.children[0].strokes[0].opacity, 33/255);
  assert.deepEqual(rgb(second.children[1]), [222,215,208]);
  assert.deepEqual(rgb(second.children[2]), [239,235,232]);
  assert.deepEqual(rgb(third.children[1]), [240,240,240]);
  assert.deepEqual(rgb(third.children[2]), [224,223,224]);
  assert.deepEqual(rgb(arbitrary.children[1]), [226,219,213]);
  assert.deepEqual(rgb(arbitrary.children[2]), [235,231,227]);
  assert.ok(Math.abs(second.x+second.children[1].x-707) < 1e-5);
  assert.ok(Math.abs(second.x+second.children[2].x-952) < 1e-5);
  assert.ok(Math.abs(third.x+third.children[1].x-968) < 1e-5);
  assert.ok(Math.abs(third.x+third.children[2].x-1213) < 1e-5);
  assert.equal(second.children[1].constraints.vertical, 'MIN');
  assert.equal(second.children[2].constraints.horizontal, 'MAX');
  assert.equal(second.children[1].y, 15);
  assert.equal(second.children[1].height, 266);
  second.x += 10;
  assert.equal(second.children[0].x, 0);
  assert.ok(Math.abs(second.x+second.children[1].x-717) < 1e-5);
});

test('skips fractional border strips without uniform CSS border or a flat white backdrop', async () => {
  for (const change of [
    card => { delete card.borderUniformColor; },
    card => { delete card.verifiedBorderEdges; },
    card => { card.verifiedBorderEdges[0].coverage = 100; card.verifiedBorderEdges[1].coverage = 100; },
    card => { card.shadows = [{x:0,y:1,blur:2,spread:0,color:'rgba(0,0,0,.2)'}]; },
    (_, page) => { page.background = 'rgb(250, 250, 250)'; }
  ]) {
    const doc = document();
    doc.viewport = {width:1440,height:900};
    doc.root.width = 1440;
    doc.root.height = 900;
    const card = {kind:'frame',name:'Cover card',x:707.33,y:612,width:245,height:326,
      background:'rgba(197, 152, 112, 0.3)',stroke:'rgba(0,0,0,.13)',strokeWidth:1,
      radii:[16,16,16,16],clip:true,imagePaddingClip:true,borderUniformColor:true,
      verifiedBorderEdges:[{side:'left',top:16,bottom:281,coverage:170},
        {side:'right',top:16,bottom:281,coverage:85}],children:[
        {kind:'image',name:'Cover',x:0.5,y:1,width:243,height:324,asset:'icon',
          displayAsset:'icon',displayBox:{x:-0.33,y:1,width:245,height:325}}
      ]};
    const page = {kind:'frame',name:'Backdrop',x:0,y:0,width:1440,height:900,
      background:'rgb(255,255,255)',children:[card]};
    doc.root.children = [page];
    change(card,page);
    const {root} = await importer(mockFigma())(doc, async () => ({family:'Arial',style:'Regular'}));
    const imported = root.children[0].children[0].children[0];
    assert.equal(imported.name, 'Cover card');
    assert.equal(imported.children[0].name, '图片内侧裁切');
  }
});

test('inverts a single fractional ancestor clip while leaving the uncut border edge intact', async () => {
  function clippedDoc(clipWidth, rounded) {
    const doc = document();
    doc.viewport = {width:1440,height:900};
    doc.root.width = 1440;
    doc.root.height = 900;
    const card = {kind:'frame',name:'Cover card',x:523.17,y:612,width:245,height:326,
      background:'rgba(205,203,206,.3)',stroke:'rgba(0,0,0,.13)',strokeWidth:1,
      radii:[16,16,16,16],clip:true,imagePaddingClip:true,borderUniformColor:true,
      verifiedBorderEdges:[{side:'left',top:15,bottom:281,coverage:85},
        {side:'right',top:15,bottom:281,coverage:170}],children:[
        {kind:'image',name:'Cover',x:0.5,y:1,width:243,height:324,asset:'icon',
          displayAsset:'icon',displayBox:{x:0.33,y:1,width:244,height:325}}
      ]};
    const clipping = {kind:'frame',name:'Waterfall clip',x:445.5,y:0,width:clipWidth,height:900,
      clip:true,children:[card]};
    if (rounded) clipping.radii = [8,8,8,8];
    doc.root.children = [{kind:'frame',name:'White page',x:0,y:0,width:1440,height:900,
      background:'rgb(255,255,255)',children:[clipping]}];
    return doc;
  }
  const importDoc = async doc => (await importer(mockFigma())(doc, async () => ({family:'Arial',style:'Regular'})))
    .root.children[0].children[0].children[0].children[0];
  const wrapper = await importDoc(clippedDoc(768,false));
  const rgb = strip => Object.values(strip.fills[0].color).map(v => Math.round(v*255));
  assert.equal(wrapper.clipsContent,false);
  assert.deepEqual(rgb(wrapper.children[1]),[240,240,240]);
  assert.deepEqual(rgb(wrapper.children[2]),[193,191,193]);
  assert.deepEqual(rgb(wrapper.children[2]).map(v => Math.round(255-(255-v)*.5)),[224,223,224]);
  assert.ok(Math.abs(445.5+wrapper.x+wrapper.children[2].x-1213) < 1e-5);
  assert.equal(wrapper.children[2].height,266);
  const shallow = await importDoc(clippedDoc(767.6,false));
  assert.equal(shallow.children.length,2); // The right edge cannot be inverted through 10% coverage.
  assert.deepEqual(rgb(shallow.children[1]),[240,240,240]);
  const rounded = await importDoc(clippedDoc(768,true));
  assert.equal(rounded.name,'Cover card'); // Complex clipping leaves the source card untouched.
  const mixedFigma = mockFigma();
  const createFrame = mixedFigma.createFrame;
  mixedFigma.createFrame = () => {
    const frame = createFrame();
    Object.defineProperty(frame,'cornerRadius',{get:() => Symbol.for('mixed'),set() {}});
    return frame;
  };
  const mixedRoot = (await importer(mixedFigma)(clippedDoc(768,false),
    async () => ({family:'Arial',style:'Regular'}))).root;
  assert.equal(mixedRoot.children[0].children[0].children[0].children[0].name,'Cover card');
});

test('removes the partial import after a font failure', async () => {
  const figma = mockFigma();
  await assert.rejects(importer(figma)(document(), async () => { throw Error('missing font'); }), /missing font/);
  assert.equal(figma.currentPage.children.length, 0);
});

test('retains actual website fonts within a mixed text layer and uses CSS for older captures', async () => {
  const figma = mockFigma();
  const available = [
    ['SF Pro', 'Regular'], ['Inter', 'Regular'], ['Georgia', 'Italic'], ['Georgia', 'Bold'],
    ['Arial', 'Regular'], ['PingFang SC', 'Regular'], ['Apple Color Emoji', 'Regular'],
    ['Editorial, Display', 'Medium']
  ].map(([family, style]) => ({fontName:{family, style}}));
  figma.listAvailableFontsAsync = async () => available;
  const fontsSource = fs.readFileSync(path.join(__dirname, '../src/fonts.js'), 'utf8');
  const resolve = await vm.runInNewContext(fontsSource + "\nmakeFontResolver('SF Pro')", {figma});
  const doc = document();
  const text = doc.root.children[0].children[0];
  Object.assign(text, {
    characters: 'A中😀', fontFamily: 'Website Alias, Arial, sans-serif', fontStyle: 'Regular',
    fontRuns: [{start:0, end:1, familyName:'Arial'}, {start:1, end:2, familyName:'PingFang SC'},
      {start:2, end:4, familyName:'Apple Color Emoji'}]
  });
  const {root} = await importer(figma)(doc, resolve);
  const layer = root.children[0].children[0].children[0];
  assert.equal(layer.fontName.family, 'Arial');
  assert.deepEqual(layer.fontRanges.map(({start,end,font}) => [start,end,font.family]), [
    [1,2,'PingFang SC'], [2,4,'Apple Color Emoji']
  ]);
  assert.equal((await resolve('Missing Face, Georgia, serif', 'Italic')).family, 'Georgia');
  assert.equal((await resolve('"Editorial, Display", Arial', 'Bold')).style, 'Medium');
  const alias = await resolve('Editorial Alias, Arial', 'Regular',
    {familyName:'Georgia', postScriptName:'Georgia-Italic'});
  assert.equal(alias.style, 'Italic');
  const localized = await resolve('Arial, sans-serif', 'Regular',
    {familyName:'蘋方-簡', postScriptName:'PingFangSC-Regular'});
  assert.equal(localized.family, 'PingFang SC');
  assert.equal((await resolve('Brand, Arial', 'Regular', {familyName:'.AppleSystemUIFont'})).family, 'SF Pro');
});

test('adaptive board follows document bounds and retains independent scroll containers', async () => {
  const figma = mockFigma();
  const {root} = await importer(figma)(document(), async () => ({family:'Inter',style:'Regular'}), null, true);
  assert.deepEqual([root.width, root.height, root.overflowDirection], [1000, 900, 'NONE']);
  assert.equal(root.clipsContent, true);
  assert.equal(root.children[0].children[0].overflowDirection, 'VERTICAL');
});

test('creates editable browser lines and rebases website fonts after whitespace collapse', async () => {
  const figma = mockFigma();
  const doc = document();
  const spec = doc.root.children[0].children[0];
  Object.assign(spec, {characters:'  Hi  中😀\nNext', fontFamily:'Arial', fontStyle:'Regular',
    resolvedFontFamily:'Arial',
    fontRuns:[{familyName:'PingFang SC', start:6, end:7}, {familyName:'Emoji', start:7, end:9}],
    textLines:[
      {start:0, end:10, characters:'Hi 中😀', sourceOffsets:[2,3,4,6,7,8], x:3, y:2, width:51, height:17},
      {start:10, end:14, characters:'Next', x:3, y:22, width:35, height:17}
    ]
  });
  const {root} = await importer(figma)(doc, async (css, style, face) => ({family:face?.familyName || css,style}));
  const [first, second] = root.children[0].children[0].children;
  assert.deepEqual([first.characters, second.characters], ['Hi 中😀','Next']);
  assert.deepEqual(first.fontRanges.map(r => [r.start,r.end,r.font.family]), [[3,4,'PingFang SC'],[4,6,'Emoji']]);
  assert.deepEqual([first.textAutoResize, second.textAutoResize], ['WIDTH_AND_HEIGHT','WIDTH_AND_HEIGHT']);
  assert.equal(second.y - first.y, 20);
});

test('uses measured premultiplied backgrounds while keeping the original editable solid', async () => {
  async function importPaint(sample, css = 'rgba(23,131,255,.1)') {
    const doc = document(), card = doc.root.children[0];
    card.background = css;
    card.backgroundSample = sample;
    const {root} = await importer(mockFigma())(doc, async () => ({family:'Arial',style:'Regular'}));
    return root.children[0].children[0].fills;
  }
  const backdrop = [251,250,249];
  const [display, source] = await importPaint({backdrop, composite:[227,238,250]});
  assert.equal(display.type, 'SOLID');
  assert.deepEqual([display.color.r,display.color.g,display.color.b], [20/255,131/255,1]);
  assert.deepEqual([source.color.r,source.color.g,source.color.b], [23/255,131/255,1]);
  assert.equal(source.visible,false);
  assert.equal(source.opacity,26/255);
  assert.equal(display.opacity,source.opacity);
  for (const sample of [undefined, {backdrop,composite:[228,238,250]},
      {backdrop,composite:[190,238,250]}, {backdrop:[],composite:[]}]) {
    const fills = await importPaint(sample);
    assert.equal(fills.length,1);
    assert.equal(fills[0].color.r,23/255);
  }
  const stable = await importPaint({backdrop,composite:[46,143,254]}, 'rgba(23,131,255,.9)');
  assert.equal(stable.length,1);
  assert.equal(stable[0].color.r,23/255);
});

test('restores individual browser corners and both inset and outer shadows', async () => {
  const doc = document();
  const card = doc.root.children[0];
  card.background = 'rgba(245, 245, 245, .9)';
  card.radii = [0, 0, 20, 20];
  card.shadows = [
    {x:0,y:0,blur:0,spread:0.5,color:'rgba(0,0,0,.13)',inset:true},
    {x:0,y:4,blur:16,spread:0,color:'rgba(0,0,0,.1)'}
  ];
  const {root} = await importer(mockFigma())(doc, async () => ({family:'Arial',style:'Regular'}));
  const item = root.children[0].children[0];
  assert.equal(item.fills[0].opacity, 230/255);
  assert.deepEqual([item.topLeftRadius,item.topRightRadius,item.bottomRightRadius,item.bottomLeftRadius], [0,0,20,20]);
  const [inner, outer] = item.effects;
  assert.deepEqual([inner.type, inner.spread, inner.color.a], ['INNER_SHADOW',0.5,33/255]);
  assert.deepEqual([outer.type, outer.offset.y, outer.radius, outer.showShadowBehindNode], ['DROP_SHADOW',4,18.52,false]);
});

test('composites soft outer shadows in CSS order and keeps overflow and editable content together', async () => {
  const doc = document(), card = doc.root.children[0];
  delete card.scroll;
  card.clip = false;
  card.background = '#fff';
  card.radii = [4, 5, 6, 7];
  card.opacity = .8;
  card.shadows = [
    {x:0,y:4,blur:12,spread:0,color:'rgba(0,0,0,.03)'},
    {x:0,y:5,blur:16,spread:-4,color:'rgba(0,0,0,.07)'},
    {x:0,y:1,blur:2,spread:0,color:'rgba(0,0,0,.2)',inset:true}
  ];
  card.children[0].x = -8;
  const {root} = await importer(mockFigma())(doc, async () => ({family:'Arial',style:'Regular'}));
  const frame = root.children[0].children[0], [back, front, content] = frame.children;
  const background = back.children[0], label = content.children[0];
  assert.equal(frame.clipsContent, false);
  assert.equal(content.clipsContent, false);
  assert.deepEqual([frame.x,frame.y,content.x,content.y], [20,30,0,0]);
  assert.deepEqual([frame.opacity,content.opacity], [.8,1]);
  assert.deepEqual([back.opacity,front.opacity], [18/255,8/255]);
  assert.equal(label.x, -8);
  assert.equal(frame.effects.length, 0);
  assert.deepEqual([background.type, background.width, background.height], ['RECTANGLE',frame.width,frame.height]);
  assert.deepEqual([background.topLeftRadius,background.bottomLeftRadius], [4,7]);
  assert.deepEqual([background.constraints.horizontal,background.constraints.vertical], ['STRETCH','STRETCH']);
  assert.equal(background.effects[0].spread, -4);
  assert.equal(background.effects[0].color.a, 1);
  assert.deepEqual(Array.from(content.effects, effect => effect.type), ['INNER_SHADOW']);
  assert.equal(background.fills[0].opacity, 1);
});

test('keeps rounded scrolling content clipped while its soft shadow can overflow', async () => {
  const doc = document(), card = doc.root.children[0];
  card.background = '#fff';
  card.radii = [4,5,6,7];
  card.shadows = [{x:1,y:3,blur:10,spread:0,color:'rgba(0,0,0,.1)'}];
  const {root} = await importer(mockFigma())(doc, async () => ({family:'Arial',style:'Regular'}));
  const wrapper = root.children[0].children[0], [shadow, content] = wrapper.children;
  assert.equal(wrapper.clipsContent, false);
  assert.equal(shadow.clipsContent, false);
  assert.equal(content.clipsContent, true);
  assert.equal(content.overflowDirection, 'VERTICAL');
  assert.equal(content.children[0].characters, 'Hello');
});

test('keeps a spread inset on a drawable background when a soft outer shadow is separated', async () => {
  const doc = document(), card = doc.root.children[0];
  card.background = '#fff';
  card.clip = false;
  delete card.scroll;
  card.shadows = [
    {x:0,y:0,blur:0,spread:1,color:'rgba(0,0,0,.2)',inset:true},
    {x:0,y:3,blur:10,spread:0,color:'rgba(0,0,0,.1)'}
  ];
  const {root} = await importer(mockFigma())(doc, async () => ({family:'Arial',style:'Regular'}));
  const content = root.children[0].children[0].children[1];
  const background = content.children[0];
  assert.equal(content.clipsContent, false);
  assert.deepEqual([background.type,background.effects[0].type,background.effects[0].spread],
    ['RECTANGLE','INNER_SHADOW',1]);
  assert.equal(content.children[1].characters, 'Hello');
});

test('aligns editable text to the measured font baseline and caches native font metrics', async () => {
  const figma = mockFigma();
  const createText = figma.createText;
  let exports = 0;
  figma.createText = () => {
    const node = createText();
    node.getRangeAllFontNames = () => [node.fontName];
    node.exportAsync = async () => { exports++; return '<svg><text><tspan x="0" y="14.75">Test</tspan></text></svg>'; };
    return node;
  };
  const doc = document();
  const spec = doc.root.children[0].children[0];
  spec.characters = 'Helloagain';
  spec.textLines = [0,1].map(i => ({
    characters:i ? 'again' : 'Hello', start:i*5, end:(i+1)*5,
    x:10,y:12+i*20,width:38,height:17,baseline:26+i*20
  }));
  const {root} = await importer(figma)(doc, async () => ({family:'Inter',style:'Regular'}));
  const lines = root.children[0].children[0].children;
  assert.deepEqual([lines[0].y, lines[1].y], [11.25,31.25]);
  assert.equal(lines[0].characters,'Hello');
  assert.equal(exports,1);
});

test('places the display bitmap on its pixel grid and retains the source image fill', async () => {
  const figma = mockFigma();
  const doc = document();
  doc.assets.display = new Uint8Array([1,2]);
  const original = doc.root.children[0].children[1];
  Object.assign(original,{displayAsset:'display',displayBox:{x:10.5,y:47.25,width:41,height:40}});
  figma.createImage = bytes => ({hash:'bytes-' + bytes.length});
  const {root} = await importer(figma)(doc, async () => ({family:'Inter',style:'Regular'}));
  const image = root.children[0].children[0].children[1];
  assert.deepEqual([image.x,image.y,image.width,image.height],[10.5,47.25,41,40]);
  assert.equal(image.fills[0].imageHash,'bytes-2');
  assert.notEqual(image.fills[1].imageHash,image.fills[0].imageHash);
  assert.equal(image.fills[1].visible,false);
});

test('matches a measured Apple system label while preserving authored letter spacing and characters', async () => {
  const figma = mockFigma();
  const createText = figma.createText;
  let removed = 0;
  figma.createText = () => {
    const node = createText();
    node.clone = () => ({
      set characters(s) { this.width = Math.ceil(s.split('\u200b').filter(Boolean).length * 65.125); },
      remove() { removed++; }
    });
    return node;
  };
  const doc = document();
  const label = doc.root.children[0].children[0];
  Object.assign(label, {characters:'Language', resolvedFontFamily:'.SF NS',
    textLines:[{characters:'Language',start:0,end:8,x:0,y:0,width:63.61,height:17}]});
  doc.root.children[0].children = [label, {...label, letterSpacing:0.5}];
  const {root} = await importer(figma)(doc, async () => ({family:'SF Pro',style:'Regular'}));
  const [auto, authored] = root.children[0].children[0].children;
  assert.equal(auto.characters, 'Language');
  assert.equal(auto.letterSpacing.value, (63.61 - 65.125) / 8);
  assert.equal(authored.letterSpacing.value, 0.5);
  assert.equal(removed, 1);
});

test('aligns matching native glyph outlines and leaves clipped or subpixel-noise measurements alone', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/import.js'), 'utf8');
  const align = vm.runInNewContext(source + '\nalignTextInk');
  const spec = {baseline:15, inkAscent:13, inkDescent:1};
  function aligned(top, height) {
    const node = {y:0, absoluteBoundingBox:{y:100}, absoluteRenderBounds:{y:100+top,height}};
    align(node, spec);
    return node.y;
  }
  assert.equal(aligned(2.25, 14), -0.25);
  assert.equal(aligned(2.04, 14), 0);
  assert.equal(aligned(2.25, 9), 0);
});

test('compares all RGB channels and keeps the original when matching more pixels would increase error', () => {
  const code = fs.readFileSync(path.join(__dirname, '../src/panel.js'), 'utf8');
  const choose = vm.runInNewContext(code + '\nchooseInkPlacement', {
    document:{getElementById:() => ({}), body:{}}, window:{addEventListener() {}},
    ResizeObserver: class {observe() {}}, atob
  });
  const sample = {width:2,height:1,top:0,columns:3,pixels:Buffer.from([10,20,30,40,50,60]).toString('base64')};
  const row = Uint8Array.from([
    10,20,29,255,40,49,60,255,
    10,20,30,255,40,47,60,255,
    10,20,30,255,40,50,59,255
  ]);
  assert.equal(choose(row,6,sample,2),0);
  assert.equal(choose(row,6,sample,3),2);
});

test('finds a safe per-character horizontal gain only across blank CJK seams', () => {
  const panel = fs.readFileSync(path.join(__dirname, '../src/panel.js'), 'utf8');
  const ink = fs.readFileSync(path.join(__dirname, '../src/ink.js'), 'utf8');
  const context = {document:{getElementById:() => ({}), body:{}},
    window:{addEventListener() {}}, ResizeObserver:class {observe() {}}, atob};
  const {choose, chars, offsets} = vm.runInNewContext(ink + '\n' + panel +
    '\n({choose:chooseInkPlacement,chars:chooseCjkCharacters,offsets:inkOffsets})', context);
  const width = 30, variants = offsets.length;
  const reference = new Uint8Array(width * 3).fill(255);
  for (let channel = 0; channel < 3; channel++) {
    reference[5*3+channel] = 100;
    reference[20*3+channel] = 120;
  }
  const rgba = new Uint8Array(width * variants * 4).fill(255);
  for (let variant = 0; variant < variants; variant++) {
    for (let channel = 0; channel < 3; channel++) {
      rgba[(variant*width+5)*4+channel] = variant === 7 ? 90 : 100;
      rgba[(variant*width+20)*4+channel] = variant === 7 ? 120 : 130;
    }
  }
  const sample = {width,height:1,top:0,columns:variants,pixels:Buffer.from(reference).toString('base64'),
    charStart:1,charAdvance:14,charCount:2,background:[255,255,255],offsets};
  assert.equal(choose(rgba,width*variants,sample,variants),0);
  assert.deepEqual(Array.from(chars(rgba,width*variants,sample,0)),[0,7]);
  rgba[(7*width+15)*4] = 200;
  assert.equal(chars(rgba,width*variants,sample,0),null);
});

test('uses sampled native text positions, then removes the measurement layers even if comparison fails', async () => {
  for (const fails of [false,true]) {
    const figma = mockFigma();
    const frame = figma.createFrame;
    figma.createFrame = () => Object.assign(frame(), {exportAsync:async () => new Uint8Array([42])});
    const text = figma.createText;
    figma.createText = () => {
      const n = text();
      n.clone = () => Object.assign(figma.createText(), {fills:n.fills, opacity:n.opacity,
        width:n.width, height:n.height});
      n.absoluteRenderBounds = {x:31,y:43,width:19,height:16};
      Object.defineProperty(n,'absoluteTransform',{get() {
        let x=0,y=0;
        for(let m=n; m && m.type; m=m.parent) {x+=m.x;y+=m.y;}
        return [[1,0,x],[0,1,y]];
      }});
      return n;
    };
    const doc = document(), label = doc.root.children[0].children[0];
    doc.root.children[0].children=[label];
    label.textLines=[{characters:'Hi',start:0,end:2,x:10,y:12,width:20,height:17,
      inkSample:{left:30,top:42,width:22,height:20,background:[255,255,255],pixels:'A'.repeat(22*20*4)}}];
    let calls=0;
    const result = await importer(figma)(doc,async () => ({family:'Arial',style:'Regular'}),null,false,
      async (png,rows) => { calls++; assert.equal(png[0],42); assert.equal(rows.length,1);
        if(fails) throw Error('Image decoder unavailable');
        return [3];
      });
    assert.equal(calls,fails ? 1 : 2);
    assert.equal(result.root.children.length,1);
    const final = result.root.children[0].children[0].children[0];
    assert.equal(final.type,'TEXT');
    assert.equal(final.characters,'Hi');
    assert.equal(final.y,fails ? 12 : 11.875);
    assert.equal(result.warnings.length,fails ? 1 : 0);
  }
});

test('keeps one CJK text node and accepts character spacing only after a better full-line 1x comparison', async () => {
  for (const improves of [true, false]) {
    const figma = mockFigma();
    const frame = figma.createFrame;
    figma.createFrame = () => Object.assign(frame(), {exportAsync:async () => new Uint8Array([42])});
    const text = figma.createText;
    figma.createText = () => {
      const n = text();
      n.rangeSpacing = [];
      n.setRangeLetterSpacing = (start, end, value) => n.rangeSpacing.push({start, end, value});
      n.clone = () => Object.assign(figma.createText(), {fills:n.fills, opacity:n.opacity,
        width:n.width, height:n.height});
      n.absoluteRenderBounds = {x:31, y:43, width:18, height:16};
      Object.defineProperty(n, 'absoluteTransform', {get() {
        let x=0, y=0;
        for (let m=n; m && m.type; m=m.parent) {x+=m.x;y+=m.y;}
        return [[1,0,x],[0,1,y]];
      }});
      return n;
    };
    const doc = document(), label = doc.root.children[0].children[0];
    doc.root.children[0].children = [label];
    Object.assign(label, {characters:'构建应用', width:56, height:20, fontSize:14,
      textLines:[{characters:'构建应用', start:0, end:4, x:10, y:12, width:56, height:20,
        inkSample:{left:30, top:42, width:58, height:20, background:[255,255,255],
          pixels:'A'.repeat(58*20*4)}}]});
    const calls = [];
    const result = await importer(figma)(doc, async () => ({family:'Arial',style:'Regular'}), null, false,
      async (png, rows, variants) => {
        calls.push({rows, variants});
        if (variants === 17) {
          assert.equal(rows[0].mode, 'placement-cjk');
          return [{placement:0, chars:[0,7,7,0]}];
        }
        if (variants === 2) return [{metrics:[
          {mismatch:100,error:5000}, {mismatch:improves ? 98 : 101,error:4800}
        ]}];
        return [{metrics:Array.from({length:variants}, () => ({mismatch:100,error:5000}))}];
      });
    const final = result.root.children[0].children[0].children[0];
    assert.equal(final.type, 'TEXT');
    assert.equal(final.characters, '构建应用');
    assert.equal(result.root.children[0].children[0].children.length, 1);
    assert.equal(calls[0].variants, 17);
    assert.equal(calls[1].variants, 2);
    assert.equal(calls[1].rows[0].mode, 'metrics');
    if (improves) {
      assert.deepEqual(final.rangeSpacing.map(v => v.value.value), [-1/16, 0, 1/16, 0]);
      assert.equal(final.x, 10);
    } else assert.equal(final.rangeSpacing.length, 0);
  }
});

test('imports native gradient fills on editable frames while retaining the solid backdrop and children', async () => {
  const figma = mockFigma(), doc = document();
  const gradient = {type:'GRADIENT_LINEAR',gradientTransform:[[1,0,0],[0,1,0]],
    gradientStops:[{position:0,color:{r:1,g:0,b:0,a:.5}},{position:1,color:{r:0,g:0,b:1,a:.5}}]};
  const radial = Object.assign({}, gradient, {type:'GRADIENT_RADIAL'});
  Object.assign(doc.root.children[0], {background:'rgb(255, 255, 255)',backgroundGradients:[gradient, radial]});
  const {root} = await importer(figma)(doc, async () => ({family:'Inter',style:'Regular'}));
  const frame = root.children[0].children[0];
  assert.deepEqual(Array.from(frame.fills, fill => fill.type), ['SOLID','GRADIENT_RADIAL','GRADIENT_LINEAR']);
  assert.deepEqual(frame.fills[2].gradientStops, gradient.gradientStops);
  assert.equal(frame.children[0].type, 'TEXT');
  assert.equal(frame.children[0].characters, 'Hello');
  assert.equal(frame.width, 300);
  assert.equal(frame.height, 200);
});

test('rejects malformed gradient stops and removes the partial imported root', async () => {
  const figma = mockFigma(), doc = document();
  doc.root.children[0].backgroundGradients = [{type:'GRADIENT_LINEAR',gradientTransform:[[1,0,0],[0,1,0]],
    gradientStops:[{position:0,color:{r:1,g:0,b:0,a:1}},{position:1.5,color:{r:0,g:0,b:1,a:1}}]}];
  await assert.rejects(importer(figma)(doc, async () => ({family:'Inter',style:'Regular'})), /Invalid gradient stop/);
  assert.equal(figma.currentPage.children.length, 0);
});


test('keeps a full-page gradient on the scrolling content at its captured document size', async () => {
  const figma = mockFigma(), doc = document();
  doc.root.backgroundGradients = [{type:'GRADIENT_LINEAR',gradientTransform:[[0,1,0],[-1,0,1]],
    gradientStops:[{position:0,color:{r:1,g:0,b:0,a:1}},{position:1,color:{r:0,g:0,b:1,a:1}}]}];
  doc.viewport.scroll = {x:0,y:100};
  const {root} = await importer(figma)(doc, async () => ({family:'Inter',style:'Regular'}));
  assert.equal(root.height, 600);
  assert.equal(root.children[0].height, 900);
  assert.equal(root.children[0].y, -100);
  assert.equal(root.children[0].fills.at(-1).type, 'GRADIENT_LINEAR');
});


test('retains a top-only border alongside gradient fills and spread shadows', async () => {
  const figma = mockFigma(), doc = document();
  const card = doc.root.children[0];
  delete card.scroll;
  Object.assign(card, {clip:false,stroke:'rgb(24, 48, 32)',strokeWidth:1,strokeWidths:[1,0,0,0],
    background:'rgb(255, 255, 255)',shadows:[{x:0,y:3,blur:8,spread:2,color:'rgb(0, 0, 0)'}],
    backgroundGradients:[{type:'GRADIENT_LINEAR',gradientTransform:[[1,0,0],[0,1,0]],
      gradientStops:[{position:0,color:{r:1,g:0,b:0,a:1}},{position:1,color:{r:0,g:0,b:1,a:1}}]}]});
  const {root} = await importer(figma)(doc, async () => ({family:'Inter',style:'Regular'}));
  const frame = root.children[0].children[0];
  const background = frame.children.find(child => child.name === '背景与阴影');
  assert.ok(background);
  assert.deepEqual(['Top','Right','Bottom','Left'].map(side => background['stroke' + side + 'Weight']), [1,0,0,0]);
  assert.equal(background.fills.at(-1).type, 'GRADIENT_LINEAR');
  assert.equal(frame.children.find(child => child.type === 'TEXT').characters, 'Hello');
});

test('retains right-only and unequal same-color native stroke widths without changing legacy uniform strokes', async () => {
  for (const widths of [[0,2,0,0],[1,2,3,4],null]) {
    const figma = mockFigma(), doc = document();
    Object.assign(doc.root.children[0], {stroke:'rgb(20, 40, 60)',strokeWidth:2});
    if (widths) doc.root.children[0].strokeWidths = widths;
    const {root} = await importer(figma)(doc, async () => ({family:'Inter',style:'Regular'}));
    const frame = root.children[0].children[0];
    if (widths) assert.deepEqual(['Top','Right','Bottom','Left'].map(side => frame['stroke' + side + 'Weight']), widths);
    else assert.equal(frame.strokeWeight, 2);
  }
});
