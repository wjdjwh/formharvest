'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const F=require('../src/engine.js'),R=require('../src/review.js');
const form=(...tables)=>({name:'form.docx',tables:tables.map(rows=>({rows}))});
const fields=[{label:'Team',aliases:[]}];
const analyze=(docs,rules=fields,picks=new Map())=>R.analyze(docs,rules,picks);

test('A later label is visible even if every configured field is filled',()=>{
  const docs=[form([['Team','A']]),form([['Team','B']],[['ID','PRIVATE-ID','Booth','PRIVATE-CELL']])];
  const rows=analyze(docs),scan=R.coverage(rows,fields);
  assert.deepEqual(rows.map(r=>r.review),[false,true]);
  assert.deepEqual([scan.files,scan.readable,scan.total,scan.pending.size],[1,2,2,2]);
  const hit=scan.pending.get('booth').hits[0];
  assert.equal(hit.i,1);
  assert.equal(R.refOf(hit),'T2 · R1 · C4');
  const out=R.output(rows,fields,true);
  assert.match(out[2].at(-2),/Unmapped pairs: 2 · T2 · R1 · C2 \/ T2 · R1 · C4/);
  assert.doesNotMatch(JSON.stringify(out),/Booth|PRIVATE|ID/);
  assert.equal(out[2][1],'B');
});
test('Coverage groups spellings by exact normalized key across files, including files with the same name',()=>{
  const docs=[form([['Team',''],['ＩＤ：','A'],['id','B']]),form([['Id','C'],['TEAM','D'],['Team','E']]),
    {name:'unreadable.docx',error:'broken',tables:[]}];
  const rows=analyze(docs,fields,new Map([['1\nTeam','T1 · R2 · C2']]));
  const scan=R.coverage(rows,fields),entry=scan.pending.get('id');
  assert.deepEqual([scan.readable,scan.files,scan.total,scan.pending.size],[2,2,3,1]);
  assert.deepEqual(scan.assigned[0],{covered:2,duplicate:1,filled:1});
  assert.deepEqual([...entry.files],[[0,2],[1,1]]);
  assert.deepEqual(R.impact(rows,entry),{added:2,conflicts:1,conflictFiles:[0],resets:0});
  assert.deepEqual(R.impact(rows,entry,0),{added:0,conflicts:2,conflictFiles:[0,1],resets:1});
  const next=R.mapLabel(fields,entry);
  assert.deepEqual(next[1],{label:'ＩＤ',aliases:[]});
  const updated=analyze(docs,next);
  assert.equal(updated[0].cells[1].status,'duplicate');
  assert.equal(updated[1].cells[1].value,'C');
  assert.equal(R.coverage(updated,next).total,0);
});
test('Alias impact includes all files and never replaces an existing answer',()=>{
  const docs=[form([['Group','First']]),form([['Group','Second'],['Team','Original']])];
  const rows=analyze(docs),entry=R.coverage(rows,fields).pending.get('group');
  assert.deepEqual(R.impact(rows,entry,0),{added:1,conflicts:1,conflictFiles:[1],resets:0});
  const next=R.mapLabel(fields,entry,0);
  assert.deepEqual(fields,[{label:'Team',aliases:[]}]);
  assert.deepEqual(next,[{label:'Team',aliases:['Group']}]);
  const mapped=analyze(docs,next),out=R.output(mapped,next,true);
  assert.equal(out[1][1],'First');
  assert.equal(out[2][1],'');
  assert.match(out[2].at(-2),/Multiple matches/);
  assert.equal(mapped[1].cells[0].hits.length,2);
  assert.doesNotMatch(JSON.stringify(next),/Original|First|Second|form.docx/);
  const picks=new Map([['1\nTeam','T1 · R2 · C2']]);
  assert.equal(analyze(docs,next,picks)[1].cells[0].value,'Original');
});
test('Both demo languages expose one alias and a new column in the last file',()=>{
  for(const en of [false,true]){
    const docs=F.sampleDocs(en),initial=F.suggest(docs[0]).map(label=>({label,aliases:[]}));
    const scan=R.coverage(analyze(docs,initial),initial);
    assert.deepEqual([...scan.pending.keys()],en?['group name','booth']:['小组名称','展位']);
    assert.deepEqual(scan.assigned[1],{covered:3,duplicate:0,filled:3});
    const [alias,column]=scan.pending.values();
    const next=R.mapLabel(R.mapLabel(initial,alias,1),column);
    assert.deepEqual(R.fromJSON(JSON.stringify({format:'formharvest-1',fields:next})),next);
    const rows=analyze(docs,next),updated=R.coverage(rows,next);
    assert.equal(updated.total,0);assert.equal(updated.assigned[4].covered,1);
    assert.equal(rows[3].cells[1].value,en?'Breeze Club':'风车小队');
    assert.equal(rows[3].cells[4].value,'B-07');
    assert.equal(rows[0].cells[4].status,'missing');
  }
});
test('Blank keys with values and too-long labels remain visible without becoming unsafe rules',()=>{
  const long='x'.repeat(101);
  const d=form([['Team','A'],['','unlabelled'],['',''],['：','answer'],[long,'secret']]);
  assert.deepEqual(F.suggest(d),['Team']);
  const rows=analyze([d]),scan=R.coverage(rows,fields);
  assert.equal(scan.total,3);assert.equal(scan.pending.get('').hits.length,2);
  for(const item of scan.pending.values())assert.throws(()=>R.mapLabel(fields,item));
  assert.doesNotMatch(JSON.stringify(R.output(rows,fields)),/unlabelled|answer|secret|xxxx/);
});
test('Repeated colons and newlines preserve the original matching key',()=>{
  const d=form([['Team::','One'],['Team','Two'],['Group\n name：','Three']]);
  const labels=F.suggest(d);
  assert.deepEqual(labels,['Team::','Team','Group name']);
  const rules=R.validate(labels.map(label=>({label,aliases:[]})));
  assert.deepEqual(analyze([d],rules)[0].cells.map(c=>c.value),['One','Two','Three']);
});
test('Labels beyond the 40-field cap remain visible, with bounded notes and explicit limits',()=>{
  const d=form(Array.from({length:80},(_,j)=>['F'+j,'secret'+j]));
  const initial=F.suggest(d).map(label=>({label,aliases:[]}));
  const rows=analyze([d],initial),scan=R.coverage(rows,initial);
  assert.equal(initial.length,40);assert.equal(scan.pending.size,40);
  const extra=scan.pending.get('f79');
  assert.equal(R.refOf(extra.hits[0]),'T1 · R80 · C2');
  assert.throws(()=>R.mapLabel(initial,extra),/40/);
  assert.throws(()=>R.mapLabel(initial,extra,40));
  assert.throws(()=>R.mapLabel([{label:'F79',aliases:[]}],extra,0));
  assert.throws(()=>R.mapLabel([{label:'Team',aliases:Array.from({length:24},(_,i)=>'A'+i)}],extra,0),/24/);
  const note=R.output(rows,initial)[1].at(-2);
  assert.match(note,/未归入 40 处/);assert.match(note,/\(\+34\)/);
  assert.doesNotMatch(note,/R47|secret|F79/);
});
