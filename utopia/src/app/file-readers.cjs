const path = require('node:path');
const zlib = require('node:zlib');

const RICH_DOCS = new Set(['.docx', '.xlsx', '.pptx', '.pdf']);

function extractZipEntries(buffer, filterFn = () => true) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw Error('This file is not a valid Office archive.');
  }
  const eocd = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
  const at = buffer.lastIndexOf(eocd);
  if (at < 0 || at + 22 > buffer.length) {
    throw Error('This file is not a valid Office archive.');
  }
  const centralOffset = buffer.readUInt32LE(at + 16);
  let cursor = centralOffset;
  const entries = new Map();

  while (cursor + 46 <= buffer.length && buffer.readUInt32LE(cursor) === 0x02014b50) {
    const method = buffer.readUInt16LE(cursor + 10);
    const compressed = buffer.readUInt32LE(cursor + 20);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');

    if (filterFn(name) && localOffset + 30 <= buffer.length && buffer.readUInt32LE(localOffset) === 0x04034b50) {
      const localNameLen = buffer.readUInt16LE(localOffset + 26);
      const localExtraLen = buffer.readUInt16LE(localOffset + 28);
      const start = localOffset + 30 + localNameLen + localExtraLen;
      const payload = buffer.subarray(start, start + compressed);
      if (method === 8) entries.set(name, zlib.inflateRawSync(payload));
      else if (method === 0) entries.set(name, payload);
    }
    cursor += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function decodeXmlEntities(text) {
  return String(text || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

function decodeXmlText(xml) {
  return decodeXmlEntities(
    String(xml || '')
      .replace(/<w:tab\/?\s*>/g, '\t')
      .replace(/<\/(?:w:p|a:p|row|w:tr)>/g, '\n')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractDocx(buffer) {
  const entries = extractZipEntries(buffer, name => name === 'word/document.xml');
  const doc = entries.get('word/document.xml');
  if (!doc) throw Error('UOS could not find readable text in this DOCX file.');
  const text = decodeXmlText(doc.toString('utf8'));
  if (!text) throw Error('This DOCX file contains no readable text.');
  return text;
}

function extractXlsx(buffer) {
  const entries = extractZipEntries(
    buffer,
    name => name === 'xl/sharedStrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$/i.test(name),
  );
  const shared = [];
  const sharedBuf = entries.get('xl/sharedStrings.xml');
  if (sharedBuf) {
    const xml = sharedBuf.toString('utf8');
    for (const si of xml.match(/<si[\s>][\s\S]*?<\/si>/g) || []) {
      const parts = (si.match(/<t(?:\s+[^>]*)?>([\s\S]*?)<\/t>/g) || []).map(t =>
        decodeXmlEntities(t.replace(/<[^>]+>/g, '')),
      );
      shared.push(parts.join(''));
    }
  }
  const sheetNames = [...entries.keys()]
    .filter(k => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  if (!sheetNames.length) throw Error('UOS could not find worksheet data in this XLSX file.');

  const out = [];
  for (const sheetName of sheetNames) {
    const xml = entries.get(sheetName).toString('utf8');
    const rows = [];
    for (const rowXml of xml.match(/<row\b[^>]*>[\s\S]*?<\/row>/g) || []) {
      const cells = [];
      for (const cellXml of rowXml.match(/<c\b[^>]*>[\s\S]*?<\/c>/g) || []) {
        const typeMatch = cellXml.match(/\bt="([^"]+)"/);
        const type = typeMatch ? typeMatch[1] : '';
        const valMatch = cellXml.match(/<v>([\s\S]*?)<\/v>/);
        const inlineMatch = cellXml.match(/<is>[\s\S]*?<t[^>]*>([\s\S]*?)<\/t>[\s\S]*?<\/is>/);
        let value = '';
        if (inlineMatch) value = decodeXmlEntities(inlineMatch[1]);
        else if (valMatch) {
          value = type === 's' ? (shared[Number(valMatch[1])] ?? '') : decodeXmlEntities(valMatch[1]);
        }
        if (value !== '') cells.push(value);
      }
      if (cells.length) rows.push(cells.join('\t'));
    }
    if (rows.length) {
      const label = path.basename(sheetName, '.xml');
      out.push(`[${label}]\n${rows.join('\n')}`);
    }
  }
  const text = out.join('\n\n').trim();
  if (!text) throw Error('This XLSX file contains no readable cells.');
  return text;
}

function extractPptx(buffer) {
  const entries = extractZipEntries(buffer, name => /^ppt\/slides\/slide\d+\.xml$/i.test(name));
  const slideNames = [...entries.keys()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  if (!slideNames.length) throw Error('UOS could not find slides in this PPTX file.');
  const slides = [];
  for (const name of slideNames) {
    const txt = decodeXmlText(entries.get(name).toString('utf8'));
    if (txt) slides.push(`[${path.basename(name, '.xml')}]\n${txt}`);
  }
  const text = slides.join('\n\n').trim();
  if (!text) throw Error('This PPTX file contains no readable text.');
  return text;
}

function unescapePdfString(raw) {
  return String(raw || '')
    .replace(/\\([\\()nrtbf])/g, (_, ch) => ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' }[ch] || ch))
    .replace(/\\([0-7]{1,3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)));
}

function unescapePdfBytes(str) {
  const bytes = [];
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === '\\' && i + 1 < str.length) {
      const next = str[++i];
      if (/[0-7]/.test(next)) {
        let oct = next;
        if (i + 1 < str.length && /[0-7]/.test(str[i + 1])) oct += str[++i];
        if (i + 1 < str.length && /[0-7]/.test(str[i + 1])) oct += str[++i];
        bytes.push(parseInt(oct, 8) & 0xff);
      } else if (next === 'n') bytes.push(10);
      else if (next === 'r') bytes.push(13);
      else if (next === 't') bytes.push(9);
      else if (next === 'b') bytes.push(8);
      else if (next === 'f') bytes.push(12);
      else if (next === '\r' || next === '\n') {
        if (next === '\r' && str[i + 1] === '\n') i++;
      } else bytes.push(next.charCodeAt(0) & 0xff);
    } else {
      bytes.push(ch.charCodeAt(0) & 0xff);
    }
  }
  return bytes;
}

function extractPdfStrings(content) {
  const chunks = [];
  for (const block of content.match(/BT[\s\S]*?ET/g) || []) {
    const parts = [];
    for (const m of block.matchAll(/\(((?:\\.|[^\\()])*)\)\s*(?:Tj|')|\[([\s\S]*?)\]\s*TJ/g)) {
      if (m[1] !== undefined) {
        parts.push(unescapePdfString(m[1]));
      } else if (m[2] !== undefined) {
        for (const inner of m[2].matchAll(/\(((?:\\.|[^\\()])*)\)/g)) {
          parts.push(unescapePdfString(inner[1]));
        }
      }
    }
    const line = parts.join('').replace(/\s+/g, ' ').trim();
    if (line) chunks.push(line);
  }
  return chunks.join('\n');
}

function parseCMapStream(text) {
  const map = new Map();
  let codeBytes = 2;
  const cs = text.match(/begincodespacerange[\s\S]*?<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>[\s\S]*?endcodespacerange/);
  if (cs) codeBytes = Math.max(1, Math.min(2, Math.round(cs[1].length / 2)));
  const hexToStr = hex => {
    const clean = hex.replace(/\s+/g, '');
    const codes = [];
    for (let i = 0; i < clean.length; i += 4) {
      codes.push(parseInt(clean.slice(i, i + 4), 16));
    }
    return String.fromCharCode(...codes);
  };
  for (const sec of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const pair of sec[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      map.set(parseInt(pair[1], 16), hexToStr(pair[2]));
    }
  }
  for (const sec of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const rng of sec[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:<([0-9A-Fa-f]+)>|\[([\s\S]*?)\])/g)) {
      const start = parseInt(rng[1], 16);
      const end = parseInt(rng[2], 16);
      if (rng[3] !== undefined) {
        let base = parseInt(rng[3], 16);
        for (let c = start; c <= end && c - start < 2048; c++, base++) {
          map.set(c, String.fromCharCode(base));
        }
      } else if (rng[4] !== undefined) {
        const items = [...rng[4].matchAll(/<([0-9A-Fa-f]+)>/g)].map(x => hexToStr(x[1]));
        for (let c = start, idx = 0; c <= end && idx < items.length; c++, idx++) {
          map.set(c, items[idx]);
        }
      }
    }
  }
  return { map, codeBytes };
}

function decodePdfBytes(bytes, cmap) {
  if (!cmap || !cmap.map.size) {
    return bytes.map(b => (b >= 32 || b === 9 || b === 10 || b === 13 ? String.fromCharCode(b) : '')).join('');
  }
  let out = '';
  if (cmap.codeBytes === 2 && bytes.length >= 2) {
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      const code = (bytes[i] << 8) | bytes[i + 1];
      out += cmap.map.get(code) ?? (code >= 32 && code < 127 ? String.fromCharCode(code) : '');
    }
    return out;
  }
  for (const b of bytes) {
    out += cmap.map.get(b) ?? (b >= 32 && b < 127 ? String.fromCharCode(b) : '');
  }
  return out;
}

function decodePdfHex(hex, cmap) {
  const clean = hex.replace(/\s+/g, '');
  const bytes = [];
  for (let i = 0; i + 1 < clean.length; i += 2) {
    bytes.push(parseInt(clean.slice(i, i + 2), 16));
  }
  return decodePdfBytes(bytes, cmap);
}

function extractPdfWithCMaps(buffer, raw) {
  const objStreams = new Map();
  const objDicts = new Map();
  const objRe = /(\d+)\s+(\d+)\s+obj\b/g;
  let match;
  while ((match = objRe.exec(raw)) !== null) {
    const objNum = Number(match[1]);
    const bodyStart = match.index + match[0].length;
    const endObj = raw.indexOf('endobj', bodyStart);
    if (endObj < 0) continue;
    const sliceRaw = raw.slice(bodyStart, endObj);
    const streamPos = sliceRaw.indexOf('stream');
    if (streamPos >= 0) {
      const dictPart = sliceRaw.slice(0, streamPos);
      objDicts.set(objNum, dictPart);
      let dStart = bodyStart + streamPos + 6;
      if (buffer[dStart] === 0x0d && buffer[dStart + 1] === 0x0a) dStart += 2;
      else if (buffer[dStart] === 0x0a || buffer[dStart] === 0x0d) dStart += 1;
      else continue;
      const eStream = buffer.indexOf('endstream', dStart, 'latin1');
      if (eStream < 0 || eStream > endObj) continue;
      let payload = buffer.subarray(dStart, eStream);
      if (/\/FlateDecode\b/i.test(dictPart) && payload.length > 0 && payload.length < 8 * 1024 * 1024) {
        try { payload = zlib.inflateSync(payload); }
        catch {
          try { payload = zlib.inflateRawSync(payload); } catch { payload = null; }
        }
      }
      if (payload) objStreams.set(objNum, payload.toString('latin1'));
    } else {
      objDicts.set(objNum, sliceRaw);
    }
  }

  // Decompress PDF 1.5 compressed object streams so indirect /Font & /ToUnicode refs resolve.
  for (const [num, dict] of objDicts.entries()) {
    if (/\/Type\s*\/ObjStm\b/.test(dict) && objStreams.has(num)) {
      const firstMatch = dict.match(/\/First\s+(\d+)/);
      if (!firstMatch) continue;
      const stm = objStreams.get(num);
      const first = Number(firstMatch[1]);
      const headerNums = stm.slice(0, first).trim().split(/\s+/).map(Number);
      const body = stm.slice(first);
      for (let i = 0; i + 1 < headerNums.length; i += 2) {
        const oNum = headerNums[i];
        const off = headerNums[i + 1];
        const nextOff = i + 3 < headerNums.length ? headerNums[i + 3] : body.length;
        if (!objDicts.has(oNum)) objDicts.set(oNum, body.slice(off, nextOff));
      }
    }
  }

  const cmapsByObj = new Map();
  for (const [num, stm] of objStreams.entries()) {
    if (stm.includes('begincmap') || stm.includes('beginbfchar') || stm.includes('beginbfrange')) {
      cmapsByObj.set(num, parseCMapStream(stm));
    }
  }

  const fontCMap = new Map();
  for (const [num, dict] of objDicts.entries()) {
    const tu = dict.match(/\/ToUnicode\s+(\d+)\s+\d+\s+R/);
    if (tu && cmapsByObj.has(Number(tu[1]))) {
      fontCMap.set(num, cmapsByObj.get(Number(tu[1])));
    }
  }

  const globalFontNameMap = new Map();
  for (const dict of objDicts.values()) {
    for (const fm of dict.matchAll(/\/([A-Za-z0-9_.+-]+)\s+(\d+)\s+\d+\s+R/g)) {
      const target = Number(fm[2]);
      if (fontCMap.has(target)) globalFontNameMap.set(fm[1], fontCMap.get(target));
    }
  }

  const lines = [];
  const tokenRe = /\/([A-Za-z0-9_.+-]+)\s+([-+]?\d*\.?\d+)\s+Tf\b|[-+]?\d*\.?\d+\s+[-+]?\d*\.?\d+\s+[-+]?\d*\.?\d+\s+[-+]?\d*\.?\d+\s+([-+]?\d*\.?\d+)\s+([-+]?\d*\.?\d+)\s+Tm\b|([-+]?\d*\.?\d+)\s+([-+]?\d*\.?\d+)\s+T[dD]\b|\bT\*\b|\(((?:\\[\s\S]|[^\\()])*)\)\s*(?:Tj|')|<([0-9A-Fa-f\s]+)>\s*Tj|\[([\s\S]*?)\]\s*TJ/g;
  for (const stm of objStreams.values()) {
    if (!stm.includes('BT') || stm.includes('begincmap')) continue;
    let activeCMap = null;
    let activeFontSize = 12;
    for (const block of stm.match(/BT[\s\S]*?ET/g) || []) {
      let currentLine = '';
      let prevTmY = null;
      let tok;
      tokenRe.lastIndex = 0;
      while ((tok = tokenRe.exec(block)) !== null) {
        if (tok[1] !== undefined) {
          activeCMap = globalFontNameMap.get(tok[1]) || activeCMap;
          const sz = parseFloat(tok[2]);
          if (Number.isFinite(sz) && sz > 0) activeFontSize = sz;
        } else if (tok[3] !== undefined) {
          const tmY = parseFloat(tok[4]);
          if (prevTmY !== null && Math.abs(tmY - prevTmY) > 2 && currentLine.trim()) {
            lines.push(currentLine.replace(/\s+/g, ' ').trim());
            currentLine = '';
          }
          prevTmY = tmY;
        } else if (tok[5] !== undefined) {
          const dx = parseFloat(tok[5]);
          const dy = parseFloat(tok[6]);
          if (Math.abs(dy) > Math.max(1.5, activeFontSize * 0.25) && currentLine.trim()) {
            lines.push(currentLine.replace(/\s+/g, ' ').trim());
            currentLine = '';
          } else if (dx > Math.max(12, activeFontSize * 1.6) && currentLine && !currentLine.endsWith(' ')) {
            currentLine += ' ';
          }
        } else if (tok[0] === 'T*') {
          if (currentLine.trim()) {
            lines.push(currentLine.replace(/\s+/g, ' ').trim());
            currentLine = '';
          }
        } else if (tok[7] !== undefined) {
          currentLine += activeCMap
            ? decodePdfBytes(unescapePdfBytes(tok[7]), activeCMap)
            : unescapePdfString(tok[7]);
        } else if (tok[8] !== undefined) {
          currentLine += decodePdfHex(tok[8], activeCMap);
        } else if (tok[9] !== undefined) {
          for (const sub of tok[9].matchAll(/\(((?:\\[\s\S]|[^\\()])*)\)|<([0-9A-Fa-f\s]+)>|([-+]?\d*\.?\d+)/g)) {
            if (sub[1] !== undefined) {
              currentLine += activeCMap
                ? decodePdfBytes(unescapePdfBytes(sub[1]), activeCMap)
                : unescapePdfString(sub[1]);
            } else if (sub[2] !== undefined) {
              currentLine += decodePdfHex(sub[2], activeCMap);
            } else if (sub[3] !== undefined && parseFloat(sub[3]) < -150 && currentLine && !currentLine.endsWith(' ')) {
              currentLine += ' ';
            }
          }
        }
      }
      if (currentLine.trim()) lines.push(currentLine.replace(/\s+/g, ' ').trim());
    }
  }
  return lines.join('\n').trim();
}

function extractPdf(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.subarray(0, 8).toString('latin1').includes('%PDF')) {
    throw Error('This file is not a valid PDF document.');
  }
  const raw = buffer.toString('latin1');
  const pieces = [];
  const cmapText = extractPdfWithCMaps(buffer, raw);
  if (cmapText) pieces.push(cmapText);

  if (!pieces.length) {
    const direct = extractPdfStrings(raw);
    if (direct) pieces.push(direct);
    let pos = 0;
    while (pos < buffer.length) {
      const streamIdx = buffer.indexOf('stream', pos, 'latin1');
      if (streamIdx < 0) break;
      const endIdx = buffer.indexOf('endstream', streamIdx + 6, 'latin1');
      if (endIdx < 0) break;
      let dataStart = streamIdx + 6;
      if (buffer[dataStart] === 0x0d && buffer[dataStart + 1] === 0x0a) dataStart += 2;
      else if (buffer[dataStart] === 0x0a || buffer[dataStart] === 0x0d) dataStart += 1;
      const headerSlice = buffer.subarray(Math.max(0, streamIdx - 220), streamIdx).toString('latin1');
      const payload = buffer.subarray(dataStart, endIdx);
      if (/FlateDecode/i.test(headerSlice) && payload.length > 0 && payload.length < 8 * 1024 * 1024) {
        try {
          const text = extractPdfStrings(zlib.inflateSync(payload).toString('latin1'));
          if (text) pieces.push(text);
        } catch {}
      }
      pos = endIdx + 9;
    }
  }

  const text = pieces.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!text) {
    throw Error('This PDF contains no extractable text (it may be scanned images).');
  }
  return text;
}

function extractDocumentText(filePath, buffer, maxChars = 18000) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  let full = '';
  if (ext === '.docx') full = extractDocx(buffer);
  else if (ext === '.xlsx') full = extractXlsx(buffer);
  else if (ext === '.pptx') full = extractPptx(buffer);
  else if (ext === '.pdf') full = extractPdf(buffer);
  else throw Error('Unsupported rich document format.');
  return {
    text: full.slice(0, maxChars),
    truncated: full.length > maxChars,
    format: ext.slice(1).toUpperCase(),
  };
}

module.exports = {
  RICH_DOCS,
  extractZipEntries,
  decodeXmlText,
  extractDocx,
  extractXlsx,
  extractPptx,
  extractPdf,
  extractDocumentText,
};
