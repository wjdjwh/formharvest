'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const F = require('../src/engine.js');
const R = require('../src/review.js');
const cli = path.resolve(__dirname,'../cli.cjs');
const samples = F.samples();

function setup(t) {
  const base = fs.realpathSync(os.tmpdir());
  const cwd = fs.mkdtempSync(path.join(base,'formharvest-cli-'));
  const p = name=>path.join(cwd,name);
  t.after(()=>{
    // Test fixtures only. Never traverse a junction or symlink when cleaning up.
    assert.equal(path.dirname(fs.realpathSync(cwd)),base);
    assert.match(path.basename(cwd),/^formharvest-cli-/);
    function clean(dir) {
      for (const item of fs.readdirSync(dir)) {
        const full = path.join(dir,item),stat=fs.lstatSync(full);
        if (stat.isDirectory() && !stat.isSymbolicLink()) clean(full);
        else fs.unlinkSync(full);
      }
      fs.rmdirSync(dir);
    }
    clean(cwd);
  });
  function run(code,...args) {
    const result=spawnSync(process.execPath,[cli,...args],{cwd,encoding:'utf8',timeout:15000});
    assert.ifError(result.error);
    assert.equal(result.status,code,result.stderr);
    if (code===2) { assert.equal(result.stdout,''); assert.match(result.stderr,/FormHarvest:/); }
    else assert.equal(result.stderr,'');
    assert.doesNotMatch(result.stdout+result.stderr,/private-|9007199254740993|潮汐印社|SECRET/);
    return result;
  }
  function write(name,data) { fs.writeFileSync(p(name),data,{flag:'wx'}); }
  function doc(name,i=0) { write(name,samples[i].bytes); }
  return {p,run,write,doc};
}

test('CLI prints help and rejects incomplete options without reading files',t=>{
  const {run}=setup(t);
  assert.match(run(0,'--help').stdout,/--rules/);
  for(const args of [[],['-o'],['--unknown'],['-o','a.docx','b.docx'],['-o','a.xlsx','--output','b.xlsx','c']])
    run(2,...args);
});
test('CLI writes the same bytes as the UI for input with spaces and Unicode',t=>{
  const {p,doc,run}=setup(t);
  const a='private-一 号.docx', b='private-二 号.DOCX';
  doc(a,0);doc(b,1);
  const result=run(0,'--output','汇总 1.xlsx',a,b);
  assert.equal(result.stdout.trim(),'files=2 fields=4 review=0 unreadable=0');
  const docs=F.sampleDocs().slice(0,2);
  docs[0].name=a;docs[1].name=b;
  const fields=F.suggest(docs[0]).map(label=>({label,aliases:[]}));
  const expected=F.workbook(R.output(R.analyze(docs,fields,new Map()),fields));
  assert.deepEqual(fs.readFileSync(p('汇总 1.xlsx')),Buffer.from(expected));
});
test('Directory mode is sorted, shallow, and keeps ambiguous or unreadable rows',t=>{
  const {p,doc,run,write}=setup(t);
  fs.mkdirSync(p('batch one/child'),{recursive:true});
  doc('batch one/d.docx',2);doc('batch one/b.docx',0);doc('batch one/child/ignored.docx',1);
  write('batch one/a.docx','broken');
  write('batch one/skip.txt','ignore');
  const r=run(1,'-o','summary.xlsx','batch one');
  assert.equal(r.stdout.trim(),'files=3 fields=4 review=2 unreadable=1');
  const s=fs.readFileSync(p('summary.xlsx')).toString();
  assert.ok(s.includes('a.docx') && s.indexOf('a.docx') < s.indexOf('b.docx') && s.indexOf('b.docx') < s.indexOf('d.docx'));
  assert.match(s,/读取失败/);
  assert.match(s,/多个候选/);
  assert.doesNotMatch(s,/纸雕小夜灯|纸影剧场|ignored\.docx/);
});
test('CLI accepts UI JSON aliases and -- for dash-prefixed filenames, flagging unmapped pairs',t=>{
  const {p,doc,run,write}=setup(t);
  doc('-form.docx',3);
  const json=JSON.stringify({format:'formharvest-1',fields:[{label:'队名',aliases:['小组名称']}]});
  write('rules export.json','\ufeff'+json);
  const r=run(1,'--rules','rules export.json','-o','result.xlsx','--','-form.docx');
  assert.equal(r.stdout.trim(),'files=1 fields=1 review=1 unreadable=0 unmapped=3');
  const out=fs.readFileSync(p('result.xlsx')).toString();
  assert.match(out,/风车小队/);
  assert.match(out,/未归入 3 处 · T1 · R1 · C2 \/ T1 · R3 · C2 \/ T1 · R4 · C2/);
  assert.doesNotMatch(out,/手作风车|B-07|展位|编号|0025/);
  assert.doesNotMatch(r.stdout,/队名|小组名称|风车小队|展位|B-07/);
});
test('Later labels are flagged and excluded by default, and explicitly included by saved rules',t=>{
  const {p,doc,run,write}=setup(t);
  doc('first.docx',0);doc('later.docx',3);
  const check=run(1,'-o','check.xlsx','first.docx','later.docx');
  assert.match(check.stdout,/review=1 unreadable=0 unmapped=2/);
  const out=fs.readFileSync(p('check.xlsx')).toString();
  assert.match(out,/未归入 2 处/);
  assert.doesNotMatch(out,/风车小队|小组名称|展位|B-07/);
  const fields=F.suggest(F.sampleDocs()[3]).map(label=>({label,aliases:[]}));
  write('rules.json',JSON.stringify({format:'formharvest-1',fields}));
  const ok=run(0,'--rules','rules.json','-o','ok.xlsx','later.docx');
  assert.equal(ok.stdout.trim(),'files=1 fields=4 review=0 unreadable=0');
  assert.match(fs.readFileSync(p('ok.xlsx')).toString(),/B-07/);
});
test('Invalid, overlapping, oversized and unreadable inputs do not create files or expose paths',t=>{
  const {p,doc,run,write}=setup(t);
  doc('private-a.docx');
  write('private-b.docx','broken');
  write('rules.json',JSON.stringify({format:'formharvest-1',fields:[{label:'SECRET',aliases:['SECRET']}]}));
  write('private-bad.json','{"SECRET"-');
  write('bad-size.json',Buffer.alloc(512*1024+1));
  for(const s of ['rules.json','private-bad.json','bad-size.json']) {
    run(2,'--rules',s,'-o','out.xlsx','private-a.docx');
  }
  run(2,'-o','out.xlsx','private-a.docx','.');
  run(2,'-o','out.xlsx','private-missing.docx');
  run(2,'-o','out.xlsx','private-b.docx');
  run(2,'-o','out.xlsx','rules.json');
  assert.equal(fs.existsSync(p('out.xlsx')),false);
});
test('CLI refuses to overwrite an existing workbook',t=>{
  const {p,doc,run,write}=setup(t);
  doc('a.docx');write('private-out.xlsx','keep');
  const r=run(2,'-o','private-out.xlsx','a.docx');
  assert.match(r.stderr,/exists/);
  assert.equal(fs.readFileSync(p('private-out.xlsx'),'utf8'),'keep');
});
test('--fields-only requires explicit rules and exports just those columns',t=>{
  const {p,run,write,doc}=setup(t);
  const file='private-fair.docx';
  doc(file,3);
  run(2,'--fields-only','-o','rows.xlsx',file);
  assert.equal(fs.existsSync(p('rows.xlsx')),false);
  write('team.json',JSON.stringify({format:'formharvest-1',fields:[{label:'队名',aliases:['小组名称']}]}));
  const result=run(1,'--fields-only','--rules','team.json','-o','rows.xlsx',file);
  assert.match(result.stdout,/fields=1 review=1 unreadable=0 unmapped=3/);
  assert.deepEqual(fs.readFileSync(p('rows.xlsx')),Buffer.from(F.workbook([['队名'],['风车小队']])));
});
test('--fields-only fails before writing on ambiguity, missing answers or unreadable files',t=>{
  const {p,run,write,doc}=setup(t);
  doc('private-a.docx',0);doc('private-b.docx',2);doc('private-c.docx',3);
  write('private-d.docx','invalid');
  for(const [i,label,name] of [[1,'项目','b'],[2,'备注','b'],[3,'队名','c'],[4,'编号','d']]){
    const json='fields'+i+'.json';
    write(json,JSON.stringify({format:'formharvest-1',fields:[{label,aliases:[]}]}));
    const result=run(2,'--rules',json,'--fields-only','-o','rows.xlsx','private-a.docx','private-'+name+'.docx');
    assert.match(result.stderr,/Cannot export fields only/);
    assert.equal(fs.existsSync(p('rows.xlsx')),false);
  }
});
test('Directory links cannot be used as input, rule paths or output parents',t=>{
  const {p,doc,run,write}=setup(t);
  fs.mkdirSync(p('real'));
  doc('real/form.docx');
  write('real/rules.json',JSON.stringify({format:'formharvest-1',fields:[{label:'编号',aliases:[]}]}));
  try { fs.symlinkSync(p('real'),p('shortcut'),process.platform==='win32'?'junction':'dir'); }
  catch(error) {
    if (['EPERM','EACCES','ENOSYS','ENOTSUP'].includes(error.code)) return t.skip('Host disallows link creation');
    throw error;
  }
  for (const args of [['-o','out.xlsx','shortcut'],['-o','out.xlsx','shortcut/form.docx'],
    ['-o','shortcut/out.xlsx','real'],['--rules','shortcut/rules.json','-o','out.xlsx','real']]) {
    assert.match(run(2,...args).stderr,/links/);
  }
  assert.equal(fs.existsSync(p('real/out.xlsx')),false);
  assert.equal(fs.existsSync(p('out.xlsx')),false);
});
test('CLI refuses an excessive document count before trying to parse the inputs',t=>{
  const {p,run,write}=setup(t);
  for (let i=0;i<101;i++) write(String(i)+'.docx','');
  assert.match(run(2,'-o','out.xlsx','.').stderr,/100/);
  assert.equal(fs.existsSync(p('out.xlsx')),false);
});
