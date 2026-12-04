import test from 'node:test';
import assert from 'node:assert/strict';
import '../src/app/presentation.js';

const { parse, resolve } = globalThis.UtopiaPresentation;

test('presentation preserves updateMode="patch" for table extensions', () => {
    const raw = JSON.stringify({
        answer: 'I added 3 more companies to the table.',
        view: {
            kind: 'table',
            updateMode: 'patch',
            title: 'Top 8 Companies',
            summary: 'Ranked by market cap.',
            columns: ['Rank', 'Company', 'Market Cap'],
            rows: [
                ['1', 'Apple', '$3.5T'],
                ['2', 'NVIDIA', '$3.4T'],
                ['3', 'Microsoft', '$3.2T'],
                ['4', 'Alphabet', '$2.3T'],
                ['5', 'Amazon', '$2.2T'],
                ['6', 'Meta', '$1.5T'],
                ['7', 'Saudi Aramco', '$1.8T'],
                ['8', 'TSMC', '$1.0T']
            ],
            followups: ['Export as Excel']
        }
    });
    const parsed = parse(raw);
    assert.equal(parsed.view.updateMode, 'patch');
    assert.equal(parsed.view.rows.length, 8);
    const resolved = resolve(parsed.view);
    assert.equal(resolved.updateMode, 'patch');
});

test('presentation omits updateMode when replace or invalid', () => {
    const raw = JSON.stringify({
        answer: 'Here are the findings.',
        view: {
            kind: 'overview',
            updateMode: 'invalid_mode',
            title: 'Overview',
            summary: 'Short summary.',
            sections: [{ title: 'Details', items: [{ label: 'Point 1', detail: 'Fact' }] }],
            followups: []
        }
    });
    const parsed = parse(raw);
    assert.equal(parsed.view.updateMode, undefined);
});
