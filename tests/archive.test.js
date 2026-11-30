const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname,'../src');
const context = vm.createContext({Uint8Array, Uint16Array, Uint32Array, Int32Array, TextEncoder, TextDecoder, Date, atob, btoa});
for (const file of ['vendor/fflate-0.8.2.js','archive.js']) vm.runInContext(fs.readFileSync(path.join(root,file),'utf8'),context);
const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVQYGWNgYAAAAAMAASsJTYQAAAAASUVORK5CYII=','base64'));
const source = {format:'web-to-figma',version:1,title:'采集',viewport:{width:500,height:360},root:{kind:'frame',children:[{kind:'text',characters:'当前值'}]},assets:{poster:'data:image/png;base64,'+Buffer.from(png).toString('base64')},captureState:{scroll:{x:0,y:100}}};

test('a state archive restores editable text, original image bytes, viewport and preview offline',async()=>{
  const zip=await context.WebpageArchive.pack(source,png);
  const files=context.fflate.unzipSync(zip);
  assert.deepEqual(Object.keys(files).sort(),['assets/1.png','capture.json','reference.png']);
  const {doc,reference}=await context.WebpageArchive.unpack(zip);
  assert.deepEqual(JSON.parse(JSON.stringify(doc.assets)),source.assets);
  assert.equal(doc.root.children[0].characters,'当前值');
  assert.equal(doc.captureState.scroll.y,100);
  assert.deepEqual(reference,png);
  assert.equal(JSON.parse(context.fflate.strFromU8(files['capture.json'])).assets.poster,'assets/1.png');
});

test('a package with a missing resource is rejected before creating any design layers',async()=>{
  const files=context.fflate.unzipSync(await context.WebpageArchive.pack(source,png));
  delete files['assets/1.png'];
  await assert.rejects(context.WebpageArchive.unpack(context.fflate.zipSync(files)),/缺少图片资源/);
});
