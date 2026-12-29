// Rules and export logic are independent of the browser UI.
(function (root) {
'use strict';
const F = typeof module !== 'undefined' ? require('./engine.js') : root.FormHarvest;
function validate(fields) {
  if (!Array.isArray(fields)||fields.length>40) throw Error('1–40 fields / 最多 40 个字段');
  const seen=new Set();
  return fields.map(f=>{
    if(!f||!Array.isArray(f.aliases)||f.aliases.length>24) throw Error('Invalid aliases / 别名须为不超过 24 项的列表');
    const parts=[f.label,...f.aliases].map(s=>{
      if(typeof s!=='string'||s.length>100||/[\x00-\x1f\x7f]/.test(s)||!F.norm(s)) throw Error('Invalid label / 字段和别名须为 1–100 个可见字符');
      const key=F.norm(s);
      if(seen.has(key)) throw Error('Label used twice / 字段或别名已使用 · '+s);
      seen.add(key);
      return s.trim();
    });
    return {label:parts[0],aliases:parts.slice(1)};
  });
}
function fromJSON(str) {
  const data=JSON.parse(str);
  if(!data||data.format!=='formharvest-1'||!Array.isArray(data.fields)||!data.fields.length)throw Error('Invalid template / 模板格式不符');
  return validate(data.fields);
}
function analyze(docs,fields,picks) {
  return F.collect(docs,fields).map((row,i)=>{
    const cells=row.cells.map((c,j)=>{
      const pickedRef=picks.get(i+'\n'+fields[j].label);
      const choice=pickedRef?c.hits.findIndex(h=>refOf(h)===pickedRef):-1;
      if(c.status==='duplicate'&&choice!==-1){
        const value=c.hits[choice].value;
        return {...c,status:value.trim()?'chosen':'empty',value,choice};
      }
      return c;
    });
    return {...row,i,cells,review:!!row.error||!!row.warnings.length||!!row.unmapped.length||cells.some(issue)};
  });
}
// Count documents by index: two files may share a name. Count label presence
// independently of blank values and previously resolved duplicates.
function coverage(rows,fields) {
  const assigned=fields.map(()=>({covered:0,duplicate:0,filled:0}));
  const pending=new Map();
  let readable=0,files=0,total=0;
  for(const r of rows){
    if(r.error)continue;
    readable++;
    r.cells.forEach((c,j)=>{
      if(c.hits.length)assigned[j].covered++;
      if(c.hits.length>1)assigned[j].duplicate++;
      if(!issue(c))assigned[j].filled++;
    });
    if(r.unmapped.length)files++;
    for(const h of r.unmapped){
      total++;
      const key=F.norm(h.label);
      if(!pending.has(key))pending.set(key,{key,label:'',hits:[],files:new Map()});
      const entry=pending.get(key);
      if(!entry.label)entry.label=F.fieldName(h.label);
      entry.hits.push({...h,i:r.i});
      entry.files.set(r.i,(entry.files.get(r.i)||0)+1);
    }
  }
  return {readable,files,total,assigned,pending};
}
function impact(rows,entry,j=-1){
  let added=0;
  const conflictFiles=[];
  for(const [i,count] of entry.files){
    const existing=rows[i].cells[j]?.hits.length||0;
    if(!existing)added++;
    if(existing+count>1)conflictFiles.push(i);
  }
  const resets=j<0?0:rows.filter(r=>r.cells[j].choice!==undefined).length;
  return {added,conflicts:conflictFiles.length,conflictFiles,resets};
}
function mapLabel(fields,entry,j=-1){
  const name=entry.label;
  if(!name||F.norm(name)!==entry.key)throw Error('Cannot map label / 标签不能用于匹配');
  const next=fields.slice();
  if(j===-1)next.push({label:name,aliases:[]});
  else {
    if(!Number.isInteger(j)||!fields[j])throw Error('Choose a field / 请选择字段');
    const f=fields[j];
    next[j]={label:f.label,aliases:[...f.aliases,name]};
  }
  return validate(next);
}
function issue(cell){return !['ok','chosen'].includes(cell.status);}
function refOf(h){return 'T'+h.table+' · R'+h.row+' · C'+(h.col+1);}
function resetField(picks,label){
  for (const key of picks.keys()) if(key.slice(key.indexOf('\n')+1)===label)picks.delete(key);
}
function output(rows,fields,en=false) {
  const loc=en?['Source file','Review status','Review notes','Value locations']:['来源文件','核对状态','核对说明','取值位置'];
  const labels={missing:en?'Missing label':'缺标签',empty:en?'Blank':'空值',duplicate:en?'Multiple matches':'多个候选',chosen:en?'Manually selected':'人工选取'};
  // Ensure metadata columns never shadow a custom field label.
  const names=new Set(fields.map(f=>F.norm(f.label)));
  const meta=loc.map(s=>{while(names.has(F.norm(s)))s='_'+s; names.add(F.norm(s));return s;});
  const matrix=[[meta[0],...fields.map(f=>f.label),...meta.slice(1)]];
  for(const r of rows){
    const notes=r.error?[r.error]:[...r.warnings],where=[];
    // Locations let the user inspect extra pairs without exporting their
    // labels or values. Bound this note even for very large forms.
    const n=r.unmapped.length;
    if(n){
      const refs=r.unmapped.slice(0,6).map(refOf).join(' / ');
      notes.push((en?'Unmapped pairs: '+n:'未归入 '+n+' 处')+' · '+refs+(n>6?' … (+'+(n-6)+')':''));
    }
    const values=r.cells.map((c,j)=>{
      const field=fields[j].label;
      if(labels[c.status])notes.push(field+' · '+labels[c.status]);
      if(c.hits.length)where.push(field+' '+c.hits.map((h,k)=>(c.choice===k?'✓ ':'')+refOf(h)).join(' / '));
      return issue(c)?'':c.value;
    });
    const status=r.error?(en?'Unreadable':'读取失败'):r.review?(en?'Review':'待核对'):(en?'Matched':'已匹配');
    matrix.push([r.name,...values,status,notes.join('\n'),where.join('\n')]);
  }
  return matrix;
}
// Build each row from the explicit allowlist. Do not trim a full review
// workbook, which also contains names, locations and unrelated field labels.
function inspectSelection(rows,fields,indices) {
  if(!Array.isArray(indices)||!indices.length||new Set(indices).size!==indices.length||
     !indices.every(j=>Number.isInteger(j)&&j>=0&&j<fields.length)||!rows.length)
    throw Error('Select distinct fields / 请选择要导出的字段');
  const matrix=[indices.map(j=>fields[j].label)];
  let unreadable=0,multiple=0,missing=0,empty=0;
  for(const r of rows){
    if(r.error)unreadable++;
    matrix.push(indices.map(j=>{
      if(r.error)return '';
      const c=r.cells[j];
      if(!c)throw Error('Invalid row / 表格内容已变更');
      if(!issue(c))return c.value;
      if(c.status==='missing')missing++;
      else if(c.status==='empty')empty++;
      else multiple++;
      return '';
    }));
  }
  return {matrix,unreadable,multiple,missing,empty};
}
function selectedOutput(rows,fields,indices,acceptBlanks=false){
  const result=inspectSelection(rows,fields,indices);
  if(result.unreadable||result.multiple)throw Error('Review unreadable files or multiple matches / 请先核对读取失败的文件或多个候选项');
  if((result.missing||result.empty)&&acceptBlanks!==true)
    throw Error('Check blank or missing answers / 请确认缺失和空值');
  return result.matrix;
}
const api={validate,fromJSON,analyze,coverage,impact,mapLabel,issue,refOf,resetField,output,inspectSelection,selectedOutput};
if(typeof module!=='undefined')module.exports=api;else root.FormReview=api;
})(globalThis);
