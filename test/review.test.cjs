const test=require('node:test'),assert=require('node:assert/strict');
const F=require('../src/engine.js'),R=require('../src/review.js');
const doc=(name,rows)=>({name,error:'',warnings:[],tables:[{rows}]});
const sample=F.sampleDocs();
const fields=R.validate(F.suggest(sample[0]).map(label=>({label,aliases:[]})));
test('English ZIP inputs have the same tables as the English preview',async()=>{
  const files=F.samples(true).map(s=>new File([s.bytes],s.name));
  const docs=await F.readBatch(files);
  assert.deepEqual(docs,F.sampleDocs(true));
  const fields=F.suggest(docs[0]).map(label=>({label,aliases:[]}));
  const rows=R.analyze(docs,fields,new Map());
  assert.equal(rows[2].cells[2].status,'duplicate');
  assert.equal(rows[3].cells[1].status,'missing');
  assert.equal(R.output(rows,fields,true)[2][1],'9007199254740993');
});
test('source columns survive reordered forms and leading zeros',()=>{
  const records=R.analyze(sample,fields,new Map());
  assert.deepEqual(records.map(r=>r.review),[false,false,true,true]);
  const out=R.output(records,fields);
  assert.equal(out[1][1],'0007');
  assert.equal(out[2][1],'9007199254740993');
  assert.equal(out[2][3],'装帧体验');
  assert.match(out[2].at(-1),/编号 T1 · R2 · C2/);
  assert.ok(out[1][4].includes('\n'));
});
test('all unresolved cells are blank, with distinct notes',()=>{
  const out=R.output(R.analyze(sample,fields,new Map()),fields);
  assert.equal(out[3][3],'');assert.match(out[3].at(-2),/多个候选/);assert.match(out[3].at(-2),/空值/);
  assert.equal(out[4][2],'');assert.match(out[4].at(-2),/缺标签/);
  assert.equal(out[3][5],'待核对');
});
test('selecting a candidate records exact physical coordinates',()=>{
  const rows=R.analyze(sample,fields,new Map([['2\n项目','T1 · R4 · C2']]));
  const out=R.output(rows,fields,true);
  assert.equal(out[3][3],'纸影剧场');
  assert.match(out[3].at(-2),/Manually selected/);assert.match(out[3].at(-1),/✓ T1 · R4 · C2/);
  assert.equal(out[3][5],'Review');
});
test('alias inserted before selected match cannot silently change chosen value',()=>{
  const docs=[doc('one',[['别称','C'],['项目','A'],['项目','B']]),doc('two',[['别称','D']])];
  const picks=new Map([['0\n项目','T1 · R3 · C2'],['0\n其他','T1 · R4 · C2']]);
  const before=[{label:'项目',aliases:[]}],after=[{label:'项目',aliases:['别称']}];
  for(const f of [before,after])assert.equal(R.analyze(docs,f,picks)[0].cells[0].value,'B');
  R.resetField(picks,'项目');
  assert.deepEqual([...picks.keys()],['0\n其他']);
  const rows=R.analyze(docs,after,picks);
  assert.equal(rows[0].cells[0].status,'duplicate');assert.equal(rows[0].cells[0].value,'');
  assert.equal(rows[1].cells[0].value,'D');
});
test('stale coordinates and blank picks stay unresolved',()=>{
  const docs=[doc('test',[['姓名',''],['姓名','A']])];
  for(const target of ['T1 · R1 · C2','T1 · R3 · C2']){
    const rows=R.analyze(docs,[{label:'姓名'}],new Map([['0\n姓名',target]]));
    assert.ok(rows[0].review);
    assert.equal(rows[0].cells[0].value,'');
  }
});
test('template cannot carry values or unknown properties into fields',()=>{
  const str=JSON.stringify({format:'formharvest-1',fields:[{label:'A',aliases:['B'],value:'secret'}],name:'private'});
  assert.deepEqual(R.fromJSON(str),[{label:'A',aliases:['B']}]);
  for(const bad of ['null','{}','{"format":"formharvest-1","fields":[]}','{"fields":[{"label":"A"}]}'])assert.throws(()=>R.fromJSON(bad));
});
test('rules reject NFKC and alias collisions, excessive size and control characters',()=>{
  for(const bad of [
    [{label:'ID',aliases:['ＩＤ：']}], [{label:'id',aliases:[]},{label:'code',aliases:[' id:']}],
    [{label:'A',aliases:['\tx']}],[{label:':',aliases:[]}],[{label:'A'.repeat(101),aliases:[]}],
    Array.from({length:41},(_,i)=>({label:String(i),aliases:[]}))]) assert.throws(()=>R.validate(bad));
});
test('metadata headers remain unique, including preexisting underscores',()=>{
  const rules=['来源文件','_来源文件','核对状态','取值位置'].map(label=>({label,aliases:[]}));
  const out=R.output([],rules);
  assert.equal(out[0][0],'__来源文件');assert.equal(new Set(out[0]).size,8);
});
test('unreadable files and warnings remain in the export, even when no values match',()=>{
  const broken={name:'bad.docx',tables:[],error:'broken',warnings:[]};
  const rows=R.analyze([broken,{...sample[0],warnings:['Duplicate filename']}],fields,new Map());
  const out=R.output(rows,fields,true);
  assert.equal(out.length,3);assert.equal(out[1].length,out[0].length);
  assert.equal(out[1][5],'Unreadable');assert.equal(out[1][6],'broken');
  assert.equal(out[2][5],'Review');assert.equal(out[2][6],'Duplicate filename');
});
test('a projected workbook has only approved headers and literal values for all files',()=>{
  const rows=R.analyze(sample,fields,new Map());
  const projected=R.selectedOutput(rows,fields,[0]);
  assert.deepEqual(projected,[['编号'],['0007'],['9007199254740993'],['0012'],['0025']]);
  const xlsx=Buffer.from(F.workbook(projected)).toString();
  assert.doesNotMatch(xlsx,/\.docx|手作展|展位|小组名称|队名|光栅工场|未归入|T1 · R|来源文件|取值位置|待核对/);
  assert.equal(rows[2].name,sample[2].name);
  assert.equal(R.output(rows,fields)[3][0],sample[2].name);
});
test('blank and missing values need explicit acknowledgment and retain row positions',()=>{
  const rows=R.analyze(sample,fields,new Map());
  const report=R.inspectSelection(rows,fields,[1,3]);
  assert.deepEqual([report.empty,report.missing,report.multiple,report.unreadable],[1,2,0,0]);
  for(const consent of [undefined,false,'yes',1])
    assert.throws(()=>R.selectedOutput(rows,fields,[1,3],consent),/missing/);
  const out=R.selectedOutput(rows,fields,[1,3],true);
  assert.equal(out.length,5);
  assert.deepEqual(out[3],['光栅工场','']);
  assert.deepEqual(out[4],['','']);
});
test('a duplicate blocks only the affected selection, even when blanks are accepted',()=>{
  const rows=R.analyze(sample,fields,new Map());
  assert.throws(()=>R.selectedOutput(rows,fields,[2],true),/multiple/);
  const chosen=R.analyze(sample,fields,new Map([['2\n项目','T1 · R4 · C2']]));
  const out=R.selectedOutput(chosen,fields,[2]);
  assert.equal(out[3][0],'纸影剧场');
  assert.doesNotMatch(JSON.stringify(out),/纸雕小夜灯|T1|\.docx/);
});
test('unreadable files block the metadata-free workbook, including blank overrides',()=>{
  const rows=R.analyze([sample[0],{name:'broken.docx',tables:[],error:'bad'}],fields,new Map());
  assert.equal(R.inspectSelection(rows,fields,[0]).unreadable,1);
  assert.throws(()=>R.selectedOutput(rows,fields,[0],true),/unreadable/);
});
test('unknown or repeated projection indices never fall back to the full workbook',()=>{
  const rows=R.analyze(sample,fields,new Map());
  for(const indices of [null,[],[0,0],[4],[-1],[0.1],[false],['1']])
    assert.throws(()=>R.selectedOutput(rows,fields,indices),/distinct/);
  assert.throws(()=>R.selectedOutput([],fields,[0]),/distinct/);
});
test('source paths, aliases, warnings and unrelated fields cannot leak into projected rows',()=>{
  const rules=R.validate([{label:'Name',aliases:['SECRET label']},{label:'City',aliases:[]}]);
  const d=doc('SECRET file.docx',[['City','SECRET city'],['SECRET label','=1+1']]);
  d.warnings=['SECRET note'];
  const rows=R.analyze([d],rules,new Map());
  const out=R.selectedOutput(rows,rules,[0]);
  assert.deepEqual(out,[['Name'],['=1+1']]);
  const xml=Buffer.from(F.workbook(out)).toString();
  assert.doesNotMatch(xml,/SECRET|<f>/);
  assert.match(xml,/inlineStr/);
});
