'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const D = require('../extension/documents.js');
const L = require('../extension/legacy-office.js');
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
// Minimal self-contained CFBs, with no copies of third-party Word or PowerPoint files.
function cfb(names) {
  const END=0xfffffffe, FREE=0xffffffff;
  const parts=Object.entries(names);
  const bytes=Buffer.alloc((3+parts.length*8)*512);
  const sector=i=>bytes.subarray((i+1)*512, (i+2)*512);
  const head=sector(-1), fat=sector(0), dir=sector(1);
  head.writeUInt32LE(0xe011cfd0); head.writeUInt32LE(0xe11ab1a1,4);
  for (const [at,n] of [[26,3],[28,0xfffe],[30,9],[32,6]]) head.writeUInt16LE(n,at);
  for (const [at,n] of [[44,1],[48,1],[56,4096],[60,END],[68,END],[76,0]]) head.writeUInt32LE(n,at);
  head.fill(255,80); fat.fill(255); fat.writeUInt32LE(0xfffffffd,0); fat.writeUInt32LE(END,4);
  function entry(id,name,start,len,child=FREE,right=FREE) {
    const p=id*128;
    dir.write(name,p,'utf16le'); dir.writeUInt16LE(name.length*2+2,p+64);
    dir[p+66]=id?2:5;dir[p+67]=1;
    for (const [at,n] of [[68,FREE],[72,right],[76,child],[116,start],[120,len]]) dir.writeUInt32LE(n,p+at);
  }
  entry(0,'Root Entry',END,0,1);
  parts.forEach(([name,body],i)=>{
    const start=2+8*i;
    entry(i+1,name,start,4096,FREE,i+1<parts.length?i+2:FREE);
    for(let j=0;j<8;j++)fat.writeUInt32LE(j===7?END:start+j+1,(start+j)*4);
    body.copy(bytes,(start+1)*512);
  });
  return bytes;
}
function binaryWord(flags=0) {
  const main=Buffer.alloc(4096),table=Buffer.alloc(4096);
  main.writeUInt16LE(0xa5ec);main.writeUInt16LE(0xc1,2);main.writeUInt16LE(flags,10);
  main.writeUInt16LE(14,32);main.writeUInt16LE(22,62);main.writeUInt16LE(34,152);
  const ansi='A simple \x13HYPERLINK hidden\x14field\x15\r', wide='Basic Notions 数列\r';
  main.writeUInt32LE(ansi.length+wide.length,76);
  main.writeUInt32LE(0,154+33*8); main.writeUInt32LE(33,158+33*8);
  main.write(ansi,650,'latin1');main.write(wide,950,'utf16le');
  table[0]=2;table.writeUInt32LE(28,1);
  table.writeUInt32LE(ansi.length,9);table.writeUInt32LE(ansi.length+wide.length,13);
  table.writeUInt32LE(0x40000000+650*2,19);table.writeUInt32LE(950,27);
  return cfb({WordDocument:main,'0Table':table});
}
function binarySlides() {
  function rec(type,info,flags=0){
    const header=Buffer.alloc(8);header.writeUInt16LE(flags);header.writeUInt16LE(type,2);header.writeUInt32LE(info.length,4);
    return Buffer.concat([header,info]);
  }
  const main=Buffer.alloc(4096),user=Buffer.alloc(4096);
  user.writeUInt16LE(0xff6,2);user.writeUInt32LE(40,16);
  const edit=Buffer.alloc(28);edit.writeUInt32LE(90,12);edit.writeUInt32LE(1,16);
  rec(0xff5,edit).copy(main,40);
  rec(0x1772,Buffer.concat([u32((3<<20)|1),u32(200),u32(400),u32(600)])).copy(main,90);
  const list=Buffer.concat([rec(0x3f3,u32(3)),rec(0xfa8,Buffer.from('First slide\rBasic')),rec(0x3f3,u32(2))]);
  rec(0x3e8,rec(0xff0,list,15),15).copy(main,200);
  const text=rec(0xfa0,Buffer.from('Second slide 课件','utf16le'));
  rec(0x3ee,rec(0x40c,rec(0xf004,rec(0xf00d,text),15),15),15).copy(main,400);
  rec(0x3ee,Buffer.alloc(0),15).copy(main,600);
  rec(0xfa8,Buffer.from('Historical text should be ignored')).copy(main,800);
  return cfb({'Current User':user,'PowerPoint Document':main});
}
test('Legacy DOC decodes the main Word story, mixed runs and field results only',async()=>{
  const doc=await D.openFileData(binaryWord(),'example.DOC');
  assert.deepEqual(await doc.page(0),['A simple field','Basic Notions 数列']);
  assert.throws(()=>L.openLegacy(binaryWord(0x100),'doc'),/加密/);
});
test('Legacy slides follow presentation order, include inline shape text, and ignore historical text',async()=>{
  for(const ext of ['ppt','pps']){
    const doc=await D.openFileData(binarySlides(),'example.'+ext);
    assert.equal(doc.count,2);
    assert.deepEqual(await doc.page(0),['First slide','Basic']);
    assert.deepEqual(await doc.page(1),['Second slide 课件']);
  }
});
test('Corrupt CFB chains, invalid slide directory and old-format truncation stop with actionable errors',()=>{
  const loop=binaryWord();loop.writeUInt32LE(2,512+2*4);
  const invalid=binarySlides();invalid.writeUInt32LE(0xffffffff,11*512+90+12);
  for(const file of [loop,invalid,binaryWord().subarray(0,511),Buffer.from('bad')])
    assert.throws(()=>L.openLegacy(file,file===invalid?'ppt':'doc'),/另存为/);
});
