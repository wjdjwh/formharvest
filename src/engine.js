// FormHarvest • MIT • Includes adapted ZIP reader from DraftSift/PackRoll
// and the plain-text spreadsheet writer from ColumnLoom. See LICENSE.
(function () {
'use strict';

// Central directory reader shared with the PackRoll project. No writes to disk.
async function readZipDirectory(file, encoding = 'auto') {
  const length = file.size;
  if (length > 24 * 1024 ** 2) throw Error('单份文件不能超过 24 MiB。');
  if (length < 22) throw Error('文件过短，无法读取 ZIP 目录。');
  if (encoding === 'utf8') encoding = 'utf-8';
  if (!['auto', 'utf-8', 'gb18030'].includes(encoding)) throw Error('不支持此文件名编码。');

  async function read(start, end) {
    let bytes;
    try {
      bytes = await file.slice(start, end).arrayBuffer();
    } catch {
      throw Error('ZIP 文件无法读取，请重新选择文件。');
    }
    if (bytes.byteLength !== end - start) throw Error('ZIP 文件读取不完整。');
    return new DataView(bytes);
  }

  // The end record is 22 bytes followed by an optional 0–65535 byte comment.
  let tail = await read(length - 22, length);
  let pos = 0;
  if (tail.getUint32(0, true) !== 0x06054b50 || tail.getUint16(20, true)) {
    tail = await read(Math.max(0, length - 22 - 65535), length);
    for (pos = tail.byteLength - 22; pos >= 0; pos--) {
      if (tail.getUint32(pos, true) === 0x06054b50 &&
          pos + 22 + tail.getUint16(pos + 20, true) === tail.byteLength) break;
    }
    if (pos < 0) throw Error('未找到完整的 ZIP 结束记录。');
  }

  const end = length - tail.byteLength + pos;
  const count = tail.getUint16(pos + 10, true);
  const size = tail.getUint32(pos + 12, true);
  const start = tail.getUint32(pos + 16, true);
  const zip64 = '暂不支持 ZIP64 压缩包。';
  const split = '暂不支持分卷 ZIP，请使用单个完整压缩包。';
  const invalid = 'ZIP 中心目录不完整或格式有误。';
  if (count === 0xffff || size === 0xffffffff || start === 0xffffffff) throw Error(zip64);
  if (tail.getUint16(pos + 4, true) || tail.getUint16(pos + 6, true) ||
      tail.getUint16(pos + 8, true) !== count) throw Error(split);
  if (count > 10_000) throw Error('压缩包最多包含 10,000 项。');
  if (size > 12 * 1024 ** 2) throw Error('ZIP 中心目录不能超过 12 MiB。');
  if (start + size <= end - 20 && (await read(end - 20, end)).getUint32(0, true) === 0x07064b50) {
    throw Error(zip64);
  }
  if (start + size !== end || size < 46 * count) throw Error(invalid);

  const utf = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let gb;
  const used = new Set();
  function decode(bytes, utfFlag) {
    if (utfFlag || encoding !== 'gb18030') {
      try {
        const text = utf.decode(bytes);
        if (bytes.some(b => b >= 128)) used.add('UTF-8');
        return text;
      } catch {
        if (utfFlag || encoding !== 'auto') throw Error('文件名不是有效的 UTF-8 文本。');
      }
    }
    try {
      gb ||= new TextDecoder('gb18030', { fatal: true });
      const text = gb.decode(bytes);
      used.add('GB18030');
      return text;
    } catch {
      throw Error('无法按 GB18030 读取文件名，请检查压缩包编码。');
    }
  }

  const entries = [];
  const dir = await read(start, end);
  let at = 0;
  for (let i = 0; i < count; i++) {
    if (at + 46 > size || dir.getUint32(at, true) !== 0x02014b50) throw Error(invalid);
    const flags = dir.getUint16(at + 8, true);
    const packed = dir.getUint32(at + 20, true);
    const unpacked = dir.getUint32(at + 24, true);
    const nameLength = dir.getUint16(at + 28, true);
    const nameEnd = at + 46 + nameLength;
    const extraEnd = nameEnd + dir.getUint16(at + 30, true);
    const next = extraEnd + dir.getUint16(at + 32, true);
    const disk = dir.getUint16(at + 34, true);
    const attr = dir.getUint32(at + 38, true);
    const local = dir.getUint32(at + 42, true);
    if (!nameLength || next > size) throw Error(invalid);
    if (disk === 0xffff || [packed, unpacked, local].includes(0xffffffff)) throw Error(zip64);
    if (disk) throw Error(split);
    for (let p = nameEnd; p < extraEnd;) {
      if (p + 4 > extraEnd) throw Error(invalid);
      if (dir.getUint16(p, true) === 1) throw Error(zip64);
      p += 4 + dir.getUint16(p + 2, true);
      if (p > extraEnd) throw Error(invalid);
    }
    if (local + 30 + packed > start) throw Error(invalid);
    const bytes = new Uint8Array(dir.buffer, at + 46, nameLength);
    const path = decode(bytes, flags & 0x800).replaceAll('\\', '/');
    if (!path || path.includes('\0')) throw Error('ZIP 中含有无效文件名。');
    const isDir = path.endsWith('/') || !!(attr & 16) || (attr >>> 28) === 4;
    entries.push({ path, size: unpacked, dir: isDir, encrypted: !!(flags & 0x41),
      method: dir.getUint16(at + 10, true), packed, local, start,
      checksum: dir.getUint32(at + 16, true) });
    at = next;
  }
  if (at !== size) throw Error(invalid);
  return { entries, encoding: used.size > 1 ? 'UTF-8 + GB18030' : used.has('GB18030') ? 'GB18030' : 'UTF-8' };
}

const crcTable = Uint32Array.from({length:256}, (_, i) => {
  for (let b=0;b<8;b++) i = i&1 ? (i>>>1)^0xedb88320 : i>>>1;
  return i;
});
function checksumOf(data) {
  let value = 0xffffffff;
  for (const byte of data) value = crcTable[(value ^ byte) & 255] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

// Only the selected XML parts are read. Cap output while streaming, even when
// the declared size is wrong. Disallow encrypted and unsupported members.
async function readPart(file, e) {
  if (e.encrypted || ![0,8].includes(e.method)) throw Error('文档包含加密或不支持的压缩格式。');
  if (e.size > 4*1024**2 || e.packed > 5*1024**2) throw Error('正文 XML 不能超过 4 MiB。');
  const head = new DataView(await file.slice(e.local,e.local+30).arrayBuffer());
  if (head.byteLength!==30 || head.getUint32(0,true)!==0x04034b50 ||
      head.getUint16(8,true)!==e.method || (head.getUint16(6,true)&0x41)) throw Error('无法核对文件目录。');
  const nameLength = head.getUint16(26,true);
  const at = e.local+30+nameLength+head.getUint16(28,true);
  if (at+e.packed>e.start || await file.slice(e.local+30,e.local+30+nameLength).text()!==e.path)
    throw Error('文件部件索引不一致。');
  const data = file.slice(at,at+e.packed);
  // Keep individual input chunks small even for a forged uncompressed size.
  let cursor = 0;
  let stream = new ReadableStream({
    async pull(controller) {
      if (cursor >= data.size) return controller.close();
      const next = Math.min(cursor + 8192, data.size);
      controller.enqueue(new Uint8Array(await data.slice(cursor, next).arrayBuffer()));
      cursor = next;
    }
  });
  if (e.method===8) {
    let ds;
    try { ds = new DecompressionStream('deflate-raw'); }
    catch { throw Error('请用支持原始 DEFLATE 的新版浏览器打开。'); }
    stream = stream.pipeThrough(ds);
  }
  const out = new Uint8Array(e.size), reader = stream.getReader();
  let used = 0;
  for (;;) {
    const {value,done} = await reader.read();
    if (done) break;
    if (used+value.length>out.length) {
      await reader.cancel();
      throw Error('XML 部件长度异常。');
    }
    out.set(value,used);
    used+=value.length;
  }
  if (used!==e.size || checksumOf(out)!==e.checksum) throw Error('XML 部件不完整。');
  const encoding = out[0]===255 && out[1]===254 ? 'utf-16le' : out[0]===254 && out[1]===255 ? 'utf-16be' : 'utf-8';
  return new TextDecoder(encoding,{fatal:true}).decode(out);
}

// One worksheet, no formulas or external parts. All cell values are explicit text.
function workbook(rows) {
  if (!Array.isArray(rows) || !rows.length || !Array.isArray(rows[0]) || !rows[0].length) {
    throw Error('请提供包含表头的二维文本表格。');
  }
  const columns = rows[0].length;
  if (columns > 16384) throw Error('XLSX 最多支持 16,384 列。');
  if (rows.length > 1048576) throw Error('XLSX 最多支持 1,048,576 行。');
  if (rows.length * columns > 500_000) throw Error('一次最多导出 50 万个单元格（含表头）。');

  function column(n) {
    let result = '';
    while (n > 0) {
      n--;
      result = String.fromCharCode(65 + n % 26) + result;
      n = Math.floor(n / 26);
    }
    return result;
  }
  const letters = Array.from({ length: columns }, (_, i) => column(i + 1));
  const widths = Array(columns).fill(12);
  let total = 0;
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    if (!Array.isArray(row) || row.length !== columns) throw Error('第 ' + (r + 1) + ' 行与表头列数不同。');
    for (let c = 0; c < columns; c++) {
      const value = row[c];
      const address = letters[c] + (r + 1);
      if (typeof value !== 'string') throw Error(address + ' 不是文本，请先转换为字符串。');
      if (value.length > 32767) throw Error(address + ' 超过 32,767 个字符，无法完整导出。');
      total += value.length;
      if (total > 8_000_000) throw Error('表格文本总量超过 800 万字符，请分批导出。');
      if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/u.test(value)) {
        throw Error(address + ' 含有 XML 不支持的字符。');
      }
      let width = 0, max = 0, breaks = 0;
      for (const char of value) {
        if (char === '\n') breaks++;
        if (char === '\n' || char === '\r') width = 0;
        else width += char === '\t' ? 4 : char.codePointAt(0) < 256 ? 1 : 2;
        max = Math.max(max, width);
      }
      if (breaks > 253) throw Error(address + ' 超过 253 个换行符，无法完整导出。');
      widths[c] = Math.min(54, Math.max(widths[c], max + (r ? 3 : 6)));
    }
  }

  function inline(value) {
    const escape = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/\r/g, '&#13;');
    const text = s => '<t xml:space="preserve">' + escape(s) + '</t>';
    // Keep a literal _xHHHH_ from becoming an OOXML escape. Splitting immediately
    // after its first underscore keeps each run literal even in simpler readers.
    const pattern = /_(?=[xX][0-9a-fA-F]{4}_)/g;
    let start = 0, runs = '';
    for (const match of value.matchAll(pattern)) {
      const next = match.index + 1;
      runs += '<r>' + text(value.slice(start, next)) + '</r>';
      start = next;
    }
    return start ? runs + '<r>' + text(value.slice(start)) + '</r>' : text(value);
  }

  const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const relationships = entries => xml + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    entries.map(([type, target], i) => '<Relationship Id="rId' + (i + 1) + '" Type="' + rel + '/' +
      type + '" Target="' + target + '"/>').join('') + '</Relationships>';
  const styles = xml + '<styleSheet xmlns="' + main + '">' +
    '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font>' +
    '<font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font></fonts>' +
    '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FF245368"/><bgColor indexed="64"/></patternFill></fill></fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    [false, true].map(head => '<xf numFmtId="49" fontId="' + (head ? 1 : 0) + '" fillId="' +
      (head ? 2 : 0) + '" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1" applyFill="1" applyFont="1">' +
      '<alignment horizontal="left" vertical="center" wrapText="1"/></xf>').join('') +
    '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

  // Encode in chunks to avoid retaining a second full copy of the worksheet XML.
  const range = 'A1:' + letters[columns - 1] + rows.length;
  const chunks = [];
  let sheet = xml + '<worksheet xmlns="' + main + '"><dimension ref="' + range + '"/>' +
    '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' +
    '<selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>' +
    '<sheetFormatPr defaultRowHeight="19"/><cols>' +
    widths.map((w, i) => '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>').join('') +
    '</cols><sheetData>';
  for (let r = 0; r < rows.length; r++) {
    sheet += '<row r="' + (r + 1) + '"' + (r ? '' : ' ht="28" customHeight="1"') + '>';
    for (let c = 0; c < columns; c++) {
      sheet += '<c r="' + letters[c] + (r + 1) + '" s="' + (r ? 1 : 2) + '" t="inlineStr"><is>' +
        inline(rows[r][c]) + '</is></c>';
      if (sheet.length >= 65536) {
        chunks.push(utf8(sheet));
        sheet = '';
      }
    }
    sheet += '</row>';
  }
  chunks.push(utf8(sheet + '</sheetData><autoFilter ref="' + range + '"/></worksheet>'));
  const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
  const files = [
    ['[Content_Types].xml', xml + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="' + mime + 'sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="' + mime + 'styles+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="' + mime + 'worksheet+xml"/></Types>'],
    ['_rels/.rels', relationships([['officeDocument', 'xl/workbook.xml']])],
    ['xl/workbook.xml', xml + '<workbook xmlns="' + main + '" xmlns:r="' + rel + '">' +
      '<bookViews><workbookView/></bookViews><sheets><sheet name="数据" sheetId="1" r:id="rId1"/></sheets></workbook>'],
    ['xl/_rels/workbook.xml.rels', relationships([['worksheet', 'worksheets/sheet1.xml'], ['styles', 'styles.xml']])],
    ['xl/styles.xml', styles],
    ['xl/worksheets/sheet1.xml', chunks]
  ];

  return storeArchive(files);
}

const encoder = new TextEncoder();
const utf8 = value => encoder.encode(value);

// Store entries with fixed timestamps for reproducible XLSX and sample DOCX files.
function storeArchive(files) {
  const table = crcTable;
  let size = 22;
  const records = files.map(([filename, content]) => {
    const name = utf8(filename);
    const parts = typeof content === 'string' ? [utf8(content)] : content;
    let crc = 0xffffffff, bytes = 0;
    for (const part of parts) {
      bytes += part.length;
      for (let i = 0; i < part.length; i++) crc = (crc >>> 8) ^ table[(crc ^ part[i]) & 255];
    }
    size += 30 + 46 + 2 * name.length + bytes;
    return { name, parts, bytes, crc: ~crc };
  });
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  let pos = 0;
  function u16(n) { view.setUint16(pos, n, true); pos += 2; }
  function u32(n) { view.setUint32(pos, n, true); pos += 4; }
  function append(bytes) { out.set(bytes, pos); pos += bytes.length; }
  function header(record, central) {
    u32(central ? 0x02014b50 : 0x04034b50);
    if (central) u16(20);
    u16(20); u16(0x800); u16(0); u16(0); u16(33);
    u32(record.crc); u32(record.bytes); u32(record.bytes);
    u16(record.name.length); u16(0);
    if (central) { u16(0); u16(0); u16(0); u32(0); u32(record.offset); }
    append(record.name);
  }
  for (const record of records) {
    record.offset = pos;
    header(record, false);
    for (const part of record.parts) append(part);
  }
  const directory = pos;
  for (const record of records) header(record, true);
  const directorySize = pos - directory;
  u32(0x06054b50); u16(0); u16(0); u16(records.length); u16(records.length);
  u32(directorySize); u32(directory); u16(0);
  return out;
}

const WORD = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const STRICT_WORD = 'http://purl.oclc.org/ooxml/wordprocessingml/main';
const isWord = uri => uri === WORD || uri === STRICT_WORD;
const invalidXML = () => { throw Error('正文不是可识别的 Word XML。'); };
const xmlInvalidChar = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/u;
const named = new Map([['amp','&'],['quot','"'],['apos',"'"],['lt','<'],['gt','>']]);
function decodeText(text) {
  if (!text.includes('&')) return text;
  return text.replace(/&(?:([a-z]+|#[0-9]{1,9}|#x[\da-fA-F]{1,8});)?/g, (_, key) => {
    if (!key) invalidXML();
    if (named.has(key)) return named.get(key);
    if (!key.startsWith('#')) invalidXML();
    const num = Number(key.slice(1).replace(/^x/, '0x'));
    if (!Number.isInteger(num) || num > 0x10ffff) invalidXML();
    const ch = String.fromCodePoint(num);
    if (xmlInvalidChar.test(ch)) invalidXML();
    return ch;
  });
}

// Strict, bounded subset of XML for the same behavior with or without a DOM.
// No entity declarations, external resources, processing instructions or callbacks into markup.
function walkXML(xml, open, chars, close) {
  if (typeof xml !== 'string' || xml.length > 4 * 1024 ** 2) throw Error('正文 XML 过大。');
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error('不支持带 DTD 或自定义实体的文档。');
  if (xmlInvalidChar.test(xml)) invalidXML();
  xml = xml.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const namePattern = /[A-Za-z_][A-Za-z0-9._-]*(?::[A-Za-z_][A-Za-z0-9._-]*)?/y;
  let pos = 0, nodes = 0, rootSeen = false;
  const stack = [];
  const base = Object.create(null);
  base.xml = 'http://www.w3.org/XML/1998/namespace';
  function name() {
    namePattern.lastIndex = pos;
    const entry = namePattern.exec(xml);
    if (!entry || entry[0].length > 200) invalidXML();
    pos = namePattern.lastIndex;
    return entry[0];
  }
  function spaces() {
    const start = pos;
    while (pos < xml.length && /[ \n\t]/.test(xml[pos])) pos++;
    return pos - start;
  }
  function endNode() {
    const node = stack.pop();
    if (!node) invalidXML();
    close(node.local);
  }
  if (xml.startsWith('<?xml') && /\s/.test(xml[5])) {
    const end = xml.indexOf('?>');
    if (end < 0 || end > 512 || xml.slice(1,end).includes('<')) invalidXML();
    pos = end + 2;
  }
  while (pos < xml.length) {
    const parent = stack[stack.length-1];
    if (xml[pos] !== '<') {
      let end = xml.indexOf('<',pos);
      if (end === -1) end = xml.length;
      const value = xml.slice(pos,end);
      if ((!parent && value.trim()) || value.includes(']]>')) invalidXML();
      const literal = decodeText(value);
      if (parent) chars(parent.local, literal);
      pos = end;
      continue;
    }
    if (xml.startsWith('<!--',pos)) {
      const end = xml.indexOf('--',pos+4);
      if (end < 0 || xml[end+2] !== '>') invalidXML();
      pos = end + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[',pos)) {
      const end = xml.indexOf(']]>',pos+9);
      if (!parent || end < 0) invalidXML();
      chars(parent.local, xml.slice(pos+9,end));
      pos = end + 3;
      continue;
    }
    ++pos;
    if (xml[pos] === '/') {
      ++pos;
      if (!parent || name() !== parent.tag) invalidXML();
      spaces();
      if (xml[pos++] !== '>') invalidXML();
      endNode();
      continue;
    }
    if (++nodes > 120000 || stack.length >= 80) throw Error('正文的 XML 节点或嵌套层数过多。');
    const tag = name();
    const attrs = new Map();
    let ns = parent ? parent.ns : base;
    let own = false;
    while (spaces() && xml[pos] !== '/' && xml[pos] !== '>') {
      const key = name();
      if (attrs.has(key) || attrs.size >= 192) invalidXML();
      spaces();
      if (xml[pos++] !== '=') invalidXML();
      spaces();
      const quote = xml[pos++];
      if (quote !== '"' && quote !== "'") invalidXML();
      const end = xml.indexOf(quote,pos);
      if (end < 0 || end - pos > 65536) invalidXML();
      const raw = xml.slice(pos,end);
      if (raw.includes('<')) invalidXML();
      const value = decodeText(raw);
      attrs.set(key,value);
      if (key === 'xmlns' || key.startsWith('xmlns:')) {
        if (!own) { ns = Object.create(ns); own = true; }
        const prefix = key === 'xmlns' ? '' : key.slice(6);
        if (prefix === 'xmlns' || (prefix === 'xml' && value !== base.xml)) invalidXML();
        Object.defineProperty(ns, prefix, { value });
      }
      pos = end + 1;
    }
    const isEmpty = xml[pos] === '/';
    if (isEmpty) ++pos;
    if (xml[pos++] !== '>') invalidXML();
    const colon = tag.indexOf(':');
    const prefix = colon < 0 ? '' : tag.slice(0,colon);
    if (prefix && !ns[prefix]) invalidXML();
    const local = isWord(ns[prefix]) ? tag.slice(colon+1) : '';
    if (!parent) {
      if (rootSeen || local !== 'document') invalidXML();
      rootSeen = true;
    }
    if (parent && parent.local === 't') invalidXML();
    let val;
    for (const [key,value] of attrs) {
      const cut = key.indexOf(':');
      if (cut < 0) continue;
      const prefix = key.slice(0,cut);
      if (prefix === 'xmlns') continue;
      if (!ns[prefix]) invalidXML();
      if (isWord(ns[prefix]) && key.slice(cut+1) === 'val') {
        if (val !== undefined) invalidXML();
        val = value;
      }
    }
    open(local,parent?.local,val,tag.slice(colon+1));
    stack.push({tag,local,ns});
    if (isEmpty) endNode();
  }
  if (!rootSeen || stack.length) invalidXML();
}

function parseXML(xml,name='document.docx') {
  let body = false, table = null, row = null, cell = null, paragraphs = 0;
  let rows = 0, cells = 0, textSize = 0, pairCount = 0;
  const tables = [], notes = new Set();
  const detach = xml.length > 128 * 1024 ? new TextDecoder('utf-8',{ignoreBOM:true}) : null;
  function append(text) {
    textSize += text.length;
    if (textSize > 500000) throw Error('单份表格文本超过 50 万字符。');
    cell.push(text);
  }
  const revisions = new Set(['ins','del','moveFrom','moveTo','cellIns','cellDel','cellMerge',
    'trPrChange','tblPrChange','tblGridChange','tcPrChange','pPrChange','rPrChange']);
  const unsupported = new Set(['drawing','object','pict','txbxContent','fldChar','fldSimple','instrText',
    'sym','footnoteReference','endnoteReference','ruby','sdt','numPr','altChunk','subDoc']);
  function open(local,parent,val,rawLocal) {
    if (local === 'body') {
      if (body || parent !== 'document') invalidXML();
      body = true;
    }
    if (local === 'tbl') {
      if (table || parent !== 'body' || !body) throw Error('仅支持正文中的普通表格，暂不处理嵌套或被包裹的表格。');
      if (tables.length >= 100) throw Error('单份文档超过 100 张表。');
      table = { rows: [] };
      tables.push(table);
      return;
    }
    if (!table) return;
    if (!local && ['AlternateContent','oMath','oMathPara'].includes(rawLocal))
      throw Error('表中有替代内容或数学对象，请先转为普通文本。');
    if (revisions.has(local)) throw Error('表中有未处理修订，请先在副本中核对。');
    if (unsupported.has(local)) throw Error('表中含图片、域、自动编号或其他非普通文字内容。');
    if (local === 'bidiVisual' && !['0','false','off'].includes(val))
      throw Error('从右向左排列的表格无法按右邻单元格配对。');
    if (['vanish','webHidden','specVanish','hidden'].includes(local) && !['0','false','off'].includes(val))
      throw Error('表中存在隐藏文字，请先在副本中核对。');
    if (local === 'vMerge' || local === 'hMerge' ||
        (['gridBefore','gridAfter'].includes(local) && val !== '0'))
      throw Error('含纵向合并、旧式合并或行首尾缺列，无法可靠配对。');
    if (local === 'gridSpan') {
      if (!cell || !/^[1-9]\d{0,3}$/.test(val || '')) throw Error('横向合并参数有误。');
      if (val !== '1') notes.add('横向跨列按一个实际单元格计。');
    }
    if (local === 'tr') {
      if (parent !== 'tbl' || row) invalidXML();
      if (++rows > 5000) throw Error('单份文档表格超过 5,000 行。');
      row = [];
    } else if (local === 'tc') {
      if (!row || parent !== 'tr' || cell) invalidXML();
      if (++cells > 20000 || row.length >= 64) throw Error('单份表格超过 20,000 格或单行超过 64 格。');
      cell = [];
      paragraphs = 0;
    } else if (cell) {
      if (local === 'p') {
        if (parent !== 'tc') throw Error('暂不支持复杂段落结构。');
        if (paragraphs++) append('\n');
      } else if (parent === 'r') {
        if (local === 'tab') append('\t');
        if (local === 'br' || local === 'cr') append('\n');
        if (local === 'noBreakHyphen') append('\u2011');
        if (local === 'softHyphen') append('\u00AD');
      } else if (local === 't') invalidXML();
    }
  }
  function chars(parent,s) {
    if (parent === 't' && cell) append(s);
  }
  function close(local) {
    if (local === 'tc') {
      if (!cell || !row || !paragraphs) invalidXML();
      // Keep small answers independent from the full source XML between files.
      const value = cell.join('');
      row.push(detach ? detach.decode(utf8(value)) : value);
      cell = null;
    } else if (local === 'tr') {
      if (!row?.length || !table) invalidXML();
      if (row.length === 1) notes.add('单格行视作标题，不参与配对。');
      else if (row.length % 2) throw Error('表格含有三个或更多奇数个单元格的行，无法可靠配对。');
      else pairCount += row.length / 2;
      table.rows.push(row);
      row = null;
    } else if (local === 'tbl') {
      if (!table?.rows.length) invalidXML();
      table = null;
    }
  }
  walkXML(xml,open,chars,close);
  if (!body || !tables.length || !pairCount) throw Error('正文中未找到标签与值左右成对的表格。');
  return { name,tables,warnings:[...notes],error:'' };
}

async function readDoc(file) {
  const name = file?.name || 'document.docx';
  if (!/\.docx$/i.test(name)) throw Error('请选择未加密的 .docx 文件。');
  if (file.size > 24 * 1024 ** 2) throw Error('单份文件不能超过 24 MiB。');
  const {entries} = await readZipDirectory(file, 'utf-8');
  const paths = new Map();
  for (const e of entries) {
    const path = e.path.toLowerCase();
    if (paths.has(path)) throw Error('压缩包包含重复的部件名称。');
    if (e.encrypted) throw Error('不支持加密文档。');
    if (/(^|\/)vbaproject\.bin$/.test(path)) throw Error('不支持包含宏部件的文档。');
    paths.set(path,e);
  }
  const main = paths.get('word/document.xml');
  if (!main || main.dir || main.path !== 'word/document.xml' || !paths.has('[content_types].xml'))
    throw Error('未找到标准 DOCX 的正文或类型清单。');
  const xml = await readPart(file,main);
  return parseXML(xml,name);
}

async function readBatch(files) {
  const input = Array.from(files);
  if (input.length > 100 || input.reduce((sum,file)=>sum+file.size,0) > 128*1024**2)
    throw Error('每批最多 100 份文档，合计不超过 128 MiB。');
  const result = [];
  let count = 0, total = 0;
  const names = new Map();
  for (const file of input) names.set(file.name,(names.get(file.name)||0)+1);
  for (const file of input) {
    let doc;
    try { doc = await readDoc(file); }
    catch (err) {
      doc = {name:file.name || 'document.docx',tables:[],warnings:[],
        error:err.message || '文件解析失败。'};
    }
    for (const table of doc.tables) for (const row of table.rows) {
      count += row.length;
      for (const s of row) total += s.length;
    }
    if (count > 100000 || total > 3500000) throw Error('整批表格总量超过 10 万格或 350 万字符，请分批处理。');
    if (names.get(doc.name) > 1) doc.warnings.push('存在同名文件，请分批处理或改名后重试。');
    result.push(doc);
  }
  return result;
}

function norm(s) {
  return s.normalize('NFKC').toLowerCase().trim().replace(/:$/, '').trim().replace(/\s+/gu,' ');
}
function pairs(doc,visit) {
  doc.tables.forEach(({rows},t)=>rows.forEach((row,r)=>{
    for (let i=0;i+1<row.length;i+=2) {
      const label = row[i];
      const key = norm(label);
      if (key || label.trim() || row[i+1].trim()) visit(key,{label,value:row[i+1],table:t+1,row:r+1,col:i+1});
    }
  }));
}
// Keep the spelling from the form, but never turn a different key into a field.
function fieldName(label) {
  const raw=label.trim().replace(/\s+/gu,' ');
  const clean=raw.replace(/[：:]$/,'').trim();
  const key=norm(label);
  const name=norm(clean)===key?clean:raw;
  return key && name.length<=100 && !/[\x00-\x1f\x7f]/.test(name) && norm(name)===key ? name : '';
}
function suggest(doc) {
  const fields = new Map();
  pairs(doc,(key,hit)=>{
    const name = fieldName(hit.label);
    if (name && !fields.has(key) && fields.size < 40)
      fields.set(key,name);
  });
  return [...fields.values()];
}
function collect(docs,fields) {
  const keys = new Map();
  fields.forEach((field,i)=>{
    const {label,aliases=[]} = typeof field === 'string' ? {label:field} : field;
    for (const s of [label,...aliases]) {
      const key = norm(s);
      if (!key || keys.has(key)) throw Error('字段和别名需要非空且不能重名。');
      keys.set(key,i);
    }
  });
  return docs.map(doc=>{
    const {name,warnings=[],error=''} = doc;
    const unmapped=[];
    const cells = fields.map(()=>({status:error?'error':'missing',value:'',hits:[]}));
    if (!error) pairs(doc,(key,hit)=>{
      if (!keys.has(key)) {unmapped.push(hit);return;}
      const cell = cells[keys.get(key)];
      cell.hits.push(hit);
      if (cell.hits.length > 1) {
        cell.status = 'duplicate';
        cell.value = '';
      } else {
        cell.status = hit.value.trim() ? 'ok' : 'empty';
        cell.value = hit.value;
      }
    });
    return {name,error,warnings,cells,unmapped};
  });
}

// Minimal, fictional DOCX examples. The preview and downloadable samples share the same XML.
const exampleRows = [
  [['编号','0007'],['队名','潮汐印社'],['项目','蓝晒工作坊'],['备注','上午场\n自带植物标本']],
  [['项目','装帧体验'],['编号：','9007199254740993'],['备注','需要两张长桌'],['队名','折页小组']],
  [['编号','0012'],['队名','光栅工场'],['项目','纸雕小夜灯'],['项目','纸影剧场'],['备注','']],
  [['编号','0025'],['小组名称','风车小队'],['项目','手作风车'],['展位','B-07']]
];
const englishRows = [
  [['ID','0007'],['Team','Tidal Press'],['Project','Sun prints'],['Notes','Morning session\nBringing leaves']],
  [['Project','Bookbinding'],['ID:','9007199254740993'],['Notes','Two long tables'],['Team','Fold Studio']],
  [['ID','0012'],['Team','Paperworks'],['Project','Paper lanterns'],['Project','Shadow theatre'],['Notes','']],
  [['ID','0025'],['Group name','Breeze Club'],['Project','Pinwheels'],['Booth','B-07']]
];
const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
function exampleXML(rows,en=false) {
  function escape(s) {
    return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  }
  const border = ['top','left','bottom','right','insideH','insideV']
    .map(k=>'<w:'+k+' w:val="single" w:sz="5" w:color="99B6BA"/>').join('');
  const body = rows.map(row=>'<w:tr>'+row.map((v,i)=>
    '<w:tc><w:tcPr><w:tcW w:w="'+(i?5800:2000)+'" w:type="dxa"/>'+
    (i?'':'<w:shd w:fill="DFEEED"/>')+'</w:tcPr>'+
    v.split('\n').map(p=>'<w:p><w:r><w:t xml:space="preserve">'+escape(p)+'</w:t></w:r></w:p>').join('')+
    '</w:tc>').join('')+'</w:tr>').join('');
  return declaration+'<w:document xmlns:w="'+WORD+'"><w:body>'+
    '<w:p><w:r><w:t>'+(en?'Craft fair · Fictional entry form':'周末手作展 · 活动报名表（虚构示例）')+'</w:t></w:r></w:p>'+
    '<w:tbl><w:tblPr><w:tblW w:w="7800" w:type="dxa"/><w:tblBorders>'+border+'</w:tblBorders></w:tblPr>'+
    '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="5800"/></w:tblGrid>'+body+'</w:tbl>'+
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>';
}
function sampleName(i,en) { return (en?'Craft-0':'手作展-0')+(i+1)+'.docx'; }
function sampleDocs(en=false) { return (en?englishRows:exampleRows).map((rows,i)=>parseXML(exampleXML(rows,en),sampleName(i,en))); }
function samples(en=false) {
  const types = declaration+'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'+
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'+
    '<Default Extension="xml" ContentType="application/xml"/>'+
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>';
  const rels = declaration+'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>';
  return (en?englishRows:exampleRows).map((rows,i)=>({
    name:sampleName(i,en),
    bytes:storeArchive([['[Content_Types].xml',types],['_rels/.rels',rels],['word/document.xml',exampleXML(rows,en)]])
  }));
}
function sampleZip(en=false) {
  return storeArchive(samples(en).map(({name,bytes})=>[name,[bytes]]));
}
const api = {readDoc,readBatch,parseXML,norm,fieldName,suggest,collect,workbook,sampleDocs,samples,sampleZip};
if (typeof module !== 'undefined') module.exports=api;
else globalThis.FormHarvest=api;
})();
