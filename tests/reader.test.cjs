'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const vm = require('node:vm'), fs = require('node:fs'), path = require('node:path');
const core = require('../extension/core.js');
const tick = () => new Promise(resolve => setImmediate(resolve));
function delayed() { let resolve; return { promise: new Promise(r => { resolve = r; }), finish(value) { resolve(value); } }; }

class MockElement {
  constructor() { this.children = []; this.handlers = {}; this.classList = {add(){},remove(){},toggle(){}};this.textContent=''; }
  addEventListener(type, fn) { (this.handlers[type] ||= []).push(fn); }
  dispatchEvent(event) { return Promise.all((this.handlers[event.type] || []).map(fn=>fn(event))); }
  contains(node) { return node === this || this.children.includes(node); }
  setAttribute(name, value) { this[name]=value; }
  querySelector(tag) { return this.children.find(c=>c.tag===tag || (tag.startsWith('.') && c.className===tag.slice(1))); }
  replaceChildren(...children) { this.children=[];this.append(...children); }
  append(...children) { for(const child of children) this.children.push(...(child.fragment ? child.children : [child])); }
  prepend(node) { this.children.unshift(node); }
  scrollIntoView() { this.scrolled=true; }
  get lines() { return this.children.map(c=>c.textContent); }
}
function reader(parse,recognize) {
  const nodes = new Map(), document = new MockElement(), window = new MockElement();
  const get = id => { if (!nodes.has(id)) nodes.set(id,new MockElement()); return nodes.get(id); };
  document.getElementById=get;document.body=new MockElement();
  document.createElement=tag=>Object.assign(new MockElement(),{tag});
  document.createDocumentFragment=()=>Object.assign(new MockElement(),{fragment:true});
  const selected={isCollapsed:true,resets:0,removeAllRanges(){this.resets++;}};
  window.getSelection=()=>selected;window.scrollTo=()=>{};
  const chrome={storage:{local:{get:async()=>({settings:{lookupMode:'copy'}})},onChanged:{addListener(){}}}};
  const context={document,window,Event,chrome,WordLensCore:core,WordLensPdfText:{selectionText:sel=>sel.value},WordLensDocuments:{openFileData:parse,LIMITS:{file:1e6},extensions:['pdf','doc']},
    WordLensRaster:{recognize},setTimeout,clearTimeout};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../extension/reader.js'),'utf8')+
    '\nthis.api={openFile,renderPage,closeDocument,recognizePage};',context);
  return {...context.api,get,selected,document};
}
const file=name=>({name,size:1,arrayBuffer:async()=>new ArrayBuffer(1)});
const doc=(title,props={})=>({kind:'slides',count:2,unit:'张',page:async i=>[title+' '+i],destroy(){this.closed=true;},...props});

test('A slow example, parser or page render cannot replace a later file, or restore it after close',async()=>{
  const pending=delayed(),render=delayed(),example=delayed();
  const old=doc('old',{page:()=>render.promise}), late=doc('late'),current=doc('current');
  const h=reader((_,name)=>name==='late'?pending.promise:name==='old'?old:current);
  const a=h.openFile(example.promise), b=h.openFile(file('late')); await tick();
  const c=h.openFile(file('old'));await tick();await h.openFile(file('current'));
  render.finish(['wrong page']); pending.finish(late); example.finish(file('old'));await Promise.all([a,b,c]);
  assert.equal(late.closed,true); assert.equal(old.closed,true);
  assert.equal(h.get('file-name').textContent,'current');assert.deepEqual(h.get('original').lines,['current 0']);
  assert.match(h.get('mode-label').textContent,/Ctrl/);
  await h.renderPage(1); assert.equal(h.get('next').disabled,true); assert.equal(h.get('previous').disabled,false);
  const waiting=delayed();const job=h.openFile(waiting.promise);h.closeDocument();waiting.finish(file('late'));await job;
  assert.equal(current.closed,true); assert.equal(h.get('document').hidden,true);
  assert.equal(h.get('file-name').textContent,'');assert.deepEqual(h.get('original').lines,[]);
});

test('An invalid replacement preserves the previous page and reports the actual error', async()=>{
  const good=doc('first');
  const h=reader((_,name)=>{ if(name==='bad')throw new Error('Damaged archive');return good;});
  await h.openFile(file('good'));await h.renderPage(1);await h.openFile(file('bad'));
  assert.equal(good.closed,undefined);assert.equal(h.get('message').textContent,'Damaged archive');
  assert.equal(h.get('page').value,'1');assert.deepEqual(h.get('original').lines,['first 1']);
  assert.equal(h.get('document')['aria-busy'],'false');
  await h.get('dismiss-message').dispatchEvent(new Event('click'));
  assert.equal(h.get('message').textContent,'');
});

test('Reader OCR runs on demand, caches by page, and drops delayed recognition across file switches', async()=>{
  const pending=delayed();let calls=0;
  const source=doc('scan',{kind:'pdf',render:async()=>false,raster:async index=>({index})});
  const h=reader((_,name)=>name==='scan'?source:doc('text'),async canvas=>{calls++;return canvas.index?pending.promise:['Basic Notions'];});
  await h.openFile(file('scan'));assert.equal(calls,0);assert.equal(h.get('recognize').hidden,false);
  assert.equal(h.get('scan-hint').hidden,false);
  await h.recognizePage(); await h.recognizePage();assert.equal(calls,1);
  assert.equal(h.get('scan-hint').hidden,true);
  assert.ok(h.get('recognized').lines.includes('Basic Notions'));
  await h.renderPage(1); assert.equal(h.get('recognized').hidden,true);
  const old=h.recognizePage();await tick();assert.equal(calls,2);
  await h.openFile(file('new'));pending.finish(['Wrong old text']);await old;
  assert.deepEqual(h.get('original').lines,['text 0']);assert.equal(h.get('recognized').hidden,true);
  assert.equal(h.get('recognize').hidden,true); assert.equal(h.get('message').textContent,'');
});

test('Narrow PDF shortcut changes only the current readable page and the lookup button explains invalid selections', async()=>{
  const pdf=doc('page',{kind:'pdf',render:async index=>index===1});
  const h=reader(()=>pdf);
  await h.openFile(file('scan.pdf'));
  assert.equal(h.get('read-text').hidden,true);
  await h.renderPage(1);
  assert.equal(h.get('read-text').hidden,false);
  await h.get('read-text').dispatchEvent(new Event('click'));
  assert.equal(h.get('read-text').hidden,true);
  assert.equal(h.get('pdf-mode').value,'text');
  assert.equal(h.get('page').value,'1');
  assert.deepEqual(h.get('original').lines,['page 1']);
  const button=h.get('lookup'), message=h.get('message');
  let queries=0;
  h.document.addEventListener('wordlens-lookup-current',()=>queries++);
  await button.dispatchEvent(new Event('click'));
  assert.match(message.textContent,/请先/);
  Object.assign(h.selected,{rangeCount:1,isCollapsed:false,value:'中英 text',getRangeAt:()=>({commonAncestorContainer:h.get('page-content')})});
  await button.dispatchEvent(new Event('click'));
  assert.match(message.textContent,/请只选英文/);
  assert.equal(queries,0);
  h.selected.value='word';
  await h.document.dispatchEvent(new Event('selectionchange'));
  assert.equal(message.textContent,'');
  await button.dispatchEvent(new Event('click'));
  assert.equal(queries,1);
});

test('A corrupt single slide discovered during lazy extraction cannot displace the previous open document',async()=>{
  const good=doc('unchanged');
  const bad=doc('broken',{count:1, page:async()=>{ throw Error('damaged slide'); }});
  const h=reader((_,name)=>name==='bad.pptx'?bad:good);
  await h.openFile(file('good.doc')); await h.renderPage(1);
  await h.openFile(file('bad.pptx'));
  assert.equal(h.get('file-name').textContent,'good.doc');
  assert.deepEqual(h.get('original').lines,['unchanged 1']);
  assert.equal(bad.closed,true);assert.equal(good.closed,undefined);
  assert.equal(h.get('message').textContent,'damaged slide');
});
test('OCR in PDF text mode removes the empty placeholder and restores the next page',async()=>{
  const pdf=doc('page',{kind:'pdf',render:async()=>false,page:async index=>index?['Next page']:[],raster:async()=>({})});
  const h=reader(()=>pdf,async()=>['Basic Notions']);
  await h.openFile(file('scans.pdf'));
  h.get('pdf-mode').value='text';
  await h.renderPage(0);
  assert.equal(h.get('original').hidden,false);
  await h.recognizePage();
  assert.equal(h.get('original').hidden,true);
  assert.equal(h.get('recognized').hidden,false);
  await h.renderPage(1);
  assert.equal(h.get('original').hidden,false);assert.deepEqual(h.get('original').lines,['Next page']);
  assert.equal(h.get('recognized').hidden,true);
});
