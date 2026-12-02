const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../src/media-corners.js'),'utf8');
const prepare=vm.runInNewContext(source+'\nprepareNativeGeometry');

function fixture(options={}) {
  const width=100,height=80,bg=[245,244,242],edge=[220,219,217];
  const data=new Uint8ClampedArray(width*height*4);
  for(let i=0;i<data.length;i+=4)data.set([...bg,255],i);
  const node={kind:'frame',name:'Panel',width:80,height:60,background:'rgb(245, 244, 242)',children:[]};
  const item={node,x:10,y:10,clip:[0,0,width,height],plain:true,end:1};
  const put=(x,y,color)=>data.set([...color,255],(y*width+x)*4);
  for(let y=10;y<70;y++)put(89,y,edge);
  const nodes=[item];
  options.change?.({node,item,nodes,data,put,bg,edge});
  prepare(nodes,{getImageData:()=>({data})},width,height);
  return node;
}

test('recovers an opaque native one-pixel edge supported by its complete flat interior',()=>{
  const node=fixture();
  assert.equal(node.stroke,'rgb(220, 219, 217)');
  assert.deepEqual(Array.from(node.strokeWidths),[0,1,0,0]);
  assert.equal(node.children.length,0);
});

test('keeps covered, varying, translucent, rounded and existing borders on their source paths',()=>{
  const changes=[
    ({item})=>{item.plain=false},
    ({node})=>{node.opacity=.5},
    ({node})=>{node.radius=4},
    ({node})=>{node.stroke='rgb(1,2,3)'},
    ({put})=>{put(89,40,[221,220,218])},
    ({put})=>{put(88,40,[220,219,217])},
    ({nodes})=>{nodes.push({node:{kind:'text',width:10,height:60},x:85,y:10,clip:[0,0,100,80]})}
  ];
  for(const change of changes)assert.equal(fixture({change}).strokeWidths,undefined);
});

test('allows unrelated content while excluding its painted border intersection from evidence',()=>{
  const node=fixture({change({nodes}){nodes.push({node:{kind:'text',width:20,height:10},x:30,y:30,clip:[0,0,100,80]})}});
  assert.deepEqual(Array.from(node.strokeWidths),[0,1,0,0]);
});

function shadowFixture(change=()=>{}) {
  const width=200,height=160,data=new Uint8ClampedArray(width*height*4),bg=[250,249,248];
  for(let i=0;i<data.length;i+=4)data.set([...bg,255],i);
  const node={kind:'frame',name:'Surface',width:120,height:60,background:'rgb(255, 255, 255)',
    shadows:[{x:0,y:2,blur:8,spread:0,color:'rgba(0,0,0,.1)'}],children:[]};
  const parent={node:{kind:'frame',width,height,background:'rgb(250,249,248)'},x:0,y:0,clip:[0,0,width,height],plain:true,end:3};
  const item={node,x:40,y:40,clip:[0,0,width,height],plain:true,backdrop:bg,end:3};
  const label={node:{kind:'text',width:30,height:10},x:60,y:55,clip:[0,0,width,height],plain:false,end:3};
  const nodes=[parent,item,label];
  change({node,item,nodes,data});
  const prepare=vm.runInNewContext(source+'\nprepareNativeShadowSamples', {btoa:text=>Buffer.from(text,'binary').toString('base64')});
  prepare(nodes,data,width,height);
  return node.shapeSample;
}

test('prepares shadow metrics from flat background while masking visible text',()=>{
  const sample=shadowFixture();
  assert.ok(sample);
  assert.equal(sample.pixels.length,sample.width*sample.height*4);
  assert.equal(sample.mask.length,sample.width*sample.height);
  assert.equal(sample.mask[(59-sample.top)*sample.width+65-sample.left],'0');
  assert.equal(sample.mask[(35-sample.top)*sample.width+50-sample.left],'1');
});

test('skips shadow references with unknown backdrops, composited ancestors or excessive kernels',()=>{
  for(const change of [({item})=>{item.backdrop=null},({item})=>{item.plain=false},
    ({node})=>{node.shadows[0].blur=80},({node})=>{node.backgroundGradients=[{}]}]) {
    assert.equal(shadowFixture(change),undefined);
  }
});

test('accepts an isolated screenshot text run and skips a clipped, occluded or multicolor run', () => {
  const make=vm.runInNewContext(source+'\nprepareFlatTextSamples',{btoa});
  function run(tweak=()=>{}) {
    const line={characters:'AB',x:0,y:0,width:90,height:20,baseline:17};
    const node={kind:'text',x:0,y:0,color:'rgb(32, 32, 32)',textLines:[line]};
    const entry={node,x:12,y:10,backdrop:[250,250,250],plain:true,end:1,clip:[0,0,150,80]};
    const nodes=[entry];
    let stray=false;
    const ctx={getImageData:(left,top,w,h)=>{
      const data=new Uint8Array(w*h*4).fill(250);
      for(let i=0;i<w*h;i++)data[i*4+3]=255;
      for(let i=0;i<12;i++)data.set([32,32,32,255],4*(w*5+10+i));
      if(stray)data.set([150,80,100,255],4*(w*6+14));
      return {data};
    }};
    tweak(entry,nodes,()=>{stray=true;});
    make(nodes,ctx,150,80);
    return line.inkSample;
  }
  const sample=run();
  assert.equal(sample.left,9);
  assert.equal(sample.pixels.length,sample.width*sample.height*4);
  assert.equal(run(e=>{e.clip[0]=11}),undefined);
  assert.equal(run((_e,ns)=>ns.push({x:30,y:12,clip:[0,0,150,80],node:{kind:'svg',width:8,height:8}})),undefined);
  assert.equal(run((_e,_n,tint)=>tint()),undefined);
});
