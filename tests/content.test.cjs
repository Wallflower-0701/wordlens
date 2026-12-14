'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const vm = require('node:vm'), fs = require('node:fs'), path = require('node:path');
const core = require('../extension/core.js');

function events() {
  const handlers = new Map();
  return { addEventListener(type, fn) { if (!handlers.has(type)) handlers.set(type, []); handlers.get(type).push(fn); },
    emit(type, event = {}) { return Promise.all((handlers.get(type) || []).map(fn => fn(event))); } };
}
function element() {
  const children = [];
  return { ...events(), nodeType: 1, hidden: false, isConnected: true,
    style: { setProperty() {} }, classList: { add() {}, remove() {}, toggle() {} },
    set innerHTML(_) { throw Error('Trusted Types required'); },
    append(...items) { children.push(...items); }, replaceChildren() { children.length=0; },
    setAttribute(name,value) { this[name]=value; }, closest() { return null; }, contains() { return false; },
    getBoundingClientRect() { return { left: 20, top: 20, bottom: 40, right: 100, width: 80, height: 20 }; },
    matches() { return false; }, showPopover() {}, hidePopover() {},
    querySelector(selector) {
      for (const child of children) {
        if ('.' + child.className === selector) return child;
        const match=child.querySelector?.(selector); if(match)return match;
      }
      return null;
    },
    attachShadow() { return this.shadowRoot = element(); }
  };
}
async function page(worker, options = {}) {
  const ports = [], requests = [], nodes = [];
  let runtimeListener, storageListener;
  const range = element();
  const selection = { isCollapsed: false, rangeCount: 1, anchorNode: range, focusNode: range, toString: () => 'Basic', getRangeAt: () => range };
  const readerBody = { contains: node => node === range };
  const document = { ...events(), documentElement: element(), activeElement: element(), hasFocus: () => true,
    getElementById(id) { return id === "page-content" ? readerBody : null; },
    createElementNS() { return element(); },
    createElement() { const node = element(); nodes.push(node); return node; }, createTextNode(text) { return text; } };
  const window = { ...events(), getSelection: () => selection, innerWidth: 1200, innerHeight: 900 };
  const chrome = { runtime: { id: 'test', getURL: name => 'chrome-extension://test/' + name,
    onMessage: { addListener(fn) { runtimeListener = fn; } },
    connect({ name }) {
      const listeners = [];
      const port = { name, sender: { id: 'test', tab: { id: 7 }, frameId: 0 }, disconnected: false,
        onDisconnect: { addListener(fn) { listeners.push(fn); } },
        disconnect() { this.disconnected = true; listeners.forEach(fn => fn()); } };
      worker?.chrome.runtime.onConnect.emit(port);
      ports.push(port); return port;
    },
    async sendMessage(message) {
      requests.push(message);
      if (options.send) return options.send(message);
      if (worker) return worker.dispatch(message, { id: 'test', tab: { id: 7 } });
      return message.type === 'speak' ? { status: 'ok' } : { status: 'ok', kind: 'word', word: 'basic', definitions: ['基本'] };
    } }, storage: { local: { async get() { return { settings: options.settings || {} }; } }, onChanged: { addListener(fn) { storageListener = fn; } } } };
  const context = vm.createContext({ document, window, chrome, WordLensCore: core, location: { href: options.reader ? 'chrome-extension://test/reader.html' : 'file:///C:/lesson.html' }, setTimeout, clearTimeout });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../extension/content.js'), 'utf8'), context);
  await new Promise(resolve => setImmediate(resolve));
  const lookup = () => new Promise(resolve => runtimeListener({ type: options.reader ? 'lookup-in-reader' : 'lookup-selection' }, { id: 'test' }, resolve));
  return { ports, requests, document, window, selection, lookup, range, cardState(){
    let result;
    runtimeListener({type:'page-card-state'},{id:'test'},value=>{result=value;});
    return result;
  }, settings: (value = {}) => storageListener({ settings: { newValue: value } }, 'local'),
    card: () => nodes.find(node => node.id === 'wordlens-card-host') };
}

test('The actual HTML card retains selection ownership through speech and close until a new page gesture', async () => {
  const h = await page(); await h.lookup();
  assert.equal(h.ports.length, 1); assert.equal(h.ports[0].name, 'wordlens-page-card');
  const card = h.card();
  await card.shadowRoot.querySelector('.speak').emit('click');
  await card.shadowRoot.querySelector('.speak').emit('click');
  assert.equal(h.ports.length, 1); assert.equal(h.ports[0].disconnected, false);
  assert.equal(h.requests.filter(x => x.type === 'lookup').length, 1);
  assert.equal(h.requests.filter(x => x.type === 'speak').length, 2); assert.equal(card.hidden, false);
  await card.shadowRoot.querySelector('.close').emit('click');
  assert.equal(card.hidden, true); assert.equal(h.ports[0].disconnected, false);
  await h.document.emit('pointerdown', { isTrusted: true, composedPath: () => [] });
  assert.equal(h.ports[0].disconnected, true);
  await h.lookup(); assert.equal(h.ports.length, 2); assert.equal(card.hidden, false);
});

test('Real content and worker suppress native mouse-up capture after both speech and closing the HTML card', async t => {
  const { background, tick } = require('./background-harness.cjs');
  const worker = await background({ nativeEnabled: true });
  t.after(() => worker.chrome.storage.onChanged.emit({ settings: { newValue: {} } }, 'local'));
  const native = worker.ports[0]; await native.onMessage.emit({ type: 'ready', version: '1.3.12' });
  const h = await page(worker); await h.lookup(); worker.advance(60000);
  await h.card().shadowRoot.querySelector('.speak').emit('click');
  await native.onMessage.emit({ type: 'selection', requestId: 'a'.repeat(32), text: 'Basic' }); await tick();
  assert.deepEqual(worker.spoken, ['Basic']); assert.equal(native.sent.at(-1).type, 'dismiss');
  await h.card().shadowRoot.querySelector('.close').emit('click');
  worker.advance(10000);
  for (const message of [
    { type: 'selection', requestId: 'b'.repeat(32), text: 'Basic' },
    { type: 'capture-empty', requestId: 'c'.repeat(32) }
  ]) { await native.onMessage.emit(message); await tick(); assert.equal(native.sent.at(-1).type, 'dismiss'); }
  assert.equal(h.card().hidden, true); assert.equal(native.sent.filter(x => x.type === 'result').length, 0);
  // Closing must not permanently disable the next intentionally selected word.
  await h.document.emit('pointerdown', { isTrusted: true, composedPath: () => [] });
  h.selection.toString = () => 'Sequence'; await h.lookup();
  assert.equal(h.card().hidden, false); assert.equal(h.card().shadowRoot.querySelector('.word').textContent, 'Sequence');
});

test('Closing or pressing Escape cancels queued HTML inspection instead of reopening the card', async () => {
  for (const close of [h => h.card().shadowRoot.querySelector('.close').emit('click'),
    h => h.document.emit('keyup', { isTrusted: true, key: 'Escape' })]) {
    const h = await page();
    await h.document.emit('pointerup', { isTrusted: true, button: 0, composedPath: () => [] });
    await h.lookup(); await close(h);
    await new Promise(resolve => setTimeout(resolve, 70));
    assert.equal(h.card().hidden, true); assert.equal(h.requests.filter(x => x.type === 'lookup').length, 1);
    assert.equal(h.ports[0].disconnected, false);
    await h.window.emit('pagehide'); assert.equal(h.ports[0].disconnected, true);
  }
});

test('HTML ownership ends when the document leaves, settings change or the underlying selection disappears', async () => {
  for (const close of [h => h.window.emit('pagehide'), h => h.window.emit('blur'),
    h => { h.document.hidden = true; return h.document.emit('visibilitychange'); },
    h => h.settings(), h => { h.selection.isCollapsed = true; return h.document.emit('selectionchange'); }]) {
    const h = await page(); await h.lookup(); await close(h);
    assert.equal(h.ports[0].disconnected, true); assert.equal(h.card().hidden, true);
  }
});

test('An interrupted page ownership connection is renewed before the next speech request', async () => {
  const h = await page(); await h.lookup(); h.ports[0].disconnect();
  await h.card().shadowRoot.querySelector('.speak').emit('click');
  assert.equal(h.ports.length, 2); assert.equal(h.ports[1].disconnected, false);
  assert.equal(h.requests.filter(x => x.type === 'speak').length, 1);
});

const pause = () => new Promise(resolve => setTimeout(resolve, 75));
const gesture = (h, fields) => ({ isTrusted: true, button: 0, target:h.range, pointerId: 1, composedPath: () => [], ...fields });

test('Reader and web copy mode only handle trusted selection copy, never plain mouse-up or editable text', async()=>{
  for (const reader of [false,true]) {
    const h = await page(null,{reader,settings:{lookupMode:'copy'}});
    await h.document.emit('pointerup',gesture(h)); await pause();
    await h.document.emit('copy',gesture(h,{isTrusted:false}));
    assert.equal(h.requests.length,0);
    h.range.isContentEditable = true;
    await h.document.emit('copy',gesture(h)); assert.equal(h.requests.length,0);
    h.range.isContentEditable = false;
    h.selection.toString = () => 'Take care of';
    await h.document.emit('copy',gesture(h)); await h.document.emit('copy',gesture(h));
    assert.equal(h.requests.length,1); assert.equal(h.requests[0].word,'Take care of');
    assert.equal(h.card().shadowRoot.querySelector('.word').textContent,'Take care of');
  }
});

test('Reader has explicit command, shortcut and context actions without triggering on navigation labels',async()=>{
  const h=await page(null,{reader:true,settings:{lookupMode:'shortcut'}});
  await h.document.emit('pointerup',gesture(h)); await pause(); assert.equal(h.requests.length,0);
  const outside = element();
  h.selection.anchorNode=outside;
  await h.document.emit('wordlens-lookup-current'); assert.equal(h.requests.length,0);
  h.selection.anchorNode=h.range;
  let prevented=0;
  await h.document.emit('keydown',gesture(h,{altKey:true,code:'KeyW',preventDefault(){ prevented++; }}));
  await h.lookup(); assert.equal(h.requests.length,1);
  await h.document.emit('wordlens-document-reset'); assert.equal(h.card().hidden,true);
  h.settings({lookupMode:'context'});
  await h.document.emit('contextmenu',gesture(h,{preventDefault(){prevented++;}}));
  assert.equal(prevented,2); assert.equal(h.requests.length,2);
  await h.document.emit('wordlens-document-reset'); await h.document.emit('wordlens-lookup-current');
  assert.equal(h.requests.length,3);
  h.settings({enabled:false}); await h.document.emit('wordlens-lookup-current'); assert.equal(h.requests.length,3);
});

test('Reader honors Alt held at drag start, ignores toolbar mouse-up, and maintains valid selection during resize',async()=>{
  const h=await page(null,{reader:true,settings:{trigger:'alt'}});
  await h.document.emit('pointerdown',gesture(h,{altKey:true})); await h.document.emit('pointerup',gesture(h,{altKey:false}));
  await pause();
  assert.equal(h.requests.length,1);await h.window.emit('resize');assert.equal(h.card().hidden,false);
  await h.window.emit('scroll',{target:element(),composedPath:()=>[]}); assert.equal(h.card().hidden,false);
  await h.document.emit('pointerdown',gesture(h));await h.document.emit('pointerup',gesture(h,{target:element(),altKey:true}));
  await pause();assert.equal(h.requests.length,1);
  await h.document.emit('pointerup',gesture(h));await pause();assert.equal(h.requests.length,1);
});

test('Reader page reset discards a delayed lookup without speaking or restoring its old heading',async()=>{
  let finish;
  const h=await page(null,{reader:true,settings:{autoSpeak:true},send:msg=>msg.word==='Basic'?new Promise(resolve=>{finish=resolve}):{status:'ok',kind:'word',definitions:['新释义']}});
  await h.lookup();await h.document.emit('wordlens-document-reset');
  h.selection.toString=()=> 'sequence';await h.lookup();
  finish({status:'ok',kind:'word',definitions:['旧释义']});await pause();
  assert.equal(h.card().shadowRoot.querySelector('.word').textContent,'sequence');
  assert.deepEqual(h.requests.filter(r=>r.type==='speak').map(r=>r.word),['sequence']);
});

test('Manual speech during a lookup never doubles the automatic reading and remains usable after misses',async()=>{
  let finish;
  const h=await page(null,{settings:{autoSpeak:true},send:msg=>msg.type==='lookup'?new Promise(resolve=>{finish=resolve}):{status:'ok'}});
  await h.lookup();const speaker=h.card().shadowRoot.querySelector('.speak');
  await speaker.emit('click');finish({status:'ok',kind:'word',definitions:['基本']});await pause();
  assert.equal(h.requests.filter(r=>r.type==='speak').length,1);
  h.selection.toString=()=> 'unlistedword';await h.lookup();finish({status:'not-found'});await pause();
  assert.equal(speaker.disabled,false);await speaker.emit('click');
  assert.deepEqual(h.requests.filter(r=>r.type==='speak').map(r=>r.word),['Basic','unlistedword']);
});

test('A live HTML selection wins the native race before rendering and during a button action, but an empty page does not', async()=>{
  const h=await page();
  assert.equal(h.cardState()?.handled,true);
  await h.document.emit('pointerup',gesture(h,{target:{closest:()=>true}})); await pause();
  assert.equal(h.requests.length,0);
  await h.lookup();
  assert.equal(h.cardState()?.visible,true);
  await h.card().shadowRoot.querySelector('.close').emit('click');
  assert.equal(h.cardState()?.handled,true);
  h.selection.isCollapsed=true;
  assert.equal(h.cardState(),undefined);
  h.selection.isCollapsed=false; h.document.hasFocus=()=>false;
  assert.equal(h.cardState(),undefined);
});
