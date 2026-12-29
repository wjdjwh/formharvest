#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {File} = require('node:buffer');
const F = require('./src/engine.js');
const R = require('./src/review.js');

const usage = [
  'FormHarvest · Node.js 22.15+',
  'node cli.cjs [--rules rules.json [--fields-only]] -o result.xlsx FILE_OR_DIRECTORY ...',
  'node cli.cjs -o "summary.xlsx" "forms folder"',
  'node cli.cjs --rules "FormHarvest.rules.json" --output result.xlsx "form 1.docx" "form 2.docx"',
  '',
  'Inputs: .docx files or folders. Files inside a folder are sorted by name, no recursion.',
  'Limits: 100 documents, 128 MiB combined, 24 MiB per document. No symbolic links.',
  '  --rules FILE     UI template (up to 512 KiB). Default: labels from the first usable form.',
  '  --fields-only    Only fields in --rules. No filenames, notes or coordinates.',
  '                   Requires readable files and one nonblank match per field per file.',
  '  -o, --output     New .xlsx file. The default review workbook includes source filenames.',
  '  --               Remaining arguments are input paths, even if they start with a dash.',
  '  -h, --help       Print this guide without reading any input.',
  'Unmapped pairs flag a row for review, even with --rules. Only counts and positions are exported for them.',
  'Exit codes: 0 = written, 1 = written with review notes, 2 = error.',
].join('\n');

class UsageError extends Error {}
function fail(message) { throw new UsageError(message); }

function options(args) {
  const opt = { inputs: [] };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') { opt.inputs.push(...args.slice(i + 1)); break; }
    if (arg === '-h' || arg === '--help') return { help: true };
    if (arg==='--fields-only') {
      if(opt.fieldsOnly) fail('Specify each option only once.');
      opt.fieldsOnly=true;
    } else if (['--rules', '-o', '--output'].includes(arg)) {
      const key = arg === '--rules' ? 'rules' : 'output';
      if (opt[key]) fail('Specify each option only once.');
      const value = args[++i];
      if (!value || value.startsWith('-')) fail('Option requires a path. See --help.');
      opt[key] = value;
    } else if (!arg || arg.startsWith('-')) fail('Unknown option. See --help.');
    else opt.inputs.push(arg);
  }
  if (opt.fieldsOnly && !opt.rules) fail('--fields-only requires --rules with explicit fields.');
  if (!opt.output || !/\.xlsx$/i.test(opt.output)) fail('Specify a new .xlsx file with -o.');
  if (!opt.inputs.length || opt.inputs.includes('')) fail('Provide .docx files or directories. See --help.');
  return opt;
}

// Resolve before use. Check each existing component, including directory junctions.
function inspect(filename, output = false) {
  const full = path.resolve(filename);
  const root = path.parse(full).root;
  const parts = full.slice(root.length).split(path.sep).filter(Boolean);
  let current = root, stat = fs.lstatSync(root,{bigint:true});
  for (let i = 0; i < parts.length; i++) {
    if (process.platform === 'win32' && parts[i].includes(':')) fail('Unsupported Windows path.');
    current = path.join(current, parts[i]);
    stat = fs.lstatSync(current, {throwIfNoEntry: false,bigint:true});
    if (!stat) {
      if (output && i === parts.length - 1) return {full};
      fail('A file or parent directory does not exist.');
    }
    if (stat.isSymbolicLink()) fail('Symbolic links and junctions are not allowed.');
    if (i < parts.length - 1 && !stat.isDirectory()) fail('Expected a directory in the path.');
  }
  if (output) fail('Output already exists. Choose a new .xlsx filename.');
  return {full,stat};
}

function candidates(inputs) {
  const docs = [], seen = new Set();
  let bytes = 0n;
  function add(entry) {
    const {full,stat} = entry;
    if (!stat.isFile() || !/\.docx$/i.test(full)) fail('Inputs must be regular .docx files or directories.');
    // Some filesystems supply identifiers outside Number's exact integer range.
    const key = stat.ino ? stat.dev + ':' + stat.ino : full;
    if (seen.has(key)) fail('A document was selected more than once. Check overlapping inputs.');
    seen.add(key);
    bytes += stat.size;
    docs.push(entry);
    if (bytes > 128 * 1024 ** 2 || docs.length > 100)
      fail('Split the batch. Maximum 100 documents and 128 MiB in total.');
  }
  for (const input of inputs) {
    const entry = inspect(input);
    if (!entry.stat.isDirectory()) { add(entry); continue; }
    const found = [];
    const dir = fs.opendirSync(entry.full);
    try {
      for (let item; (item = dir.readSync());) {
        if (!/\.docx$/i.test(item.name) || item.isDirectory()) continue;
        if (item.isSymbolicLink()) fail('Symbolic links and junctions are not allowed.');
        found.push(item.name);
        if (found.length + docs.length > 100) fail('Select no more than 100 documents.');
      }
    } finally { dir.closeSync(); }
    for (const name of found.sort()) add(inspect(path.join(entry.full, name)));
  }
  if (!docs.length) fail('No .docx files found. Subdirectories are ignored.');
  return docs;
}

function readChecked({full,stat}) {
  const fd = fs.openSync(full, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const actual = fs.fstatSync(fd,{bigint:true});
    if (!actual.isFile() || stat.dev !== actual.dev || stat.ino !== actual.ino ||
        stat.size !== actual.size || stat.mtimeNs !== actual.mtimeNs) fail('An input changed. Please retry.');
    const data = Buffer.alloc(Number(stat.size));
    let used = 0;
    while (used < data.length) {
      const n = fs.readSync(fd, data, used, data.length-used, null);
      if (!n) fail('An input was truncated. Please retry.');
      used += n;
    }
    return data;
  } finally { fs.closeSync(fd); }
}

function loadRules(filename) {
  const file = inspect(filename);
  if (!file.stat.isFile() || file.stat.size > 512 * 1024) fail('Rules must be a file of at most 512 KiB.');
  const bytes = readChecked(file);
  try { return R.fromJSON(new TextDecoder('utf-8',{fatal:true}).decode(bytes)); }
  catch { fail('Invalid rules. Check JSON format, empty fields and duplicate labels or aliases.'); }
}

async function run(args) {
  const opt = options(args);
  if (opt.help) { console.log(usage); return 0; }
  const output = inspect(opt.output, true).full;
  let fields = opt.rules && loadRules(opt.rules);
  const files = candidates(opt.inputs).map(entry=>{
    const name = path.basename(entry.full);
    // Leave an explicit error row for an oversize document without loading it.
    if (entry.stat.size > 24 * 1024 ** 2) return {name,size:Number(entry.stat.size)};
    return new File([readChecked(entry)],name);
  });
  let docs;
  try { docs = await F.readBatch(files); }
  catch { fail('Batch exceeds the table or text limits. Try fewer documents.'); }
  if (docs.every(doc=>doc.error)) fail('No readable forms. Check .docx files, size and table structure.');
  if (!fields) {
    const source = docs.find(doc=>!doc.error && F.suggest(doc).length);
    if (!source) fail('No labels found. Specify --rules or check form layouts.');
    try { fields = R.validate(F.suggest(source).map(label=>({label,aliases:[]}))); }
    catch { fail('Cannot use detected labels. Supply a valid --rules template.'); }
  }

  const rows = R.analyze(docs,fields,new Map());
  let matrix,bytes;
  if(opt.fieldsOnly){
    try { matrix=R.selectedOutput(rows,fields,fields.map((_,j)=>j)); }
    catch { fail('Cannot export fields only. Resolve unreadable files, missing labels, blanks or multiple matches in a review workbook.'); }
  }else matrix=R.output(rows,fields);
  try { bytes = F.workbook(matrix); }
  catch { fail('Cannot write these values to Excel. Check cell lengths, line breaks and invalid characters.'); }
  // Exclusive creation is essential even after the early path check.
  inspect(output, true);
  fs.writeFileSync(output,bytes,{flag:'wx',mode:0o600});
  const review = rows.filter(r=>r.review).length;
  const unreadable = rows.filter(r=>r.error).length;
  const unmapped=rows.reduce((n,row)=>n+row.unmapped.length,0);
  console.log('files='+rows.length+' fields='+fields.length+' review='+review+' unreadable='+unreadable+(unmapped?' unmapped='+unmapped:''));
  return review ? 1 : 0;
}

run(process.argv.slice(2)).then(code=>{process.exitCode=code;}).catch(err=>{
  // Avoid leaking paths, field contents or raw OS error messages to terminal logs.
  const reason = err instanceof UsageError ? err.message : ({
    EEXIST:'Output already exists. Choose another filename.',
    EACCES:'Permission denied. Check read and write access.',
    EPERM:'Operation not permitted. Check read and write access.',
    ENOSPC:'No space left on the output drive.',
    ELOOP:'Symbolic links are not allowed.',
    ENOENT:'File or directory not found.',
    ENOTDIR:'Invalid directory path.'
  })[err.code] || 'Unable to read inputs or write the workbook. Check paths and permissions.';
  console.error('FormHarvest: '+reason);
  process.exitCode=2;
});
