'use strict';

const fs = require('fs/promises');
const path = require('path');
const zlib = require('zlib');

const SUPPORTED_FORMATS = new Set(['pdf', 'docx', 'pptx', 'xlsx', 'csv', 'md', 'txt', 'html', 'json']);

const FORMAT_META = {
    pdf: { ext: 'pdf', label: 'PDF', mime: 'application/pdf', filterName: 'PDF Document' },
    docx: { ext: 'docx', label: 'Word', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', filterName: 'Word Document' },
    pptx: { ext: 'pptx', label: 'PowerPoint', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', filterName: 'PowerPoint Presentation' },
    xlsx: { ext: 'xlsx', label: 'Excel', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', filterName: 'Excel Workbook' },
    csv: { ext: 'csv', label: 'CSV', mime: 'text/csv', filterName: 'CSV Spreadsheet' },
    md: { ext: 'md', label: 'Markdown', mime: 'text/markdown', filterName: 'Markdown File' },
    txt: { ext: 'txt', label: 'Text', mime: 'text/plain', filterName: 'Plain Text' },
    html: { ext: 'html', label: 'HTML', mime: 'text/html', filterName: 'HTML Document' },
    json: { ext: 'json', label: 'JSON', mime: 'application/json', filterName: 'JSON File' }
};

function sanitizeFormat(fmt) {
    const clean = String(fmt || '').trim().toLowerCase().replace(/^\./, '');
    if (clean === 'word' || clean === 'doc') return 'docx';
    if (clean === 'powerpoint' || clean === 'ppt' || clean === 'slides') return 'pptx';
    if (clean === 'excel' || clean === 'xls' || clean === 'spreadsheet') return 'xlsx';
    if (clean === 'markdown') return 'md';
    if (!SUPPORTED_FORMATS.has(clean)) throw Error(`Unsupported file format: ${fmt}`);
    return clean;
}

function slugifyFilename(title, fallback = 'utopia-export') {
    const base = String(title || '')
        .normalize('NFKD')
        .replace(/[^\w\s-]/g, '')
        .trim()
        .replace(/[\s_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 60)
        .toLowerCase();
    return base || fallback;
}

function sanitizeFilename(filename, defaultExt = 'pdf') {
    const raw = String(filename || '').trim();
    const extMatch = raw.match(/\.([a-z0-9]+)$/i);
    const ext = extMatch ? sanitizeFormat(extMatch[1]) : sanitizeFormat(defaultExt);
    const stem = raw ? raw.replace(/\.[a-z0-9]+$/i, '') : 'utopia-export';
    const safeStem = stem
        .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
        .replace(/\.\./g, '')
        .trim()
        .slice(0, 80) || 'utopia-export';
    return { filename: `${safeStem}.${ext}`, format: ext };
}

function xmlEscape(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function htmlEscape(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * Parse markdown-ish text into structured blocks (headings, paragraphs, bullets, tables).
 */
function parseMarkdownBlocks(text) {
    const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
    const blocks = [];
    let i = 0;
    while (i < lines.length) {
        const line = lines[i];
        if (!line.trim()) { i++; continue; }

        // Markdown table
        if (line.trim().startsWith('|') && i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
            const parseRow = r => r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
            const columns = parseRow(line);
            i += 2;
            const rows = [];
            while (i < lines.length && lines[i].trim().startsWith('|')) {
                rows.push(parseRow(lines[i]));
                i++;
            }
            blocks.push({ type: 'table', columns, rows });
            continue;
        }

        const headingMatch = line.match(/^(#{1,3})\s+(.+)$/);
        if (headingMatch) {
            blocks.push({ type: 'heading', level: headingMatch[1].length, text: headingMatch[2].trim() });
            i++;
            continue;
        }

        if (/^\s*[-*•]\s+/.test(line) || /^\s*\d+[.)]\s+/.test(line)) {
            const items = [];
            while (i < lines.length && (/^\s*[-*•]\s+/.test(lines[i]) || /^\s*\d+[.)]\s+/.test(lines[i]))) {
                items.push(lines[i].replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim());
                i++;
            }
            blocks.push({ type: 'list', items });
            continue;
        }

        const paraLines = [];
        while (
            i < lines.length &&
            lines[i].trim() &&
            !lines[i].match(/^#{1,3}\s+/) &&
            !/^\s*[-*•]\s+/.test(lines[i]) &&
            !/^\s*\d+[.)]\s+/.test(lines[i]) &&
            !(lines[i].trim().startsWith('|') && i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1]))
        ) {
            paraLines.push(lines[i].trim());
            i++;
        }
        if (paraLines.length) blocks.push({ type: 'paragraph', text: paraLines.join(' ') });
    }
    return blocks;
}

/**
 * Normalize either a UOS assistant message or a create_file tool payload into a unified document model.
 */
function normalizeDocument(input = {}) {
    if (input.content !== undefined && input.message === undefined) {
        const title = String(input.title || 'Utopia Document').trim();
        const summary = String(input.summary || '').trim();
        let blocks = [];
        let parsedJson = null;
        if (typeof input.content === 'string' && input.content.trim().startsWith('{')) {
            try { parsedJson = JSON.parse(input.content); } catch {}
        } else if (input.content && typeof input.content === 'object') {
            parsedJson = input.content;
        }
        if (parsedJson && typeof parsedJson === 'object') {
            return normalizeDocument({
                title: parsedJson.title || title,
                summary: parsedJson.summary || summary,
                text: parsedJson.text || '',
                view: parsedJson.view || parsedJson,
                sources: parsedJson.sources || input.sources || []
            });
        }
        blocks = parseMarkdownBlocks(String(input.content || ''));
        return {
            title,
            summary,
            blocks,
            sources: Array.isArray(input.sources) ? input.sources : [],
            createdAt: new Date().toISOString()
        };
    }

    const msg = input.message || input;
    const view = msg.view && typeof msg.view === 'object' ? msg.view : {};
    const title = String(view.title || input.title || 'Utopia Summary').trim();
    const summary = String(view.summary || input.summary || '').trim();
    const blocks = [];

    if (msg.text && String(msg.text).trim()) {
        blocks.push(...parseMarkdownBlocks(String(msg.text)));
    }

    if (Array.isArray(view.columns) && view.columns.length && Array.isArray(view.rows) && view.rows.length) {
        blocks.push({
            type: 'table',
            columns: view.columns.map(c => String(c ?? '')),
            rows: view.rows.map(r => (Array.isArray(r) ? r.map(c => String(c ?? '')) : [String(r ?? '')]))
        });
    }

    if (Array.isArray(view.sections)) {
        for (const sec of view.sections) {
            if (!sec) continue;
            if (sec.title) blocks.push({ type: 'heading', level: 2, text: String(sec.title) });
            if (sec.body) blocks.push(...parseMarkdownBlocks(String(sec.body)));
            if (Array.isArray(sec.items) && sec.items.length) {
                const items = sec.items.map(item => {
                    if (typeof item === 'string') return item;
                    if (item && typeof item === 'object') {
                        const label = item.label || item.title || item.name || '';
                        const detail = item.detail || item.description || item.value || '';
                        return label && detail ? `${label}: ${detail}` : (label || detail);
                    }
                    return String(item ?? '');
                }).filter(Boolean);
                if (items.length) blocks.push({ type: 'list', items });
            }
            if (Array.isArray(sec.columns) && Array.isArray(sec.rows)) {
                blocks.push({
                    type: 'table',
                    columns: sec.columns.map(c => String(c ?? '')),
                    rows: sec.rows.map(r => (Array.isArray(r) ? r.map(c => String(c ?? '')) : [String(r ?? '')]))
                });
            }
        }
    }

    if (Array.isArray(view.items) && view.items.length) {
        const items = view.items.map(item => typeof item === 'string'
            ? item
            : `${item.label || item.title || item.name || ''}${item.detail || item.value ? `: ${item.detail || item.value}` : ''}`
        ).filter(Boolean);
        if (items.length) blocks.push({ type: 'list', items });
    }

    if (Array.isArray(view.steps) && view.steps.length) {
        blocks.push({
            type: 'list',
            items: view.steps.map(s => typeof s === 'string' ? s : (s.goal || s.title || s.label || JSON.stringify(s)))
        });
    }

    if (!blocks.length && summary) {
        blocks.push({ type: 'paragraph', text: summary });
    }

    const sources = Array.isArray(msg.sources) ? msg.sources : (Array.isArray(input.sources) ? input.sources : []);
    return { title, summary, blocks, sources, createdAt: new Date().toISOString() };
}

/* ---------------- CRC32 + Pure-JS ZIP Builder ---------------- */

const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        t[n] = c >>> 0;
    }
    return t;
})();

function crc32(buf) {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
        crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function createZip(entries) {
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const entry of entries) {
        const nameBuf = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8');
        const rawBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data ?? ''), 'utf8');
        const compressed = zlib.deflateRawSync(rawBuf);
        const crc = crc32(rawBuf);

        const localHeader = Buffer.alloc(30);
        localHeader.writeUInt32LE(0x04034b50, 0);
        localHeader.writeUInt16LE(20, 4);
        localHeader.writeUInt16LE(0x0800, 6); // UTF-8
        localHeader.writeUInt16LE(8, 8); // deflate
        localHeader.writeUInt16LE(0, 10);
        localHeader.writeUInt16LE(0x5421, 12);
        localHeader.writeUInt32LE(crc, 14);
        localHeader.writeUInt32LE(compressed.length, 18);
        localHeader.writeUInt32LE(rawBuf.length, 22);
        localHeader.writeUInt16LE(nameBuf.length, 26);
        localHeader.writeUInt16LE(0, 28);

        localParts.push(localHeader, nameBuf, compressed);

        const centralHeader = Buffer.alloc(46);
        centralHeader.writeUInt32LE(0x02014b50, 0);
        centralHeader.writeUInt16LE(20, 4);
        centralHeader.writeUInt16LE(20, 6);
        centralHeader.writeUInt16LE(0x0800, 8);
        centralHeader.writeUInt16LE(8, 10);
        centralHeader.writeUInt16LE(0, 12);
        centralHeader.writeUInt16LE(0x5421, 14);
        centralHeader.writeUInt32LE(crc, 16);
        centralHeader.writeUInt32LE(compressed.length, 20);
        centralHeader.writeUInt32LE(rawBuf.length, 24);
        centralHeader.writeUInt16LE(nameBuf.length, 28);
        centralHeader.writeUInt16LE(0, 30);
        centralHeader.writeUInt16LE(0, 32);
        centralHeader.writeUInt16LE(0, 34);
        centralHeader.writeUInt16LE(0, 36);
        centralHeader.writeUInt32LE(0, 38);
        centralHeader.writeUInt32LE(offset, 42);

        centralParts.push(centralHeader, nameBuf);
        offset += localHeader.length + nameBuf.length + compressed.length;
    }

    const centralSize = centralParts.reduce((s, b) => s + b.length, 0);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralSize, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);

    return Buffer.concat([...localParts, ...centralParts, eocd]);
}

/* ---------------- DOCX (Word) Builder ---------------- */

function wordRunsXml(text) {
    const str = String(text ?? '');
    const parts = [];
    const re = /\*\*([^*]+)\*\*/g;
    let cursor = 0;
    let m;
    while ((m = re.exec(str))) {
        if (m.index > cursor) {
            parts.push(`<w:r><w:t xml:space="preserve">${xmlEscape(str.slice(cursor, m.index))}</w:t></w:r>`);
        }
        parts.push(`<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${xmlEscape(m[1])}</w:t></w:r>`);
        cursor = re.lastIndex;
    }
    if (cursor < str.length || !parts.length) {
        parts.push(`<w:r><w:t xml:space="preserve">${xmlEscape(str.slice(cursor))}</w:t></w:r>`);
    }
    return parts.join('');
}

function buildDocx(doc) {
    const body = [];
    body.push(`<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>${xmlEscape(doc.title)}</w:t></w:r></w:p>`);
    if (doc.summary) {
        body.push(`<w:p><w:pPr><w:pStyle w:val="Subtitle"/></w:pPr><w:r><w:rPr><w:color w:val="527080"/></w:rPr><w:t>${xmlEscape(doc.summary)}</w:t></w:r></w:p>`);
    }

    for (const block of doc.blocks) {
        if (block.type === 'heading') {
            const style = block.level === 1 ? 'Heading1' : block.level === 2 ? 'Heading2' : 'Heading3';
            body.push(`<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr>${wordRunsXml(block.text)}</w:p>`);
        } else if (block.type === 'paragraph') {
            body.push(`<w:p>${wordRunsXml(block.text)}</w:p>`);
        } else if (block.type === 'list') {
            for (const item of block.items) {
                body.push(`<w:p><w:pPr><w:ind w:left="420"/></w:pPr><w:r><w:t xml:space="preserve">•  </w:t></w:r>${wordRunsXml(item)}</w:p>`);
            }
        } else if (block.type === 'table' && block.columns?.length) {
            const colWidth = Math.max(1200, Math.floor(9000 / block.columns.length));
            const headerCells = block.columns.map(col =>
                `<w:tc><w:tcPr><w:tcW w:w="${colWidth}" w:type="dxa"/><w:shd w:val="clear" w:color="auto" w:fill="EAF2F6"/></w:tcPr><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>${xmlEscape(col)}</w:t></w:r></w:p></w:tc>`
            ).join('');
            const dataRows = (block.rows || []).map(row => {
                const cells = block.columns.map((_, idx) =>
                    `<w:tc><w:tcPr><w:tcW w:w="${colWidth}" w:type="dxa"/></w:tcPr><w:p>${wordRunsXml(row[idx] ?? '')}</w:p></w:tc>`
                ).join('');
                return `<w:tr>${cells}</w:tr>`;
            }).join('');
            body.push(
                `<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/><w:tblBorders>` +
                `<w:top w:val="single" w:sz="4" w:space="0" w:color="CBD9E0"/>` +
                `<w:bottom w:val="single" w:sz="4" w:space="0" w:color="CBD9E0"/>` +
                `<w:insideH w:val="single" w:sz="4" w:space="0" w:color="E2ECEF"/>` +
                `<w:left w:val="none"/><w:right w:val="none"/><w:insideV w:val="none"/>` +
                `</w:tblBorders></w:tblPr><w:tr>${headerCells}</w:tr>${dataRows}</w:tbl><w:p/>`
            );
        }
    }

    if (doc.sources?.length) {
        body.push(`<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>Sources</w:t></w:r></w:p>`);
        for (const s of doc.sources) {
            body.push(`<w:p><w:pPr><w:ind w:left="360"/></w:pPr><w:r><w:t>${xmlEscape(`${s.title || s.url} — ${s.url}`)}</w:t></w:r></w:p>`);
        }
    }

    const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${body.join('')}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body>
</w:document>`;

    const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Segoe UI" w:hAnsi="Segoe UI"/><w:color w:val="133045"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="140" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
  <w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:rPr><w:b/><w:sz w:val="44"/><w:color w:val="133045"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Subtitle"><w:name w:val="Subtitle"/><w:rPr><w:sz w:val="24"/><w:color w:val="527080"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:spacing w:before="240" w:after="100"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/><w:color w:val="133045"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:pPr><w:spacing w:before="200" w:after="80"/></w:pPr><w:rPr><w:b/><w:sz w:val="26"/><w:color w:val="153CCE"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:pPr><w:spacing w:before="160" w:after="60"/></w:pPr><w:rPr><w:b/><w:sz w:val="23"/><w:color w:val="2A4B5C"/></w:rPr></w:style>
</w:styles>`;

    const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`;

    const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

    const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

    return createZip([
        { name: '[Content_Types].xml', data: contentTypes },
        { name: '_rels/.rels', data: rootRels },
        { name: 'word/_rels/document.xml.rels', data: docRels },
        { name: 'word/styles.xml', data: stylesXml },
        { name: 'word/document.xml', data: documentXml }
    ]);
}

/* ---------------- PPTX (PowerPoint) Builder ---------------- */

function buildSlidesFromDoc(doc) {
    const slides = [];
    slides.push({
        kind: 'cover',
        title: doc.title,
        subtitle: doc.summary || `Prepared by Utopia • ${new Date().toLocaleDateString()}`
    });

    let current = { kind: 'content', title: doc.title, bullets: [], table: null };
    const flush = () => {
        if (current.bullets.length || current.table) {
            slides.push(current);
            current = { kind: 'content', title: doc.title, bullets: [], table: null };
        }
    };

    for (const block of doc.blocks) {
        if (block.type === 'heading') {
            flush();
            current.title = block.text;
        } else if (block.type === 'paragraph') {
            if (current.bullets.length >= 6) {
                const prevTitle = current.title;
                flush();
                current.title = prevTitle;
            }
            current.bullets.push(block.text.replace(/\*\*([^*]+)\*\*/g, '$1'));
        } else if (block.type === 'list') {
            for (const item of block.items) {
                if (current.bullets.length >= 7) {
                    const prevTitle = current.title;
                    flush();
                    current.title = prevTitle;
                }
                current.bullets.push(item.replace(/\*\*([^*]+)\*\*/g, '$1'));
            }
        } else if (block.type === 'table' && block.columns?.length) {
            flush();
            const chunkSize = 8;
            const rows = block.rows || [];
            for (let offset = 0; offset < Math.max(1, rows.length); offset += chunkSize) {
                slides.push({
                    kind: 'table',
                    title: offset === 0 ? current.title : `${current.title} (cont.)`,
                    table: { columns: block.columns, rows: rows.slice(offset, offset + chunkSize) }
                });
            }
        }
    }
    flush();

    if (doc.sources?.length) {
        slides.push({
            kind: 'content',
            title: 'Sources',
            bullets: doc.sources.slice(0, 8).map(s => `${s.title || s.url} (${s.url})`)
        });
    }
    return slides;
}

function slideXml(slide) {
    if (slide.kind === 'cover') {
        return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg><p:bgPr><a:solidFill><a:srgbClr val="F4F8FB"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="914400" y="2100000"/><a:ext cx="10363200" cy="1800000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
        <p:txBody><a:bodyPr wrap="square"/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="4000" b="1"><a:solidFill><a:srgbClr val="133045"/></a:solidFill></a:rPr><a:t>${xmlEscape(slide.title)}</a:t></a:r></a:p></p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="Subtitle"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="914400" y="4050000"/><a:ext cx="10363200" cy="1200000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
        <p:txBody><a:bodyPr wrap="square"/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="2000"><a:solidFill><a:srgbClr val="527080"/></a:solidFill></a:rPr><a:t>${xmlEscape(slide.subtitle)}</a:t></a:r></a:p></p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:sld>`;
    }

    if (slide.kind === 'table' && slide.table) {
        const cols = slide.table.columns;
        const colW = Math.floor(10668000 / Math.max(1, cols.length));
        const gridCols = cols.map(() => `<a:gridCol w="${colW}"/>`).join('');
        const makeCell = (text, isHeader) => `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="${isHeader ? 1400 : 1250}" b="${isHeader ? 1 : 0}"><a:solidFill><a:srgbClr val="133045"/></a:solidFill></a:rPr><a:t>${xmlEscape(text)}</a:t></a:r></a:p></a:txBody><a:tcPr>${isHeader ? '<a:solidFill><a:srgbClr val="E5F0F6"/></a:solidFill>' : '<a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>'}</a:tcPr></a:tc>`;
        const headerRow = `<a:tr h="420000">${cols.map(c => makeCell(c, true)).join('')}</a:tr>`;
        const bodyRows = slide.table.rows.map(r => `<a:tr h="380000">${cols.map((_, idx) => makeCell(r[idx] ?? '', false)).join('')}</a:tr>`).join('');
        return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg><p:bgPr><a:solidFill><a:srgbClr val="FAFDFB"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="762000" y="457200"/><a:ext cx="10668000" cy="700000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
        <p:txBody><a:bodyPr wrap="square"/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="2800" b="1"><a:solidFill><a:srgbClr val="133045"/></a:solidFill></a:rPr><a:t>${xmlEscape(slide.title)}</a:t></a:r></a:p></p:txBody>
      </p:sp>
      <p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="3" name="Table"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="762000" y="1300000"/><a:ext cx="10668000" cy="4800000"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1" bandRow="1"/><a:tblGrid>${gridCols}</a:tblGrid>${headerRow}${bodyRows}</a:tbl></a:graphicData></a:graphic>
      </p:graphicFrame>
    </p:spTree>
  </p:cSld>
</p:sld>`;
    }

    const paragraphs = (slide.bullets || []).map(b =>
        `<a:p><a:pPr marL="285750" indent="-285750"><a:spcAft><a:spcPts val="1000"/></a:spcAft><a:buChar char="•"/></a:pPr><a:r><a:rPr lang="en-US" sz="1800"><a:solidFill><a:srgbClr val="1E3E52"/></a:solidFill></a:rPr><a:t>${xmlEscape(b)}</a:t></a:r></a:p>`
    ).join('');

    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg><p:bgPr><a:solidFill><a:srgbClr val="FAFDFB"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="762000" y="457200"/><a:ext cx="10668000" cy="800000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
        <p:txBody><a:bodyPr wrap="square"/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="2800" b="1"><a:solidFill><a:srgbClr val="133045"/></a:solidFill></a:rPr><a:t>${xmlEscape(slide.title)}</a:t></a:r></a:p></p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="Content"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="762000" y="1350000"/><a:ext cx="10668000" cy="4900000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
        <p:txBody><a:bodyPr wrap="square"/><a:lstStyle/>${paragraphs || '<a:p/>'}</p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:sld>`;
}

function buildPptx(doc) {
    const slides = buildSlidesFromDoc(doc);
    const entries = [];

    const slideOverrides = slides.map((_, idx) =>
        `<Override PartName="/ppt/slides/slide${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`
    ).join('\n  ');

    const slideRels = slides.map((_, idx) =>
        `<Relationship Id="rId${idx + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${idx + 1}.xml"/>`
    ).join('\n  ');

    const slideIds = slides.map((_, idx) =>
        `<p:sldId id="${256 + idx}" r:id="rId${idx + 2}"/>`
    ).join('');

    entries.push({
        name: '[Content_Types].xml',
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
  ${slideOverrides}
</Types>`
    });

    entries.push({
        name: '_rels/.rels',
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`
    });

    entries.push({
        name: 'ppt/presentation.xml',
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
  <p:sldIdLst>${slideIds}</p:sldIdLst>
  <p:sldSz cx="12192000" cy="6858000"/>
  <p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>`
    });

    entries.push({
        name: 'ppt/_rels/presentation.xml.rels',
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>
  ${slideRels}
</Relationships>`
    });

    entries.push({
        name: 'ppt/slideMasters/slideMaster1.xml',
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
</p:sldMaster>`
    });

    entries.push({
        name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels',
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>`
    });

    entries.push({
        name: 'ppt/slideLayouts/slideLayout1.xml',
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
</p:sldLayout>`
    });

    entries.push({
        name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`
    });

    entries.push({
        name: 'ppt/theme/theme1.xml',
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Utopia">
  <a:themeElements>
    <a:clrScheme name="Utopia"><a:dk1><a:srgbClr val="133045"/></a:dk1><a:lt1><a:srgbClr val="FAFDFB"/></a:lt1><a:dk2><a:srgbClr val="29495A"/></a:dk2><a:lt2><a:srgbClr val="EAF2F6"/></a:lt2><a:accent1><a:srgbClr val="153CCE"/></a:accent1><a:accent2><a:srgbClr val="296E85"/></a:accent2><a:accent3><a:srgbClr val="3C7D5E"/></a:accent3><a:accent4><a:srgbClr val="527080"/></a:accent4><a:accent5><a:srgbClr val="79A6C2"/></a:accent5><a:accent6><a:srgbClr val="9BC4AD"/></a:accent6><a:hlink><a:srgbClr val="153CCE"/></a:hlink><a:folHlink><a:srgbClr val="527080"/></a:folHlink></a:clrScheme>
    <a:fontScheme name="Utopia"><a:majorFont><a:latin typeface="Segoe UI"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Segoe UI"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme>
    <a:fmtScheme name="Utopia"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme>
  </a:themeElements>
</a:theme>`
    });

    slides.forEach((slide, idx) => {
        entries.push({ name: `ppt/slides/slide${idx + 1}.xml`, data: slideXml(slide) });
        entries.push({
            name: `ppt/slides/_rels/slide${idx + 1}.xml.rels`,
            data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
</Relationships>`
        });
    });

    return createZip(entries);
}

/* ---------------- XLSX (Excel) & CSV Builders ---------------- */

function docToRows(doc) {
    const tableBlock = doc.blocks.find(b => b.type === 'table' && b.columns?.length);
    if (tableBlock) {
        return [tableBlock.columns, ...(tableBlock.rows || [])];
    }
    const rows = [['Section', 'Content']];
    if (doc.summary) rows.push(['Summary', doc.summary]);
    let currentSection = doc.title;
    for (const block of doc.blocks) {
        if (block.type === 'heading') currentSection = block.text;
        else if (block.type === 'paragraph') rows.push([currentSection, block.text]);
        else if (block.type === 'list') {
            for (const item of block.items) rows.push([currentSection, item]);
        }
    }
    return rows;
}

function colLetter(n) {
    let s = '';
    let idx = n + 1;
    while (idx > 0) {
        const rem = (idx - 1) % 26;
        s = String.fromCharCode(65 + rem) + s;
        idx = Math.floor((idx - 1) / 26);
    }
    return s;
}

function buildXlsx(doc) {
    const rows = docToRows(doc);
    const strings = [];
    const stringIndex = new Map();
    const intern = val => {
        const str = String(val ?? '');
        if (stringIndex.has(str)) return stringIndex.get(str);
        const id = strings.length;
        strings.push(str);
        stringIndex.set(str, id);
        return id;
    };

    const sheetRowsXml = rows.map((row, rIdx) => {
        const cells = (Array.isArray(row) ? row : [row]).map((cell, cIdx) => {
            const ref = `${colLetter(cIdx)}${rIdx + 1}`;
            const style = rIdx === 0 ? ' s="1"' : '';
            const id = intern(cell);
            return `<c r="${ref}" t="s"${style}><v>${id}</v></c>`;
        }).join('');
        return `<row r="${rIdx + 1}">${cells}</row>`;
    }).join('');

    const sharedStringsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">
${strings.map(s => `<si><t xml:space="preserve">${xmlEscape(s)}</t></si>`).join('')}
</sst>`;

    const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2"><font><sz val="11"/><name val="Segoe UI"/></font><font><b/><sz val="11"/><name val="Segoe UI"/></font></fonts>
  <fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEAF2F6"/></patternFill></fill></fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs>
</styleSheet>`;

    const worksheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${sheetRowsXml}</sheetData>
</worksheet>`;

    return createZip([
        {
            name: '[Content_Types].xml',
            data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  <Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
</Types>`
        },
        {
            name: '_rels/.rels',
            data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`
        },
        {
            name: 'xl/workbook.xml',
            data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets>
</workbook>`
        },
        {
            name: 'xl/_rels/workbook.xml.rels',
            data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
</Relationships>`
        },
        { name: 'xl/styles.xml', data: stylesXml },
        { name: 'xl/sharedStrings.xml', data: sharedStringsXml },
        { name: 'xl/worksheets/sheet1.xml', data: worksheetXml }
    ]);
}

function buildCsv(doc) {
    const rows = docToRows(doc);
    const escapeCell = v => {
        const s = String(v ?? '');
        return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    return Buffer.from('\uFEFF' + rows.map(r => r.map(escapeCell).join(',')).join('\r\n'), 'utf8');
}

/* ---------------- Markdown, Text, HTML, JSON Builders ---------------- */

function buildMarkdown(doc) {
    const out = [`# ${doc.title}`];
    if (doc.summary) out.push('', doc.summary);
    for (const b of doc.blocks) {
        if (b.type === 'heading') out.push('', `${'#'.repeat(Math.min(3, b.level || 2))} ${b.text}`);
        else if (b.type === 'paragraph') out.push('', b.text);
        else if (b.type === 'list') out.push('', ...b.items.map(i => `- ${i}`));
        else if (b.type === 'table' && b.columns?.length) {
            out.push('', `| ${b.columns.join(' | ')} |`, `| ${b.columns.map(() => '---').join(' | ')} |`);
            for (const r of b.rows || []) out.push(`| ${b.columns.map((_, i) => String(r[i] ?? '').replace(/\|/g, '\\|')).join(' | ')} |`);
        }
    }
    if (doc.sources?.length) {
        out.push('', '## Sources', ...doc.sources.map(s => `- [${s.title || s.url}](${s.url})`));
    }
    return Buffer.from(out.join('\n') + '\n', 'utf8');
}

function buildText(doc) {
    const out = [doc.title, '='.repeat(Math.min(60, doc.title.length))];
    if (doc.summary) out.push('', doc.summary);
    for (const b of doc.blocks) {
        if (b.type === 'heading') out.push('', b.text.toUpperCase());
        else if (b.type === 'paragraph') out.push('', b.text.replace(/\*\*([^*]+)\*\*/g, '$1'));
        else if (b.type === 'list') out.push('', ...b.items.map(i => `  * ${i.replace(/\*\*([^*]+)\*\*/g, '$1')}`));
        else if (b.type === 'table' && b.columns?.length) {
            out.push('', b.columns.join(' | '));
            for (const r of b.rows || []) out.push(b.columns.map((_, i) => r[i] ?? '').join(' | '));
        }
    }
    return Buffer.from(out.join('\n') + '\n', 'utf8');
}

function buildExportHtml(doc) {
    const inlineHtml = str => htmlEscape(str).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    const body = doc.blocks.map(b => {
        if (b.type === 'heading') {
            const tag = `h${Math.min(3, Math.max(1, b.level || 2))}`;
            return `<${tag}>${inlineHtml(b.text)}</${tag}>`;
        }
        if (b.type === 'paragraph') return `<p>${inlineHtml(b.text)}</p>`;
        if (b.type === 'list') return `<ul>${b.items.map(i => `<li>${inlineHtml(i)}</li>`).join('')}</ul>`;
        if (b.type === 'table' && b.columns?.length) {
            const thead = `<thead><tr>${b.columns.map(c => `<th>${htmlEscape(c)}</th>`).join('')}</tr></thead>`;
            const tbody = `<tbody>${(b.rows || []).map(r => `<tr>${b.columns.map((_, i) => `<td>${inlineHtml(r[i] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody>`;
            return `<table>${thead}${tbody}</table>`;
        }
        return '';
    }).join('\n');

    const sourcesHtml = doc.sources?.length
        ? `<h2>Sources</h2><ul>${doc.sources.map(s => `<li><a href="${htmlEscape(s.url)}">${htmlEscape(s.title || s.url)}</a></li>`).join('')}</ul>`
        : '';

    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${htmlEscape(doc.title)}</title>
<style>
  @page { size: letter; margin: 16mm 18mm; }
  body { font-family: 'Segoe UI', -apple-system, BlinkMacSystemFont, sans-serif; color: #133045; line-height: 1.6; max-width: 780px; margin: 0 auto; padding: 28px 24px; }
  h1 { font-size: 26px; line-height: 1.2; margin: 0 0 8px; color: #133045; }
  .summary { font-size: 14px; color: #527080; margin: 0 0 22px; padding-bottom: 14px; border-bottom: 1px solid #d9e5ec; }
  h2 { font-size: 17px; margin: 22px 0 8px; color: #153cce; }
  h3 { font-size: 15px; margin: 16px 0 6px; color: #24485c; }
  p { margin: 0 0 12px; font-size: 13.5px; }
  ul { margin: 0 0 14px; padding-left: 20px; font-size: 13.5px; }
  li { margin: 4px 0; }
  table { width: 100%; border-collapse: collapse; margin: 16px 0 20px; font-size: 12.5px; page-break-inside: avoid; }
  th, td { border: 1px solid #d5e2e8; padding: 8px 10px; text-align: left; }
  th { background: #eef5f8; font-weight: 600; color: #133045; }
  tr:nth-child(even) td { background: #fafcfd; }
  a { color: #153cce; text-decoration: none; }
</style>
</head>
<body>
  <h1>${htmlEscape(doc.title)}</h1>
  ${doc.summary ? `<p class="summary">${inlineHtml(doc.summary)}</p>` : ''}
  ${body}
  ${sourcesHtml}
</body>
</html>`;
}

async function generateFileBuffer(format, input, { renderPdfBuffer } = {}) {
    const fmt = sanitizeFormat(format);
    const doc = normalizeDocument(input);
    switch (fmt) {
        case 'docx': return { buffer: buildDocx(doc), format: fmt, doc };
        case 'pptx': return { buffer: buildPptx(doc), format: fmt, doc };
        case 'xlsx': return { buffer: buildXlsx(doc), format: fmt, doc };
        case 'csv': return { buffer: buildCsv(doc), format: fmt, doc };
        case 'md': return { buffer: buildMarkdown(doc), format: fmt, doc };
        case 'txt': return { buffer: buildText(doc), format: fmt, doc };
        case 'html': return { buffer: Buffer.from(buildExportHtml(doc), 'utf8'), format: fmt, doc };
        case 'json': return { buffer: Buffer.from(JSON.stringify(doc, null, 2), 'utf8'), format: fmt, doc };
        case 'pdf': {
            if (typeof renderPdfBuffer !== 'function') throw Error('PDF renderer is unavailable in this environment.');
            const html = buildExportHtml(doc);
            const buffer = await renderPdfBuffer(html);
            return { buffer, format: fmt, doc };
        }
        default: throw Error(`Unsupported format: ${fmt}`);
    }
}

async function createStoredFile(dir, args, options = {}) {
    const { filename, format } = sanitizeFilename(args.filename || `${slugifyFilename(args.title)}.pdf`);
    await fs.mkdir(dir, { recursive: true });
    let target = path.join(dir, filename);
    const parsed = path.parse(filename);
    let suffix = 2;
    while (true) {
        try {
            await fs.access(target);
            target = path.join(dir, `${parsed.name}-${suffix}${parsed.ext}`);
            suffix++;
        } catch {
            break;
        }
    }
    const { buffer } = await generateFileBuffer(format, args, options);
    await fs.writeFile(target, buffer, { flag: 'wx', mode: 0o600 });
    const stat = await fs.stat(target);
    return {
        path: target,
        name: path.basename(target),
        format,
        bytes: stat.size,
        verified: true
    };
}

module.exports = {
    SUPPORTED_FORMATS,
    FORMAT_META,
    sanitizeFormat,
    sanitizeFilename,
    slugifyFilename,
    normalizeDocument,
    parseMarkdownBlocks,
    createZip,
    buildDocx,
    buildPptx,
    buildXlsx,
    buildCsv,
    buildMarkdown,
    buildText,
    buildExportHtml,
    generateFileBuffer,
    createStoredFile
};
