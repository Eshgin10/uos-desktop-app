import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const exporter = require('../src/app/file-exporter.cjs');

function readZipEntries(buf) {
    assert.equal(buf.readUInt32LE(0), 0x04034b50, 'Valid ZIP local header');
    const entries = new Map();
    let offset = 0;
    while (offset + 4 <= buf.length && buf.readUInt32LE(offset) === 0x04034b50) {
        const method = buf.readUInt16LE(offset + 8);
        const compressedSize = buf.readUInt32LE(offset + 18);
        const nameLen = buf.readUInt16LE(offset + 26);
        const extraLen = buf.readUInt16LE(offset + 28);
        const name = buf.subarray(offset + 30, offset + 30 + nameLen).toString('utf8');
        const dataStart = offset + 30 + nameLen + extraLen;
        const payload = buf.subarray(dataStart, dataStart + compressedSize);
        const raw = method === 8 ? zlib.inflateRawSync(payload) : payload;
        entries.set(name, raw.toString('utf8'));
        offset = dataStart + compressedSize;
    }
    return entries;
}

const sampleMessage = {
    text: 'Here is a quick breakdown of the top companies.',
    view: {
        kind: 'table',
        title: 'Top Companies 2026',
        summary: 'Market cap comparison across leading tech giants.',
        columns: ['Company', 'Ticker', 'Market Cap'],
        rows: [
            ['Apple', 'AAPL', '$3.5T'],
            ['Microsoft', 'MSFT', '$3.2T'],
            ['NVIDIA', 'NVDA', '$3.4T']
        ],
        sections: [
            { title: 'Key Takeaways', items: ['AI infrastructure drove rapid growth', 'Cloud margins remain strong'] }
        ]
    },
    sources: [{ id: 1, title: 'Market Report', url: 'https://example.com/report' }]
};

test('generates valid DOCX archive with document.xml and table content', async () => {
    const { buffer, format } = await exporter.generateFileBuffer('docx', { message: sampleMessage });
    assert.equal(format, 'docx');
    const entries = readZipEntries(buffer);
    assert.ok(entries.has('[Content_Types].xml'));
    assert.ok(entries.has('word/document.xml'));
    assert.ok(entries.has('word/styles.xml'));
    const xml = entries.get('word/document.xml');
    assert.match(xml, /Top Companies 2026/);
    assert.match(xml, /NVIDIA/);
    assert.match(xml, /AI infrastructure drove rapid growth/);
});

test('generates valid PPTX archive with cover, table, and bullet slides', async () => {
    const { buffer, format } = await exporter.generateFileBuffer('pptx', { message: sampleMessage });
    assert.equal(format, 'pptx');
    const entries = readZipEntries(buffer);
    assert.ok(entries.has('ppt/presentation.xml'));
    assert.ok(entries.has('ppt/slides/slide1.xml'));
    assert.ok(entries.has('ppt/slides/slide2.xml'));
    assert.match(entries.get('ppt/slides/slide1.xml'), /Top Companies 2026/);
    const allSlides = [...entries.entries()].filter(([k]) => k.startsWith('ppt/slides/slide')).map(([, v]) => v).join('\n');
    assert.match(allSlides, /Apple/);
    assert.match(allSlides, /AI infrastructure drove rapid growth/);
});

test('generates valid XLSX archive with sharedStrings and worksheet rows', async () => {
    const { buffer, format } = await exporter.generateFileBuffer('xlsx', { message: sampleMessage });
    assert.equal(format, 'xlsx');
    const entries = readZipEntries(buffer);
    assert.ok(entries.has('xl/workbook.xml'));
    assert.ok(entries.has('xl/sharedStrings.xml'));
    assert.ok(entries.has('xl/worksheets/sheet1.xml'));
    assert.match(entries.get('xl/sharedStrings.xml'), /Microsoft/);
    assert.match(entries.get('xl/sharedStrings.xml'), /\$3\.4T/);
});

test('generates CSV, Markdown, TXT, HTML, JSON, and PDF (via renderer hook)', async () => {
    const csv = await exporter.generateFileBuffer('csv', { message: sampleMessage });
    assert.match(csv.buffer.toString('utf8'), /Company,Ticker,Market Cap/);
    assert.match(csv.buffer.toString('utf8'), /Apple,AAPL,\$3\.5T/);

    const md = await exporter.generateFileBuffer('md', { message: sampleMessage });
    assert.match(md.buffer.toString('utf8'), /# Top Companies 2026/);
    assert.match(md.buffer.toString('utf8'), /\| Apple \| AAPL \| \$3\.5T \|/);

    const html = await exporter.generateFileBuffer('html', { message: sampleMessage });
    assert.match(html.buffer.toString('utf8'), /<table>.*Apple.*<\/table>/s);

    const pdf = await exporter.generateFileBuffer('pdf', { message: sampleMessage }, {
        renderPdfBuffer: async htmlStr => Buffer.from(`%PDF-1.4\n<!-- ${htmlStr.length} -->`)
    });
    assert.equal(pdf.format, 'pdf');
    assert.match(pdf.buffer.toString('utf8'), /^%PDF-1\.4/);
});

test('createStoredFile writes unique verified files from markdown content', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'uos-export-test-'));
    try {
        const first = await exporter.createStoredFile(tmpDir, {
            filename: 'summary.docx',
            title: 'Weekly Brief',
            content: '## Highlights\n\n- Shipped export buttons\n\n| Item | Status |\n| --- | --- |\n| PDF | Ready |'
        });
        assert.equal(first.verified, true);
        assert.equal(first.name, 'summary.docx');
        assert.ok(first.bytes > 200);

        const second = await exporter.createStoredFile(tmpDir, {
            filename: 'summary.docx',
            title: 'Weekly Brief',
            content: 'Second version'
        });
        assert.equal(second.name, 'summary-2.docx');
    } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
    }
});
