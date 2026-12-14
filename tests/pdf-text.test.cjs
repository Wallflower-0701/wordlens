'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const P=require('../extension/pdf-text.js'),D=require('../extension/documents.js'),core=require('../extension/core.js');
const {texLigaturePdf}=require('./fixtures.cjs');
const fs=require('node:fs/promises'),path=require('node:path'),zlib=require('node:zlib');
const dictionary=core.createDictionary(async prefix=>JSON.parse(zlib.gunzipSync(await fs.readFile(path.resolve(__dirname,'../extension/data',prefix+'.json.gz')))));

test('A real Type3 TeX PDF reaches the dictionary as find, while unknown-font bytes remain invalid',async()=>{
  const pdfjs=await import('../extension/vendor/pdfjs/pdf.mjs');
  for (const tex of [true,false]) {
    const task=pdfjs.getDocument({data:new Uint8Array(texLigaturePdf(tex)),fontExtraProperties:true,isEvalSupported:false,useWasm:false,
      standardFontDataUrl:path.resolve(__dirname,'../extension/vendor/pdfjs/standard_fonts')+'/'});
    try {
      const doc=await task.promise,page=await doc.getPage(1),info=(await doc.getMetadata()).info;
      const raw=D.pdfLines((await page.getTextContent()).items).join(' ');
      assert.equal(raw,'\u001cnd'); assert.equal(core.normalizeText(raw),null);
      const result=await P.pageText(page,pdfjs,info),selected=D.pdfLines(result.items).join(' ');
      if(tex){
        assert.equal(selected,'find'); assert.equal(result.repairedMappings,1);
        const input=core.normalizeText(selected); assert.equal(input.text,'find');
        const entry=await dictionary.lookup(input.text); assert.equal(entry.query,'find'); assert.match(entry.definitions.join(' '),/发现|找到/);
      } else { assert.equal(selected,raw); assert.equal(result.repairedMappings,0); assert.equal(core.normalizeText(selected),null); }
    } finally { await task.destroy(); }
  }
});

test('Conflicting glyph evidence and missing operators never turn a control byte into a guessed word',()=>{
  const info={Creator:'TeX',Producer:'pdfTeX'},OPS={setFont:1,showText:2};
  const good={type:'Type3',differences:new Map([[28,'a28'],[100,'a100'],[110,'a110']])};
  const glyph={unicode:'\u001c',originalCharCode:28,operatorListId:'a28'};
  const operators={fnArray:[1,2,1,2],argsArray:[['good'],[[glyph]],['unknown'],[[glyph]]]};
  const items=[{str:'\u001cnd and \u001clled'}];
  const repairs=P.repairsForPage(info,operators,name=>name==='good'?good:{type:'Type1'},OPS,items);
  assert.equal(repairs.size,0); assert.equal(P.normalizeItems(items,repairs)[0].str,items[0].str);
  assert.equal(P.repairsForPage(info,{fnArray:[1,2],argsArray:[['good'],[[glyph]]]},()=>good,OPS,items).size,0);
  assert.equal(P.normalizeItems([{str:'ﬁnd ﬂow oﬃce'}])[0].str,'find flow office');
});

test('An unreadable font keeps the page available without guessing its control characters',async()=>{
  const content={items:[{str:'\u001cnd'},{str:'ﬁlled'}]};
  const result=await P.pageText({getTextContent:async()=>content,getOperatorList:async()=>{throw Error('Bad font');}},{OPS:{}},{Creator:'TeX',Producer:'pdfTeX'});
  assert.equal(result.items[0].str,'\u001cnd');assert.equal(result.items[1].str,'filled');assert.equal(result.repairedMappings,0);
});

test('Positioned text selection joins adjacent styled spans and restores spaces, visible EOL, and partial endpoints',()=>{
  const item=(str,x,y=160,width=str.length*6)=>({str,transform:[12,0,0,12,x,y],height:12,width});
  const items=[item('Read Ba',10), item('sic',52),item('Notions',74),item('',116),item('in the book.',10,143)];
  items[3].hasEOL=true;
  const divs=items.map(row=>({firstChild:row.str?{nodeType:3,data:row.str,length:row.str.length}:null}));
  P.registerLayer(divs,items);
  function select(a,start,b,end) {
    return P.selectionText({rangeCount:1,toString:()=> 'wrong browser selection',getRangeAt:()=>({
      startContainer:divs[a].firstChild,startOffset:start,endContainer:divs[b].firstChild,endOffset:end})});
  }
  assert.equal(select(0,5,1,3),'Basic');
  assert.equal(select(0,5,2,7),'Basic Notions');
  assert.equal(select(1,0,4,6),'sic Notions\nin the');
  assert.equal(select(4,7,4,11),'book');
  assert.equal(P.selectionText({rangeCount:1,getRangeAt:()=>({}),toString:()=> 'ordinary text'}),'ordinary text');
  assert.equal(P.separator({str:'a',width:12,transform:[0,12,-12,0,10,10]}, {str:'b',transform:[0,12,-12,0,10,26]}),' ');
});

test('Double-click expands only the word under the pointer and does not steal an adjacent hit',()=>{
  const a={nodeType:3,data:'Try Ba',length:6},b={nodeType:3,data:'sic next',length:8};
  P.registerLayer([{firstChild:a},{firstChild:b}],[{str:a.data},{str:b.data}]);
  const oldDoc=global.document,oldWindow=global.window;
  const hits=[];
  global.document={caretRangeFromPoint:()=>({startContainer:b,startOffset:1}),createRange:()=>({
    setStart(n,i){this.start=[n,i]},setEnd(n,i){this.end=[n,i]},getClientRects(){return [{left:10,top:20,right:60,bottom:35}];}
  })};
  global.window={getSelection:()=>({removeAllRanges(){},addRange(r){hits.push(r)}})};
  try {
    const event={target:{closest:()=>({contains:()=>true})},button:0,clientX:18,clientY:30};
    P.selectPdfWord(event); P.selectPdfWord({...event,clientX:102}); P.selectPdfWord({...event,button:2});
    assert.equal(hits.length,1);assert.deepEqual(hits[0].start,[a,4]);assert.deepEqual(hits[0].end,[b,3]);
  } finally {global.document=oldDoc;global.window=oldWindow;}
});

test('Rotated text in reading mode keeps words, spaces and visual lines consistent with the PDF layer',()=>{
  const run=(str,x,y)=>({str,transform:[0,12,-12,0,x,y],height:12,width:str.length*6});
  const rows=[run('Ba',20,10),run('sic',20,22),run('Notions',20,45),run('Read',40,10),
    {str:'',hasEOL:true},run('on',40,38)];
  assert.deepEqual(D.pdfLines(rows),['Basic Notions','Read','on']);
});
