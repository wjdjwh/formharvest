'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {deflateRawSync} = require('node:zlib');
const F = require('../src/engine.js');

const ns='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const cell=(s,props='')=>'<w:tc>'+props+'<w:p><w:r><w:t>'+s+'</w:t></w:r></w:p></w:tc>';
const row=(...parts)=>'<w:tr>'+parts.join('')+'</w:tr>';
const table=(...rows)=>'<w:tbl>'+rows.join('')+'</w:tbl>';
const xml=body=>'<w:document xmlns:w="'+ns+'"><w:body>'+body+'</w:body></w:document>';
const pair=(label,value)=>row(cell(label),cell(value));
const ordinary=xml(table(pair('编号：','00012')));
const example=()=>F.samples()[0];
const file=(bytes,name='sample.docx')=>new File([bytes],name);

// Independent ZIP fixture with raw DEFLATE, CRC, and optional false size claims.
function crc32(data) {
  let n=0xffffffff;
  for(const b of data) {
    n ^= b;
    for(let i=0;i<8;i++) n=(n>>>1)^((n&1)?0xedb88320:0);
  }
  return ~n>>>0;
}
function fixture(doc,opts={}) {
  const records=[['[Content_Types].xml','<Types/>'],['word/document.xml',doc],...(opts.extra||[])];
  const locals=[],entries=[];
  let start=0;
  for(const [filename,body] of records) {
    const data=Buffer.from(body),packed=deflateRawSync(data),name=Buffer.from(filename);
    const fixed=Buffer.alloc(26);
    fixed.writeUInt16LE(20);
    fixed.writeUInt16LE(opts.flags||0,2);
    fixed.writeUInt16LE(8,4);
    fixed.writeUInt32LE(crc32(data),10);
    fixed.writeUInt32LE(packed.length,14);
    fixed.writeUInt32LE(filename==='word/document.xml'?(opts.claim??data.length):data.length,18);
    fixed.writeUInt16LE(name.length,22);
    const local=Buffer.concat([Buffer.from([80,75,3,4]),fixed,name,packed]);
    const index=Buffer.alloc(46);
    index.writeUInt32LE(0x02014b50);
    fixed.copy(index,6);
    index.writeUInt32LE(start,42);
    entries.push(index,name);
    locals.push(local);
    start+=local.length;
  }
  const end=Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(records.length,8);
  end.writeUInt16LE(records.length,10);
  end.writeUInt32LE(Buffer.concat(entries).length,12);
  end.writeUInt32LE(start,16);
  return file(Buffer.concat([...locals,...entries,end]));
}

// The demo ZIP and XLSX are uncompressed. Verify central records independently.
function unpackStored(bytes) {
  const b=Buffer.from(bytes);
  const result=new Map(),end=b.length-22;
  assert.equal(b.readUInt32LE(end),0x06054b50);
  let p=b.readUInt32LE(end+16);
  for(let i=0;i<b.readUInt16LE(end+10);i++) {
    assert.equal(b.readUInt32LE(p),0x02014b50);
    assert.equal(b.readUInt16LE(p+10),0);
    const n=b.readUInt16LE(p+28),at=b.readUInt32LE(p+42);
    const name=b.subarray(p+46,p+46+n).toString();
    assert.equal(b.readUInt32LE(at),0x04034b50);
    const content=b.subarray(at+30+n,at+30+n+b.readUInt32LE(p+24));
    assert.equal(crc32(content),b.readUInt32LE(p+16));
    result.set(name,content);
    p+=46+n;
  }
  assert.equal(p,end);
  return result;
}

test('All downloadable DOCX samples read back exactly like the preview',async()=>{
  const files=F.samples().map(s=>file(s.bytes,s.name));
  const docs=await F.readBatch(files);
  assert.deepEqual(docs,F.sampleDocs());
  assert.equal(docs.length,4);
  assert.deepEqual(F.suggest(docs[0]),['编号','队名','项目','备注']);
  assert.equal(docs[0].tables[0].rows[3][1],'上午场\n自带植物标本');
  const entries=unpackStored(F.sampleZip());
  assert.equal(entries.size,4);
  for(const s of F.samples()) assert.deepEqual(entries.get(s.name),Buffer.from(s.bytes));
});
test('Reordering is harmless, duplicate labels are ambiguous, blanks are distinct from missing labels',()=>{
  const docs=F.sampleDocs();
  const rows=F.collect(docs,F.suggest(docs[0]));
  assert.deepEqual(rows.map(r=>r.cells.map(c=>c.status)),[
    ['ok','ok','ok','ok'],['ok','ok','ok','ok'],
    ['ok','ok','duplicate','empty'],['ok','missing','ok','missing']
  ]);
  assert.equal(rows[0].cells[0].value,'0007');
  assert.equal(rows[1].cells[0].value,'9007199254740993');
  assert.equal(rows[2].cells[2].value,'');
  assert.deepEqual(rows[2].cells[2].hits.map(h=>h.row),[3,4]);
});
test('An explicit alias repairs only its field',()=>{
  const cells=F.collect([F.sampleDocs()[3]],[{label:'队名',aliases:['小组名称']},'备注'])[0].cells;
  assert.equal(cells[0].value,'风车小队');
  assert.equal(cells[0].hits[0].label,'小组名称');
  assert.equal(cells[1].status,'missing');
});
test('Pairs use physical cells, never scan answers for labels; coordinates start at 1',()=>{
  const doc=F.parseXML(xml(table(pair('A','B'))+table(row(cell('title')),row(cell('C'),cell('A'),cell('Ｂ：'),cell('v')))));
  const cells=F.collect([doc],['a','b'])[0].cells;
  assert.equal(cells[0].value,'B');
  assert.deepEqual(cells[1].hits,[{table:2,row:2,col:3,label:'Ｂ：',value:'v'}]);
  assert.deepEqual(F.suggest(doc),['A','C','Ｂ']);
  assert.ok(doc.warnings.length);
});
test('Labels are normalized, values remain literal and duplicate equal answers are never silently chosen',()=>{
  assert.equal(F.norm('  ＴＥＡＭ  \t Name ： '),'team name');
  const doc=F.parseXML(xml(table(pair(' A ','Ｗ'),pair('a：','Ｗ'),pair(' constructor ','__proto__'))));
  const cells=F.collect([doc],['A','constructor'])[0].cells;
  assert.equal(cells[0].status,'duplicate');
  assert.equal(cells[0].hits[1].value,'Ｗ');
  assert.equal(cells[1].value,'__proto__');
  assert.throws(()=>F.collect([doc],[{label:'A',aliases:['b']},'B：']),/重名/);
  assert.throws(()=>F.collect([doc],['   ：']),/非空/);
});
test('Namespace aliases, strict OOXML, XML escapes, split runs, tabs, literal newlines and paragraph breaks',()=>{
  const value='<w:tc><w:p><w:r><w:t>He</w:t></w:r><w:r><w:t>llo</w:t><w:tab/>'+
    '<w:t>&amp;&lt;&gt;&quot;&apos;&#33;&#x1f331;</w:t><w:br/><w:t><![CDATA[<abc>]]></w:t></w:r></w:p>'+
    '<w:p><w:r><w:t xml:space="preserve"> x </w:t></w:r></w:p></w:tc>';
  const source=xml(table(row(cell('label'),value))).replaceAll('w:','q:').replace('xmlns:w','xmlns:q')
    .replace(ns,'http://purl.oclc.org/ooxml/wordprocessingml/main');
  assert.equal(F.parseXML(source).tables[0].rows[0][1],"Hello\t&<>\"'!🌱\n<abc>\n x ");
});
test('Grid span is a physical cell and prompts review',()=>{
  const doc=F.parseXML(xml(table(row(cell('A'),cell('b','<w:tcPr><w:gridSpan w:val="2"/></w:tcPr>')))));
  assert.deepEqual(doc.tables[0].rows,[['A','b']]);
  assert.match(doc.warnings[0],/横向/);
});
test('No accidental repositioning for unsupported row layouts',()=>{
  for(const inner of ['<w:vMerge/>','<w:hMerge/>','<w:gridBefore w:val="1"/>','<w:gridAfter w:val="1"/>',
    '<w:gridSpan w:val="0"/>',table(pair('a','b'))]) {
    assert.throws(()=>F.parseXML(xml(table(row(cell('A'),cell('b',inner))))));
  }
  assert.throws(()=>F.parseXML(xml(table(row(cell('A'),cell('b'),cell('c'))))),/奇数/);
  assert.throws(()=>F.parseXML(xml(table(row(cell('title'))))),/成对/);
});
test('Hidden, revised and non-text content is refused',()=>{
  for(const tag of ['vanish','hidden','ins','del','rPrChange','fldChar','drawing','pict','sym','sdt','numPr'])
    assert.throws(()=>F.parseXML(ordinary.replace('<w:r>','<w:r><w:'+tag+'/>')));
});
test('Visual RTL tables would invert right-neighbor rules',()=>{
  const source=ordinary.replace('<w:tbl>','<w:tbl><w:tblPr><w:bidiVisual/></w:tblPr>');
  assert.throws(()=>F.parseXML(source),/右邻/);
  assert.deepEqual(F.parseXML(source.replace('bidiVisual/','bidiVisual w:val="0"/')),F.parseXML(ordinary));
});
test('Large parts retain leading zero-width BOM characters in cell text',()=>{
  const doc=F.parseXML(xml(' '.repeat(132000)+table(pair('A','\ufeff007'))));
  assert.equal(doc.tables[0].rows[0][1],'\ufeff007');
});
test('Malformed XML, invalid entities and DTD fail closed',()=>{
  for(const source of [
    '<!DOCTYPE doc [<!ENTITY a "example">]>'+ordinary,
    ordinary.replace('00012','&#0;'),ordinary.replace('00012','&#xD800;'),
    ordinary.replace('00012','&unknown;'),ordinary.replace('00012','A&B'),
    ordinary.replace('</w:r>','</w:t>'),ordinary+ordinary,ordinary.slice(0,-8),
    ordinary.replace('w:document','q:document'),ordinary.replace(ns,'urn:other'),
    ordinary.replace('00012','<w:r/>'),xml('<w:tbl/>')
  ]) assert.throws(()=>F.parseXML(source));
});
test('Bounded nesting, row, text and table counts',()=>{
  assert.throws(()=>F.parseXML(xml('<w:r>'.repeat(81))),/嵌套/);
  assert.throws(()=>F.parseXML(xml(table(row(...Array(66).fill(cell('A')))))),/64/);
  assert.throws(()=>F.parseXML(xml(table(pair('x','a'.repeat(500001))))),/50 万/);
  assert.throws(()=>F.parseXML(xml(table(pair('a','b')).repeat(101))),/100/);
});

test('DEFLATE member and text byte order are decoded in memory',async()=>{
  const doc=await F.readDoc(fixture(ordinary));
  assert.equal(doc.tables[0].rows[0][1],'00012');
  const as16=await F.readDoc(fixture(Buffer.from('\uFEFF'+ordinary,'utf16le')));
  assert.deepEqual(as16,doc);
});
test('Corrupted or ambiguous ZIP metadata never produces an apparently valid row',async()=>{
  const sample=example();
  sample.bytes[Buffer.from(sample.bytes).indexOf('0007')]=48+1;
  await assert.rejects(F.readDoc(file(sample.bytes)),/不完整/);
  await assert.rejects(F.readDoc(fixture(ordinary,{extra:[['WORD/document.xml',ordinary]]})),/重复/);
  await assert.rejects(F.readDoc(fixture(ordinary,{extra:[['word/vbaProject.bin','ignored']]})),/宏/);
  await assert.rejects(F.readDoc(fixture(ordinary,{flags:1})),/加密/);
  await assert.rejects(F.readDoc(file(example().bytes,'test.docm')),/docx/);
});
test('Declared and actual expansion limits apply independently',async()=>{
  await assert.rejects(F.readDoc(fixture(ordinary,{claim:4*1024**2+1})),/4 MiB/);
  await assert.rejects(F.readDoc(fixture('X'.repeat(1_000_000),{claim:12})),/长度/);
  await assert.rejects(F.readDoc({name:'a.docx',size:24*1024**2+1}),/24 MiB/);
});
test('Failures stay in order and duplicate filenames are flagged',async()=>{
  const one=example();
  const docs=await F.readBatch([file(one.bytes),file('bad','broken.docx'),file(one.bytes)]);
  const rows=F.collect(docs,['编号']);
  assert.equal(rows.length,3);
  assert.equal(rows[0].cells[0].value,'0007');
  assert.match(rows[0].warnings[0],/同名/);
  assert.match(rows[2].warnings[0],/同名/);
  assert.ok(rows[1].error);
  assert.equal(rows[1].cells[0].status,'error');
  assert.equal(rows[1].cells[0].value,'');
});
test('Batch limits are enforced before processing',async()=>{
  await assert.rejects(F.readBatch(Array(101).fill({size:100})),/100 份/);
  await assert.rejects(F.readBatch([{size:128*1024**2+1}]),/128 MiB/);
});
test('XLSX text cells are inert, workbook dimensions match and markup stays literal',()=>{
  const rows=[['序号','多行','内容'],['000000000000000123','a\nb','=1+1'],['@x','<a>&\r','_x000A_']];
  const b=F.workbook(rows);
  assert.deepEqual(F.workbook(rows),b);
  const entries=unpackStored(b);
  assert.equal(entries.size,6);
  const sheet=entries.get('xl/worksheets/sheet1.xml').toString();
  assert.match(sheet,/<dimension ref="A1:C3"/);
  assert.equal((sheet.match(/t="inlineStr"/g)||[]).length,9);
  assert.doesNotMatch(sheet,/<f[ >]|<hyperlink|_x000A_/);
  assert.match(sheet,/>=1\+1</);
  assert.match(sheet,/000000000000000123/);
  assert.match(sheet,/a\nb/);
  assert.match(sheet,/&lt;a&gt;&amp;&#13;/);
});
test('XLSX size, malformed cells and excessive line breaks produce explicit errors',()=>{
  assert.throws(()=>F.workbook([]));
  assert.throws(()=>F.workbook([['a'],['a','b']]));
  assert.throws(()=>F.workbook([['a'],['a'.repeat(32768)]]),/32,767/);
  assert.throws(()=>F.workbook([['\0']]),/XML/);
  assert.throws(()=>F.workbook([['\n'.repeat(254)]]),/253/);
});
