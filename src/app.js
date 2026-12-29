(function(F,R){
'use strict';
const $=id=>document.getElementById(id);
const enText=new Map(Array.from(document.querySelectorAll('[data-en]'),e=>[e,e.textContent]));
const t=(cn,en)=>english?en:cn;
let english=false, docs=[], fields=[], rows=[], selected=0, field=0, demo=false, reviewOnly=false, busy=false;
let page=0,demoLocale=false,demoFields=[],coverage;
const size=18, picks=new Map();
const status=s=>({
  ok:t('已匹配','Matched'),chosen:t('已选取','Selected'),empty:t('空值','Blank'),
  missing:t('缺标签','Missing'),duplicate:t('多个候选','Multiple'),error:t('读取失败','Unreadable')
})[s];
function make(tag,text,cls){
  const el=document.createElement(tag);
  if(text!==undefined)el.textContent=text;
  if(cls)el.className=cls;
  return el;
}
function btn(text,fn,cls){
  const b=make('button',text,cls);b.type='button';b.onclick=fn;return b;
}
function alertUser(s=''){
  $('alert').textContent=s;$('alert').hidden=!s;
  if(s)$('alert').scrollIntoView({block:'nearest'});
}
function announce(s){$('announce').textContent=s;}
function open(title,wide=false){
  $('dialogTitle').textContent=title;$('modal').classList.toggle('wide',wide);
  $('body').replaceChildren();
  if(!$('modal').open)$('modal').showModal();
  return $('body');
}
function close(){$('modal').close();$('body').replaceChildren();}
$('close').onclick=close;
$('modal').addEventListener('close',()=>{if(!$('modal').open)$('body').replaceChildren();});
function download(blob,name){
  const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;
  a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
}
function known(){return new Set(fields.flatMap(f=>[f.label,...f.aliases]).map(F.norm));}
function replace(batch,isDemo,keep=false){
  const src=batch.find(d=>!d.error&&F.suggest(d).length);
  const next=keep?fields:R.validate(src?F.suggest(src).map(label=>({label,aliases:[]})):[]);
  docs=batch;demo=isDemo;fields=next;picks.clear();page=selected=field=0;reviewOnly=false;
  if(isDemo){demoLocale=english;demoFields=fields.slice();}
  alertUser();refresh(true);
  if(!fields.length&&docs.length)alertUser(t('没有可自动提取的标签。可查看文件状态或手动添加字段。','No labels detected. Check each file or add fields.'));
}
function refresh(pickProblem=false){
  rows=R.analyze(docs,fields,picks);
  coverage=R.coverage(rows,fields);
  if(pickProblem){
    const first=rows.find(r=>r.review);
    if(first){selected=first.i;field=Math.max(0,first.cells.findIndex(R.issue));page=Math.floor(selected/size);}
  }
  if(reviewOnly&&!rows.some(r=>r.review))reviewOnly=false;
  if(field>=fields.length)field=0;
  fieldPanel();grid();inspector();
  $('export').disabled=!docs.length||!fields.length||!rows.some(r=>!r.error);
  $('selectExport').disabled=$('export').disabled;
  $('saveTemplate').disabled=!fields.length;
  $('sample').textContent=t('重载示例','Load demo');$('clear').disabled=!docs.length&&!fields.length;
  $('batch').textContent=(demo?t('示例 · ','Demo · '):'')+docs.length+t(' 份',' files');
}
function fieldPanel(){
  const box=$('fieldList');box.replaceChildren();$('nfields').textContent=fields.length;
  for(const [j,f] of fields.entries()){
    const b=btn('',()=>edit(j),'field');
    const label=make('span',f.label,'label');
    if(f.aliases.length)label.append(make('small',f.aliases.join(' · ')));
    if(coverage.readable){
      const c=coverage.assigned[j];
      const stat=make('small',t('覆盖 ','In ')+c.covered+' / '+coverage.readable+t(' 份',' files'),'coverage');
      if(c.duplicate)stat.append(make('span',' · '+t('重复 ','Multiple ')+c.duplicate,'multi'));
      stat.title=t('其中已取值 ','Values filled: ')+c.filled;
      label.append(stat);
    }
    b.append(make('b',String(j+1).padStart(2,'0')),label,make('span','✎','pencil'));
    b.title=t('编辑字段和别名','Edit field and aliases');box.append(b);
  }
  $('new').disabled=fields.length>=40;
  const {pending,files}=coverage;
  $('unmappedBar').hidden=!pending.size;
  if(pending.size){
    const examples=[];
    for(const entry of pending.values()){
      examples.push(displayName(entry).slice(0,24));
      if(examples.length===2)break;
    }
    $('unmappedText').replaceChildren(
      make('b',t(files+' 份文件中有 '+pending.size+' 种未归入标签',
        pending.size+' unmapped '+(pending.size===1?'label':'labels')+' in '+files+(files===1?' file':' files'))),
      make('span',' · '+examples.join(' / ')+(pending.size>2?' …':''))
    );
  }
}
function displayName(entry){
  const label=entry.label||entry.hits[0].label.trim()||t('空标签','Empty label');
  return label.length>112?label.slice(0,112)+'…':label;
}
function applyLabel(entry,j,sourceIndex){
  try{
    const updated=R.mapLabel(fields,entry,j);
    if(j>=0)R.resetField(picks,fields[j].label);
    field=j<0?fields.length:j;
    fields=updated;selected=sourceIndex;page=Math.floor(selected/size);reviewOnly=false;
    close();alertUser();refresh();focusCell(selected,field,true);
    announce(j<0?t('已添加字段','Field added'):t('已添加别名','Alias added'));
  }catch(e){close();alertUser(e.message);}
}
function reviewLabels(fileIndex=-1){
  const box=open(t('核对未归入标签','Review unmapped labels'),true);
  const all=[...coverage.pending.values()].filter(e=>fileIndex<0||e.files.has(fileIndex));
  const search=make('input'),list=make('div'),nav=make('div',undefined,'labelNav');
  search.type='search';search.id='labelSearch';search.placeholder=t('按标签查找','Find a label');
  search.setAttribute('aria-label',search.placeholder);
  box.append(make('p',t('点击位置查看原表。确认含义一致后再合并，设置会应用到整批。未归入项只导出数量和位置。',
    'Open a location to see the source. Only combine equivalent labels. Rules apply to all files. Only counts and positions are exported for unmapped pairs.')));
  if(fileIndex>=0)box.append(btn(rows[fileIndex].name+' · '+t('查看全部文件','Show all files'),()=>reviewLabels(),'ghost'));
  box.append(search,nav,list);
  const limit=6;
  function draw(offset){
    const query=F.norm(search.value);
    const entries=query?all.filter(e=>e.key.includes(query)):all;
    nav.replaceChildren();list.replaceChildren();
    if(!entries.length){list.append(make('p',t('没有匹配的标签。','No labels found.')));return;}
    const prev=btn(t('上一页','Previous'),()=>draw(offset-limit));
    const next=btn(t('下一页','Next'),()=>draw(offset+limit));
    prev.disabled=!offset;next.disabled=offset+limit>=entries.length;
    if(entries.length>limit)nav.append(prev,make('span',(offset+1)+'–'+Math.min(entries.length,offset+limit)+' / '+entries.length),next);
    for(const entry of entries.slice(offset,offset+limit)){
      const card=make('section',undefined,'labelCard'),hits=entry.hits;
      const title=make('div',undefined,'labelTitle'),n=entry.files.size;
      title.append(make('strong',displayName(entry)),
        make('span',t(n+' 份文件 · '+hits.length+' 处',n+(n===1?' file':' files')+' · '+hits.length+(hits.length===1?' match':' matches'))));
      const source=make('div',undefined,'labelSource');
      let sourceIndex;
      function show(k){
        const h=hits[k];
        sourceIndex=h.i;
        const locate=btn(R.refOf(h)+' · '+rows[h.i].name,()=>{
          const scrollTop=$('modal').scrollTop,content=Array.from(box.childNodes),title=$('dialogTitle').textContent;
          original(h.i,h,()=>{
            open(title,true).append(...content);$('modal').scrollTop=scrollTop;locate.focus({preventScroll:true});
          });
        },'locateLabel');
        locate.title=locate.textContent;
        const value=make('span',h.value.trim()?h.value:t('（空值）','(blank)'),'labelValue');
        source.replaceChildren(locate,value);
        if(hits.length>1){
          const left=btn('‹',()=>show(k-1)),right=btn('›',()=>show(k+1));
          left.setAttribute('aria-label',t('上一处','Previous occurrence'));right.setAttribute('aria-label',t('下一处','Next occurrence'));
          left.disabled=!k;right.disabled=k===hits.length-1;
          source.append(left,make('small',(k+1)+' / '+hits.length),right);
        }
      }
      show(fileIndex<0?0:hits.findIndex(h=>h.i===fileIndex));
      card.append(title,source);list.append(card);
      if(!entry.label){
        card.append(make('small',t('空标签或不合规标签无法匹配，请核对原表。','Missing or invalid label. Check the source table.')));
        continue;
      }
      const actions=make('div',undefined,'mapActions');
      const add=btn(t('＋ 新建字段','＋ Add field'),()=>applyLabel(entry,-1,sourceIndex),'addLabel');
      if(fields.length>=40){add.disabled=true;add.textContent=t('已满 40 个字段','40-field limit');}
      const select=make('select',undefined,'aliasTarget');
      select.setAttribute('aria-label',t('选择对应字段','Choose a field for')+' · '+entry.label);
      select.add(new Option(t('选择已有字段…','Select existing field…'),''));
      for(const [j,f] of fields.entries()){
        const option=new Option(f.label,String(j));
        if(f.aliases.length>=24){option.disabled=true;option.text+=t('（别名已满）',' (alias limit)');}
        select.add(option);
      }
      select.disabled=!fields.length;
      const assign=btn(t('确认为别名','Confirm alias'),()=>applyLabel(entry,Number(select.value),sourceIndex),'assignAlias');
      const hint=make('small',undefined,'impact');hint.setAttribute('aria-live','polite');
      select.onchange=()=>{
        assign.disabled=select.value==='';
        const {added,conflicts,conflictFiles,resets}=R.impact(rows,entry,assign.disabled?-1:Number(select.value));
        hint.classList.toggle('multi',!!conflicts||!!resets);
        hint.textContent=assign.disabled?'':t('新增覆盖 '+added+' 份','Newly covered files: '+added);
        if(conflicts)hint.textContent+=(assign.disabled?t('新建后','New field: '):' · ')+t(conflicts+' 份将有多个候选，须核对后选取','Multiple matches in '+conflicts+' file(s). Choose manually.');
        if(resets)hint.textContent+=t(' · 将重置该字段 '+resets+' 处人工选取',' · Manual picks to reset: '+resets);
        if(conflicts){
          let index=0;
          const jump=btn(t('定位冲突 →','Find conflict →'),()=>{
            show(hits.findIndex(h=>h.i===conflictFiles[index]));
            jump.textContent=t('冲突 ','Conflict ')+(index+1)+' / '+conflicts+' →';
            index=(index+1)%conflicts;
            source.querySelector('.locateLabel').focus();
          },'ghost locateConflict');
          hint.append(jump);
        }
      };
      select.onchange();actions.append(add,select,assign);card.append(actions,hint);
    }
  }
  draw(0);search.oninput=()=>draw(0);
}
$('reviewLabels').onclick=()=>reviewLabels();
function edit(j,suggested=''){
  const orig=fields[j],box=open(orig?t('编辑字段','Edit field'):t('添加字段','Add a field'));
  const label=make('label',t('字段名','Field name')),name=make('input');
  name.maxLength=100;name.id='fieldName';name.value=orig?orig.label:suggested;label.append(name);
  const alias=make('label',t('别名，每行一个','Aliases, one per line')),area=make('textarea');
  area.rows=4;area.id='aliases';area.placeholder=t('例如，小组名称','For example, Team name');
  if(orig)area.value=orig.aliases.join('\n');alias.append(area);
  const warn=make('p','', 'warn');warn.hidden=true;
  const actions=make('div',undefined,'actions');
  function commit(remove){
    try{
      const copy=fields.slice();
      if(remove)copy.splice(j,1);
      else copy[j]={label:name.value,aliases:area.value.split(/\n/).map(x=>x.trim()).filter(Boolean)};
      const checked=R.validate(copy);
      if(orig&&orig.label===name.value&&JSON.stringify(checked[j])===JSON.stringify(orig)&&!remove){close();return;}
      if(orig)R.resetField(picks,orig.label);
      fields=checked;field=remove?0:j;close();refresh();
    }catch(e){warn.textContent=e.message;warn.hidden=false;}
  }
  if(orig)actions.append(btn(t('移除字段','Remove'),()=>commit(true),'danger'));
  const save=btn(t('应用','Apply'),()=>commit(false),'primary');save.id='applyField';
  actions.append(save);box.append(label,alias,make('small',t('名称和别名不可重复。改动会重置该字段的人工选取。','Use unique names. Editing resets manual picks for this field.')),warn,actions);
  name.focus();
}
function visibleRows(){return reviewOnly?rows.filter(r=>r.review):rows;}
function focusCell(i,j,move){
  selected=i;field=j;
  for(const b of $('view').querySelectorAll('button[data-cell]')){
    const on=b.dataset.cell===i+','+j;b.classList.toggle('sel',on);b.setAttribute('aria-pressed',String(on));
    if(on&&move){
      const area=$('view'),rect=b.getBoundingClientRect(),v=area.getBoundingClientRect();
      const fixed=area.querySelector('th').offsetWidth;
      if(rect.left<v.left+fixed)area.scrollLeft-=v.left+fixed-rect.left+5;
      else if(rect.right>v.right)area.scrollLeft+=rect.right-v.right+5;
      if(rect.bottom>v.bottom||rect.top<v.top+40)area.scrollTop+=rect.top-v.top-60;
    }
  }
  inspector();
  if(move)$('inspect').scrollIntoView({block:'nearest'});
}
function grid(){
  const flagged=rows.filter(r=>r.review).length;
  $('all').textContent=t('全部 ','All ')+rows.length;
  $('todo').textContent=t('待核对 ','Review ')+flagged;
  $('todo').disabled=!flagged;
  for(const [id,on] of [['all',!reviewOnly],['todo',reviewOnly]]){
    $(id).classList.toggle('sel',on);$(id).setAttribute('aria-pressed',String(on));
  }
  const count=rows.reduce((s,r)=>s+r.cells.filter(c=>!R.issue(c)).length,0);
  $('metric').textContent=count+' / '+(rows.length*fields.length)+t(' 个字段有值',' values filled');
  $('exportNote').textContent=t('完整核对表含文件名。选列导出只保留所选列。','Full report includes filenames. Choose columns to omit metadata.');
  $('next').disabled=!flagged;
  const view=$('view'),list=visibleRows(),total=Math.ceil(list.length/size);
  page=Math.min(page,Math.max(0,total-1));
  const data=list.slice(page*size,(page+1)*size);
  if(data.length&&!data.some(r=>r.i===selected)){
    selected=data[0].i;field=Math.max(0,data[0].cells.findIndex(R.issue));
  }
  const table=make('table'), head=table.createTHead().insertRow(),body=table.createTBody();
  table.setAttribute('aria-label',t('文件汇总','Extracted fields'));
  for(const label of [t('来源文件','Source file'),...fields.map(f=>f.label)])head.append(make('th',label));
  for(const r of data){
    const tr=body.insertRow(), file=btn(r.name,()=>original(r.i));
    file.prepend(make('span','','dot'+(r.review?' flag':'')));
    file.title=r.name+' · '+(r.error||t('展开原表','See source'));tr.insertCell().append(file);
    for(const [j,c] of r.cells.entries()){
      const b=btn('',()=>focusCell(r.i,j,true));
      b.dataset.cell=r.i+','+j;
      const on=selected===r.i&&field===j;
      b.classList.toggle('sel',on);b.setAttribute('aria-pressed',String(on));
      if(R.issue(c))b.append(make('span',c.status==='duplicate'?c.hits.length+t(' 个候选',' matches'):status(c.status),'tag '+(c.status==='error'?'error':'flag')));
      else b.textContent=(c.status==='chosen'?'✓ ':'')+c.value.replace(/\r?\n/g,' ↵ ');
      b.title=fields[j].label+' · '+(c.value||status(c.status));
      b.setAttribute('aria-label',r.name+' · '+b.title);tr.insertCell().append(b);
    }
  }
  view.replaceChildren(data.length?table:make('div',t('从上方导入 Word 表单，或重载示例。','Choose Word files or load the demo.'),'empty'));
  const pg=$('pager');pg.hidden=total<2;pg.replaceChildren();
  if(total>1){
    const prev=btn(t('上一页','Prev'),()=>{page--;grid();inspector();});
    const next=btn(t('下一页','Next'),()=>{page++;grid();inspector();});
    prev.disabled=!page;next.disabled=page>=total-1;pg.append(prev,make('span',(page+1)+' / '+total),next);
  }
}
function inspector(){
  const box=$('inspect'),r=rows[selected];box.replaceChildren();box.hidden=!r;if(!r)return;
  const c=r.cells[field],f=fields[field];
  const head=make('div',undefined,'sourceTop'),title=make('div',undefined,'title');
  title.append(make('h2',t('原表定位','Source')),make('span',r.name+(f?'  /  '+f.label:''),'crumb'));
  head.append(title,btn(t('查看原表 ↗','View table ↗'),()=>original(selected),'ghost'));box.append(head);
  if(r.error){box.append(make('p',r.error,'warn'));return;}
  r.warnings.forEach(s=>box.append(make('p',s,'warn')));
  if(r.unmapped.length)box.append(btn(t('核对本文件 '+r.unmapped.length+' 处未归入标签 →','Unmapped pairs in this file: '+r.unmapped.length+' →'),()=>reviewLabels(selected),'checkFile'));
  if(!c){box.append(make('p',t('请先添加提取字段。','Add a field first.')));return;}
  if(c.status==='missing'){
    box.append(make('p',t('没找到这个标签。确认含义相同后，可把下列写法设为整个批次的别名。','Label not found. Choose an equivalent label to use across all files.')));
    const tags=make('div',undefined,'chips'),keys=known();
    for(const s of F.suggest(docs[selected]).filter(l=>!keys.has(F.norm(l)))){
      tags.append(btn('＋ '+s,()=>{
        const entry=coverage.pending.get(F.norm(s));
        const {conflicts,resets}=R.impact(rows,entry,field);
        if((conflicts||resets)&&!confirm(t('合并后有 '+conflicts+' 份文件出现多个候选，重置 '+resets+' 处人工选取。继续吗？',
          'Multiple matches in '+conflicts+' file(s). Manual picks to reset: '+resets+'. Continue?')))return;
        applyLabel(entry,field,selected);
      }));
    }
    tags.append(btn(t('编辑别名','Edit aliases'),()=>edit(field),'ghost'));box.append(tags);return;
  }
  if(c.hits.length>1)box.append(make('p',t('同一份表有多个候选。请对照原表选择一个，未选时导出留空。','More than one match. Choose one after checking the table or leave it blank.')));
  if(c.status==='empty')box.append(make('p',t('原表有标签，但右侧没有填写内容。','The label exists but its value is blank.')));
  const list=make('div',undefined,'matches');
  c.hits.forEach((hit,k)=>{
    const line=make('div',undefined,'readout'),pair=make('div',undefined,'pair');
    pair.append(make('small',hit.label),make('strong',hit.value||'—'));
    line.append(pair,make('span',R.refOf(hit),'ref'));
    if(c.hits.length>1){
      const picked=k===c.choice,idx=r.i+'\n'+f.label;
      const b=btn(picked?t('✓ 撤销选取','✓ Undo pick'):t('选用此值','Use this value'),()=>{
        const old=selected, j=field;
        if(picked)picks.delete(idx);else picks.set(idx,R.refOf(hit));
        refresh();if(selected===old)focusCell(old,j,true);
      });
      b.disabled=!hit.value.trim();line.append(b);
    }
    list.append(line);
  });
  box.append(list);
  if(c.hits.length)box.append(make('small',t('T 为表序号，R 为行，C 为值所在的格。横向合并格按一格计。','T = table, R = row, C = value cell. A horizontal span counts as one cell.')));
}

function original(i,source,back){
  const d=docs[i],body=open(d.name,true);
  if(back)body.append(btn(t('← 返回标签','← Back to labels'),back,'backLabels'));
  if(d.error){body.append(make('p',d.error));return;}
  body.append(make('p',t('仅列出正文表格的文本。点未收录的标签可新增字段。','Body table text only. Click an unused label to add a field.')));
  const tags=known(),hits=source?[source]:(rows[i]?.cells[field]?.hits||[]);
  const positions=new Set(hits.map(h=>[h.table,h.row,h.col].join('/')));
  const scroll=make('div',undefined,'scroll');let focus;
  for(const [ti,table] of d.tables.entries()){
    const grid=make('table'),tb=grid.createTBody();
    for(const [ri,row] of table.rows.entries()){
      const tr=tb.insertRow();
      tr.append(make('th','R'+(ri+1)));
      row.forEach((v,j)=>{
        const el=tr.insertCell();
        const label=j%2===0&&j+1<row.length?F.fieldName(v):'';
        if(label&&!tags.has(F.norm(label))&&fields.length<40){
          el.append(btn('＋ '+label,()=>edit(fields.length,label)));
        }else el.textContent=v;
        if(positions.has([ti+1,ri+1,j].join('/'))) {el.classList.add('hl');if(!focus)focus=el;}
      });
    }
    scroll.append(make('b','T'+(ti+1)),grid);
  }
  body.append(scroll);if(focus)focus.scrollIntoView({block:'nearest'});
}
function selectFilter(flag){
  reviewOnly=flag;page=0;
  const top=visibleRows()[0];if(top){selected=top.i;field=Math.max(0,top.cells.findIndex(R.issue));}
  grid();inspector();
}
$('all').onclick=()=>selectFilter(false);
$('todo').onclick=()=>selectFilter(true);
$('next').onclick=()=>{
  const issues=rows.flatMap(r=>r.error?[[r.i,0]]:r.cells.map((c,j)=>R.issue(c)?[r.i,j]:null).filter(Boolean)
    .concat(r.warnings.length||r.unmapped.length?[[r.i,-1]]:[]));
  if(!issues.length)return;
  const [i,j]=issues.find(([i,j])=>i>selected||(i===selected&&j>field))||issues[0];
  page=Math.floor(visibleRows().findIndex(r=>r.i===i)/size);
  selected=i;field=Math.max(0,j);grid();focusCell(i,field,true);
};
$('new').onclick=()=>edit(fields.length);
$('saveTemplate').onclick=()=>{
  const data=JSON.stringify({format:'formharvest-1',fields},null,2);
  download(new Blob([data],{type:'application/json'}),'FormHarvest.rules.json');
};
$('openTemplate').onclick=()=>$('template').click();
$('template').onchange=async()=>{
  const file=$('template').files[0];$('template').value='';if(!file||busy)return;
  try{
    if(file.size>512*1024)throw Error('Template > 512 KiB');
    const newFields=R.fromJSON(await file.text());
    if(picks.size&&!confirm(t('换用模板会重置手动选取，继续吗？','Replace rules and reset manual picks?')))return;
    fields=newFields;picks.clear();alertUser();refresh(true);
  }catch(e){alertUser(e.message);}
};
function saveWorkbook(matrix,subset=false){
  const data=F.workbook(matrix);
  const filename='FormHarvest'+(subset?'-columns':'')+(demo?'-demo':'')+'.xlsx';
  download(new Blob([data],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}),filename);
  alertUser();
}
$('export').onclick=()=>{
  try{
    saveWorkbook(R.output(rows,fields,english));
  }catch(e){alertUser(e.message);}
};
$('selectExport').onclick=()=>{
  const body=open(t('选列导出 Excel','Choose columns for Excel'),true);
  const source=rows;
  const list=make('div',undefined,'columnList');
  const preview=make('div',undefined,'scroll');preview.id='selectionPreview';
  const note=make('p');note.id='selectionNote';note.setAttribute('role','status');
  const ack=make('label',undefined,'ack');
  const check=make('input');check.type='checkbox';check.id='acceptBlanks';
  ack.append(check,t('我已核对，所列缺项和空值保留为空格。','I reviewed the missing and blank answers. Keep those cells empty.'));
  const actions=make('div',undefined,'actions');
  const save=btn(t('保存所选列 ↓','Save selected columns ↓'),()=>{
    if(source!==rows){close();return;}
    try{
      saveWorkbook(R.selectedOutput(rows,fields,selectedCols(),check.checked),true);
      close();
    }catch(e){note.textContent=e.message;}
  },'primary');
  save.id='saveSelected';
  const toggles=fields.map((f,j)=>{
    const label=make('label'),input=make('input');
    input.type='checkbox';input.id='take-'+j;
    input.onchange=()=>{check.checked=false;render();};
    label.append(input,make('span',f.label),make('small',coverage.assigned[j].filled+' / '+rows.length));
    list.append(label);return input;
  });
  function selectedCols(){return toggles.flatMap((input,j)=>input.checked?[j]:[]);}
  function render(){
    const cols=selectedCols();
    preview.replaceChildren();preview.hidden=!cols.length;
    save.disabled=true;ack.hidden=true;
    if(!cols.length){
      note.textContent=t('请选择需要的字段。右侧数字表示已取值的份数。','Select fields. Each count shows how many files have a resolved value.');
      return;
    }
    const {matrix,unreadable,multiple,missing,empty}=R.inspectSelection(rows,fields,cols);
    const table=make('table');
    matrix.forEach((values,i)=>{
      const tr=make('tr');
      values.forEach((v,j)=>{
        const cell=make(i?'td':'th',v);
        if(i&&v===''){
          cell.className='gap';
          cell.textContent=status(rows[i-1].cells[cols[j]].status);
        }
        tr.append(cell);
      });
      table.append(tr);
    });
    preview.append(table);
    const counts=[rows.length+t(' 行',' rows'),cols.length+t(' 列',' columns')];
    if(unreadable)counts.push(t('读取失败 ','Unreadable ')+unreadable);
    if(multiple)counts.push(t('多个候选 ','Multiple ')+multiple);
    if(missing)counts.push(t('缺标签 ','Missing ')+missing);
    if(empty)counts.push(t('空值 ','Blank ')+empty);
    const blocked=unreadable||multiple;
    if(blocked)counts.push(t('先解决读取失败或所选列的重复项。','Resolve unreadable files or multiple matches in selected columns.'));
    else if(missing||empty)ack.hidden=false;
    note.textContent=counts.join(' · ');
    save.disabled=!!blocked||(!ack.hidden&&!check.checked);
  }
  check.onchange=render;
  actions.append(btn(t('返回核对','Back to review'),close),save);
  body.append(make('p',t('保留整批行序，只写入勾选的字段名和原值。不会附带来源文件名、别名、说明或位置。请检查所选内容是否可以分享。','All rows, in original order. Only checked headings and values are saved. No filenames, aliases, notes or locations. Check the selected content for personal data.')),list,note,preview,ack,actions);
  render();
};
$('sourceSamples').onclick=()=>download(new Blob([F.sampleZip(demo?demoLocale:english)],{type:'application/zip'}),'FormHarvest-samples.zip');
function unchangedDemo(){return demo&&!picks.size&&JSON.stringify(fields)===JSON.stringify(demoFields);}
function canReplace(){return unchangedDemo()||(!docs.length&&!fields.length)||confirm(t('替换当前批次与提取设置？未导出的结果会丢失。','Replace this batch and rules? Unsaved work will be lost.'));}
$('clear').onclick=()=>{if(canReplace())replace([],false);};
$('sample').onclick=()=>{if(canReplace())replace(F.sampleDocs(english),true);};
async function read(files,keep){
  busy=true;$('drop').disabled=true;
  const main=document.querySelector('main');main.setAttribute('aria-busy','true');main.inert=true;
  alertUser(t('正在本地读取…','Reading locally…'));
  try{const incoming=await F.readBatch(files);replace(incoming,false,keep);}
  catch(e){alertUser(e.message);}
  finally{main.inert=false;main.removeAttribute('aria-busy');busy=false;$('drop').disabled=false;}
}
function importFiles(files){
  if(!files.length||busy||$('modal').open)return;
  if(!files.some(f=>/\.docx$/i.test(f.name)))return alertUser(t('请选择 .docx 文档。示例压缩包请先解压。','Choose .docx files. Unzip the demo first.'));
  if(!docs.length&&!fields.length||unchangedDemo())return read(files,false);
  const box=open(t('导入下一批','Next batch')),actions=make('div',undefined,'actions');
  box.append(make('p',t('导入后将替换现有文件和手动选取。可以保留字段和别名继续使用。','New files replace this batch and manual picks. You can reuse your fields and aliases.')));
  actions.append(btn(t('从新文件识别','Detect new fields'),()=>{close();read(files,false);}));
  if(fields.length)actions.append(btn(t('沿用当前字段','Keep rules'),()=>{close();read(files,true);},'primary'));
  box.append(actions);
}
$('drop').onclick=()=>$('files').click();
$('files').onchange=()=>{const files=Array.from($('files').files);$('files').value='';importFiles(files);};
window.addEventListener('dragover',e=>{e.preventDefault();if(!busy)$('drop').classList.add('hover');});
window.addEventListener('dragleave',e=>{if(!e.relatedTarget)$('drop').classList.remove('hover');});
window.addEventListener('drop',e=>{e.preventDefault();$('drop').classList.remove('hover');importFiles(Array.from(e.dataTransfer.files));});
$('lang').onclick=()=>{
  english=!english;document.documentElement.lang=english?'en':'zh-CN';
  document.title='FormHarvest · '+t('Word 表单汇总','Word forms to Excel');
  for(const [el,cn] of enText)el.textContent=t(cn,el.dataset.en);
  $('lang').textContent=t('English','中文');
  if(unchangedDemo())replace(F.sampleDocs(english),true);else refresh();
};
$('help').onclick=()=>{
  const box=open(t('从表单到明细表','From forms to rows'));
  for(const pair of [
    ['01 · 选择同类表单','01 · Choose similar forms'],
    ['在电脑上解压示例或批量选择自己的 .docx。首份有可用标签的文档生成初始字段，可编辑、移除或保存。','Unzip the examples or choose your .docx files. The first usable document suggests fields. Edit, remove or save them.'],
    ['02 · 对照标签和原文','02 · Check the layout'],
    ['每行按“标签 | 值”成对读取，可有多对。只读正文里的表格。横向合并按一格计。请核对原表，尤其注意误选的表头。','Each row should contain one or more label | value pairs. Body tables only. A horizontal span is one cell. Check for headers mistaken for labels.'],
    ['03 · 核对未归入标签','03 · Scan for extra labels'],
    ['后续文件的新增标签可直接建列，含义相同的写法可合并为别名。请先核对来源和冲突。未归入项只导出数量和位置。','Add a field for a new label or confirm an alias after checking the source and possible conflicts. Unmapped pairs export counts and locations only.'],
    ['04 · 核对后导出','04 · Review and export'],
    ['完整核对表含文件名、说明和位置。选列导出只保留勾选的字段名和原值。所选列的多个候选须先选取。筛选不影响两种导出的行数。','The full report includes filenames, notes and locations. Choose columns to save only checked headings and values. Resolve multiple matches first. Filters never remove rows from either export.'],
    ['范围与隐私','Scope and privacy'],
    ['每批最多 100 份 / 128 MiB，每份 24 MiB。纵向合并、嵌套表格和部分复杂内容会被拒绝。不读取图片或页眉。','Max 100 documents, 128 MiB total, 24 MiB per file. Vertical merges, nested tables and some complex content are rejected. No OCR or header extraction.'],
    ['文件在当前页面内处理。两种导出均含原值，分享前请核对。模板只含标签和别名。刷新会清空数据。','Processed on this page. Both exports contain original values. Check before sharing. Rules contain labels and aliases. Reloading clears the batch.']
  ])box.append(make(pair[0].length<16?'b':'p',t(...pair)));
};
replace(F.sampleDocs(),true);
})(globalThis.FormHarvest,globalThis.FormReview);
