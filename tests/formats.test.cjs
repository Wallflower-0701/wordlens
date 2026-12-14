'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DOMParser } = require('@xmldom/xmldom');
const D = require('../extension/documents.js');
require('../extension/legacy-office.js');
const { zip, presentationFiles, wordFiles } = require('./fixtures.cjs');

const open = (files, ext) => D.openFileData(zip(files), 'lesson.' + ext, { parser: DOMParser });
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const S = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';

test('Office types include slide shows, macro containers, UTF-16 XML and mislabeled legacy extensions', async () => {
  for (const ext of ['PPSX', 'PpSm', 'pptm', 'ppt', 'pps']) {
    const model = await open(presentationFiles, ext);
    assert.equal(model.count, 3);
    assert.equal((await model.page(0))[0], 'Basic Notions');
  }
  const path = 'word/document.xml';
  for (const ext of ['DOCM', 'doc']) {
    const model = await open({ [path]: Buffer.from('\ufeff' + wordFiles[path], 'utf16le') }, ext);
    assert.equal((await model.page(0))[0], 'Basic Notions');
  }
});

test('Strict Word and PPT namespaces read once and remove deleted runs, duplicate fallback and nested paragraph copies', async () => {
  const doc = '<w:document xmlns:w="http://purl.oclc.org/ooxml/wordprocessingml/main" xmlns:m="urn:test"><w:body>' +
    '<w:del><w:p><w:r><w:t>Deleted</w:t></w:r></w:p></w:del>' +
    '<m:AlternateContent><m:Choice><w:p><w:r><w:t>Choice</w:t></w:r></w:p></m:Choice>' +
    '<m:Fallback><w:p><w:r><w:t>Duplicate</w:t></w:r></w:p></m:Fallback></m:AlternateContent>' +
    '<w:p><w:r><w:t>well</w:t><w:noBreakHyphen/><w:t>known</w:t></w:r><w:txbxContent><w:p><w:r><w:t>Aside</w:t></w:r></w:p></w:txbxContent></w:p>' +
    '</w:body></w:document>';
  assert.deepEqual(await (await open({ 'word/document.xml': doc }, 'docx')).page(0), ['Choice','well-known','Aside']);
  const strict = Object.fromEntries(Object.entries(presentationFiles).map(([name, xml]) => [name,xml
    .replaceAll(R, 'http://purl.oclc.org/ooxml/officeDocument/relationships')
    .replace(/http:\/\/schemas\.openxmlformats\.org\/(drawingml|presentationml)\/2006\/main/g,'http://purl.oclc.org/ooxml/$1/main')]));
  assert.equal((await (await open(strict, 'pptx')).page(0))[0],'Basic Notions');
});

test('Slide image extraction is lazy, local, page-specific and excludes external resources', async () => {
  const path = 'ppt/slides/slide2.xml';
  const bytes = Buffer.from([137,80,78,71,0,1,0,255]);
  const files = { ...presentationFiles, [path]: presentationFiles[path].replace('</p:spTree>',
    '<a:blip xmlns:r="' + R + '" r:embed="picture"/><a:blip xmlns:r="' + R + '" r:embed="remote"/>' +
    '<a:blip xmlns:r="' + R + '" r:embed="outside"/></p:spTree>'),
    'ppt/slides/_rels/slide2.xml.rels': '<Relationships xmlns="' + REL + '">' +
      '<Relationship Id="picture" Type="' + R + '/image" Target="../media/n1.png"/>' +
      '<Relationship Id="remote" Type="' + R + '/image" TargetMode="External" Target="https://example.com/image.png"/>' +
      '<Relationship Id="outside" Type="' + R + '/image" Target="../../other/data.png"/></Relationships>',
      'ppt/media/n1.png': bytes };
  const model = await open(files, 'pptx');
  const images = await model.images(0);
  assert.equal(images.length, 1);
  assert.deepEqual(Buffer.from(await images[0]()),bytes);
  assert.deepEqual(await model.images(1), []);
});

test('XLSX and XLSM follow visible tab order, rich/inline strings, hidden rows and columns, formulas and cached values', async () => {
  const files = {
    'xl/workbook.xml': '<workbook xmlns="' + S + '" xmlns:r="' + R + '"><sheets><sheet name="Course" r:id="b"/>' +
      '<sheet name="Skip" state="veryHidden" r:id="c"/><sheet name="Glossary" r:id="a"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships xmlns="' + REL + '"><Relationship Id="a" Type="' + R +
      '/worksheet" Target="worksheets/A.xml"/><Relationship Id="b" Type="' + R + '/worksheet" Target="/xl/worksheets/B.xml"/></Relationships>',
    'xl/sharedStrings.xml': '<sst xmlns="' + S + '"><si><r><t>seq</t></r><r><t>uence</t></r><rPh><t>extra</t></rPh></si></sst>',
    'xl/worksheets/B.xml': '<worksheet xmlns="' + S + '"><cols><col min="2" max="3" hidden="1"/><col min="28" max="28" hidden="true"/></cols>' +
      '<sheetData><row><c t="s"><v>0</v></c><c><v>hidden column</v></c><c r="D1" t="inlineStr"><is><t>Basic</t></is></c>' +
      '<c r="AB1"><v>hidden AB</v></c><c r="AC1" t="b"><f>NO_CACHED_RESULT</f></c></row>' +
      '<row hidden="1"><c><v>hidden</v></c></row><row><c><f>1+2</f><v>3</v></c><c><f>NO_CACHED_RESULT</f></c></row></sheetData></worksheet>',
    'xl/worksheets/A.xml': '<worksheet xmlns="' + S + '"><sheetData><row><c t="str"><v>inertia</v></c></row></sheetData></worksheet>'
  };
  for (const ext of ['xlsx','xlsm']) {
    const model = await open(files, ext);
    assert.equal(model.count, 2); assert.deepEqual(model.titles, ['Course','Glossary']);
    assert.deepEqual(await model.page(0), ['sequence\tBasic','3']);
    assert.deepEqual(await model.page(1), ['inertia']);
  }
  await assert.rejects(D.openFileData(Buffer.alloc(100), 'old.xls'), /XLSX/);
});

test('OpenDocument text, sheets and slides retain visible body only, with tabs and spaces', async () => {
  const ns = ['office','drawing','presentation','text','table'].map(x => 'xmlns:'+x+'="urn:oasis:names:tc:opendocument:xmlns:'+x+':1.0"').join(' ');
  function doc(body) { return { 'content.xml':'<office:document-content '+ns+'><office:body>'+body+'</office:body></office:document-content>' }; }
  const para = '<text:p>Basic<text:s/>Notions<text:tab/>sequence</text:p><office:annotation><text:p>Private</text:p></office:annotation>';
  assert.deepEqual(await (await open(doc('<office:text>'+para+'</office:text>'), 'odt')).page(0), ['Basic Notions\tsequence']);
  const slides = await open(doc('<office:presentation><drawing:page>'+para+'<presentation:notes><text:p>Notes</text:p></presentation:notes></drawing:page>'+
    '<drawing:page><text:h>Next</text:h></drawing:page></office:presentation>'), 'odp');
  assert.equal(slides.count, 2);
  assert.deepEqual(await slides.page(0), ['Basic Notions\tsequence']); assert.deepEqual(await slides.page(1), ['Next']);
  const sheet = await open(doc('<office:spreadsheet><table:table table:name="Sheet one">'+para+
    '<table:table-row table:visibility="collapse"><text:p>hidden</text:p></table:table-row></table:table>'+
    '<table:table table:display="false"><text:p>hidden sheet</text:p></table:table></office:spreadsheet>'), 'ods');
  assert.deepEqual(sheet.titles, ['Sheet one']); assert.deepEqual(await sheet.page(0), ['Basic Notions\tsequence']);
});

test('GB18030, UTF-16BE, subtitle input and long files retain all lines across section boundaries', async () => {
  const chinese = Buffer.from([0xd6,0xd0,0xce,0xc4]);
  assert.equal(D.decodePlain(Buffer.concat([chinese,Buffer.from(' Basic')])),'中文 Basic');
  assert.equal(D.decodePlain(Buffer.from([0xfe,0xff,0,65,0,66])), 'AB');
  const lines = Array.from({length:2502},(_,i) => 'English line ' + i);
  const doc = await D.openFileData(Buffer.from(lines.join('\r\n')), 'lesson.srt');
  assert.equal(doc.count, 3);
  assert.deepEqual([...(await doc.page(0)),...(await doc.page(1)),...(await doc.page(2))],lines);
  const doc2 = await D.openFileData(Buffer.from('%PDF-1.7'),'notes.bin',{pdf: bytes => bytes[0]});
  assert.equal(doc2,37);
  await assert.rejects(D.openFileData(Buffer.from('other'), 'unknown.zzz'), /无法读取/);
});

test('DOCX picture-only notes and mixed notes expose individual internal pictures, with no hidden or external files',async()=>{
  const picture='<w:drawing><a:blip r:embed="one"/></w:drawing>';
  const pictures = picture + picture + '<w:del><a:blip r:embed="removed"/></w:del><a:blip r:link="external"/>' +
    '<v:imagedata r:id="two"/>';
  const files = { 'word/_rels/document.xml.rels':'<Relationships xmlns="'+REL+'">'+['one','two','removed','external'].map(id=>
    '<Relationship Id="'+id+'" Type="'+R+'/image" Target="media/'+id+'.png"/>').join('')+'</Relationships>',
    'word/media/one.png':'First', 'word/media/two.png':'Second', 'word/media/removed.png':'Hidden', 'word/media/external.png':'Skipped' };
  for(const hasText of [true,false]) {
    const markup='<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="'+R+
      '" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:v="urn:schemas-microsoft-com:vml"><w:body><w:p><w:r>'+
      (hasText ? '<w:t>Read me</w:t>' : '')+pictures+'</w:r></w:p></w:body></w:document>';
    const model=await open({...files,'word/document.xml':markup},'docx');
    assert.equal(model.count,hasText?3:2);
    if (hasText) { assert.deepEqual(await model.page(0),['Read me']);assert.deepEqual(await model.images(0),[]); }
    for (let i=0;i<2;i++) {
      const index=i+Number(hasText);
      assert.deepEqual(await model.page(index),[]);
      const [read]=await model.images(index);
      assert.equal(Buffer.from(await read()).toString(),i?'Second':'First');
    }
  }
});
