const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const extension = path.resolve(__dirname, '../browser-extension');
function background(options = {}) {
  const calls = [];
  const original = {url:'https://example.com/', title:'Example', viewport:{width:1200,height:700},
    scroll:{x:0,y:100}, devicePixelRatio:2, document:{width:1200,height:1800}};
  let current = structuredClone(original);
  let attached = false;
  const tab = {id:7,windowId:2,url:original.url};
  const chrome = {
    runtime:{getURL:name=>'chrome-extension://test/'+name,
      sendMessage:async message=>{ calls.push(['message',message]); }, onMessage:{addListener(){}}},
    scripting:{executeScript:async request=>{
      calls.push(['execute',request.func?.name || 'script']);
      if (request.files) {
        if (options.failCapture) throw Error('DOM capture failed');
        return [{frameId:0,result:{format:'web-to-figma',version:1,
          root:{kind:'frame'},viewport:current.viewport}}];
      }
      if (request.func.name === 'pageState') return [{frameId:0,result:structuredClone(current)}];
      if (request.func.name === 'pausePageAnimations') return [{frameId:0,result:0}];
      if (request.func.name === 'settleViewport' && options.navigate) current.url='https://example.com/next';
      if (request.args?.[0]===original.url) calls.push(['restore',request.args]);
      return [{frameId:0,result:undefined}];
    }},
    tabs:{get:async()=>({...tab,url:current.url}),query:async()=>[tab],
      captureVisibleTab:async()=>{calls.push(['visible']);return 'data:image/png;base64,visible';},
      onUpdated:{addListener(){},removeListener(){}}},
    debugger:{
      getTargets:async()=>[{tabId:tab.id,attached:options.existingDebugger || false}],
      attach:async()=>{attached=true;calls.push(['attach']);},
      detach:async()=>{attached=false;calls.push(['detach']);},
      sendCommand:async(target,method,params)=>{
        assert.equal(attached,true);
        calls.push([method,params]);
        if (method === 'Emulation.setDeviceMetricsOverride') current.viewport={width:params.width,height:params.height};
        if (method === 'Emulation.clearDeviceMetricsOverride') current.viewport=original.viewport;
        if (method === 'Page.captureScreenshot') return {data:'sized'};
      }
    },
    downloads:{onChanged:{addListener(){}}},
    windows:{onRemoved:{addListener(){}}}
  };
  const source = fs.readFileSync(path.join(extension,'background.js'),'utf8');
  const context = vm.createContext({chrome,URL,crypto:{randomUUID:()=> 'capture-id'},setTimeout,clearTimeout});
  vm.runInContext(source,context);
  return {calls,tab,snapshot:viewport=>context.snapshot(tab,'capture-id',viewport),
    isAttached:()=>attached,original};
}

test('fixed capture applies the actual viewport and restores its own debugger session',async()=>{
  const {snapshot,calls,isAttached}=background();
  const result=await snapshot({width:390,height:844});
  assert.deepEqual(JSON.parse(JSON.stringify(result.doc.viewport)),{width:390,height:844});
  assert.equal(result.screenshot,'data:image/png;base64,sized');
  const shot=calls.find(call=>call[0]==='Page.captureScreenshot')[1];
  assert.deepEqual(JSON.parse(JSON.stringify(shot.clip)),{x:0,y:100,width:390,height:844,scale:1});
  assert.equal(shot.captureBeyondViewport,true);
  assert.ok(calls.some(call=>call[0]==='Emulation.clearDeviceMetricsOverride'));
  assert.ok(calls.some(call=>call[0]==='restore'));
  assert.equal(isAttached(),false);
  assert.ok(!calls.some(call=>call[0]==='visible'));
});

test('current-size and legacy captures use the existing screenshot path',async()=>{
  for (const viewport of [null,undefined]) {
    const {snapshot,calls}=background();
    const result=await snapshot(viewport);
    assert.equal(result.screenshot,'data:image/png;base64,visible');
    assert.ok(!calls.some(call=>call[0]==='attach'));
  }
});

test('failed fixed capture clears the temporary override and detaches',async()=>{
  const {snapshot,calls,isAttached}=background({failCapture:true});
  await assert.rejects(snapshot({width:1920,height:1080}),/DOM capture failed/);
  assert.ok(calls.some(call=>call[0]==='Emulation.clearDeviceMetricsOverride'));
  assert.ok(calls.some(call=>call[0]==='restore'));
  assert.equal(isAttached(),false);
});

test('existing debugger and invalid dimensions are rejected before overriding',async()=>{
  const busy=background({existingDebugger:true});
  await assert.rejects(busy.snapshot({width:768,height:1024}),/调试器/);
  assert.ok(!busy.calls.some(call=>call[0]==='attach'));
  for (const dimensions of [{width:319,height:480},{width:1440,height:2161},{width:390.5,height:844}]) {
    const invalid=background();
    await assert.rejects(invalid.snapshot(dimensions),/采集尺寸/);
    assert.equal(invalid.calls.length,0);
  }
});

test('navigation during layout aborts capture and still releases the override',async()=>{
  const {snapshot,calls,isAttached}=background({navigate:true});
  await assert.rejects(snapshot({width:390,height:844}),/标签页已改变/);
  assert.ok(!calls.some(call=>call[0]==='Page.captureScreenshot'));
  assert.ok(calls.some(call=>call[0]==='Emulation.clearDeviceMetricsOverride'));
  assert.equal(isAttached(),false);
});

test('archive frame mode distinguishes explicit fit, fixed and legacy captures',async()=>{
  for (const [viewport,mode] of [[null,'content'],[{width:390,height:844},'viewport'],[undefined,undefined]]) {
    let archived;
    const doc={root:{kind:'frame'},assets:{},viewport:{width:390,height:844}};
    const source=fs.readFileSync(path.join(extension,'capture-runtime.js'),'utf8');
    const chrome={
      runtime:{getURL:name=>'chrome-extension://test/'+name,onMessage:{addListener(){}},
        sendMessage:async message=>{
          if (message.target==='capture-popup') return;
          if (message.operation==='snapshot') return {ok:true,value:{
            doc,screenshot:'data:image/png;base64,test',capturedAt:'2026-12-02T00:00:00Z',
            before:{url:'https://example.com/',title:'Example',viewport:{width:390,height:844},
              scroll:{x:0,y:0},document:{width:390,height:1200},devicePixelRatio:1}
          }};
          if (message.operation==='download') return {ok:true,value:1};
          if (message.operation==='download-status') return {ok:true,value:{state:'complete'}};
          throw Error(message.operation);
        }}
    };
    const context=vm.createContext({chrome,crypto:{randomUUID:()=> 'id'},Uint8Array,Blob,
      URL:{createObjectURL:()=> 'blob:test',revokeObjectURL(){}},
      fetch:async()=>({arrayBuffer:async()=> new Uint8Array([1]).buffer}),
      createImageBitmap:async()=>({width:390,height:844,close(){}}),
      WebpageArchive:{pack:async value=>{archived=value;return new Uint8Array([1]);}}});
    vm.runInContext(source,context);
    context.inputViewport=viewport;
    vm.runInContext("state={id:'id',busy:true,target:{},viewport:inputViewport};",context);
    await context.runCapture('id');
    assert.equal(archived.captureState.frameMode,mode);
  }
});
