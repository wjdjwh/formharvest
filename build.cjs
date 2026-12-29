'use strict';
const fs=require('node:fs'), path=require('node:path');
const home=s=>path.join(__dirname,s);
const read=s=>fs.readFileSync(home(s),'utf8').replace(/\r\n?/g,'\n');
const license=read('LICENSE').trim();
const code=['engine','review','app'].map(x=>read('src/'+x+'.js')).join('\n;\n');
if (/<\/script/i.test(code)||license.includes('--')) throw Error('Unsafe inline source');
const html=read('src/page.html').replace('<!-- LICENSE -->',()=> '<!--\n'+license+'\n-->')
  .replace('/* CSS */',()=>read('src/style.css')).replace('/* SCRIPT */',()=>code);
if(process.argv.includes('--check')){
  if(read('index.html')!==html)throw Error('Rebuild with node build.cjs');
}else fs.writeFileSync(home('index.html'),html);
