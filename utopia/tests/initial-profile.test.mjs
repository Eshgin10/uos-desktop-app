import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createBrain } = require('../src/app/brain/index.cjs');
const { pickTopLocalFiles, buildInitialAboutUser } = require('../src/app/initial-profile.cjs');

test('pickTopLocalFiles prioritizes resume/profile files and caps count at 3', () => {
    const files = [
        { path: 'C:\\Users\\Test\\Downloads\\invoice.pdf', name: 'invoice.pdf', readable: true },
        { path: 'C:\\Users\\Test\\Documents\\notes.txt', name: 'notes.txt', readable: true },
        { path: 'C:\\Users\\Test\\Documents\\Eshgin_Resume.pdf', name: 'Eshgin_Resume.pdf', readable: true },
        { path: 'C:\\Users\\Test\\Downloads\\image.png', name: 'image.png', readable: false },
        { path: 'C:\\Users\\Test\\Desktop\\project-plan.md', name: 'project-plan.md', readable: true }
    ];
    const picked = pickTopLocalFiles(files, 3);
    assert.equal(picked.length, 3);
    assert.equal(picked[0].name, 'Eshgin_Resume.pdf');
});

test('buildInitialAboutUser scans at most 3 files and 8 email headers, writes about_user into Brain, and skips repeat runs', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'uos-init-profile-'));
    const brain = createBrain({ dbPath: path.join(tmpDir, 'brain.sqlite') });
    let snippetCalls = 0;
    let mailListArgs = null;
    let persisted = 0;

    const store = {
        data: { roots: ['C:\\Users\\Test\\Documents'], settings: {} },
        fileIndex: [
            { path: 'C:\\Users\\Test\\Documents\\CV_2026.pdf', name: 'CV_2026.pdf', readable: true },
            { path: 'C:\\Users\\Test\\Documents\\roadmap.md', name: 'roadmap.md', readable: true },
            { path: 'C:\\Users\\Test\\Documents\\notes.txt', name: 'notes.txt', readable: true },
            { path: 'C:\\Users\\Test\\Documents\\extra.txt', name: 'extra.txt', readable: true }
        ],
        async getSnippetMeta(item, maxChars) {
            snippetCalls++;
            assert.ok(maxChars <= 900);
            return { text: `Sample excerpt from ${item.name}`, complete: true };
        },
        async persist() {
            persisted++;
        }
    };

    try {
        const res = await buildInitialAboutUser({
            store,
            brain,
            userId: 'u1',
            gmailStatus: { connected: true, email: 'alex@example.com' },
            listMessages: async args => {
                mailListArgs = args;
                return {
                    messages: [
                        { from: 'team@company.com', subject: 'Q4 Product Launch', snippet: 'Syncing on the desktop release.' },
                        { from: 'flights@airline.com', subject: 'Flight Confirmation', snippet: 'Berlin next Tuesday.' }
                    ]
                };
            },
            fetchImpl: async () => ({
                ok: true,
                json: async () => ({
                    choices: [{ message: { content: 'Alex works on product launches and software roadmaps, and has an upcoming trip to Berlin.' } }]
                })
            }),
            apiKey: 'test-key'
        });

        assert.equal(res.ok, true);
        assert.equal(res.method, 'model');
        assert.equal(snippetCalls, 3);
        assert.equal(mailListArgs.maxResults, 8);
        assert.equal(persisted, 1);

        const ctx = brain.buildBrainContext('u1', 'hello');
        assert.match(ctx.context, /about_user/);
        assert.match(ctx.context, /Alex works on product launches/);
        assert.match(ctx.context, /alex@example\.com/);

        // Subsequent run without new sources should skip immediately
        const second = await buildInitialAboutUser({
            store,
            brain,
            userId: 'u1',
            gmailStatus: { connected: true, email: 'alex@example.com' }
        });
        assert.equal(second.skipped, true);
        assert.equal(second.reason, 'already_built');
    } finally {
        brain.close();
        await fs.rm(tmpDir, { recursive: true, force: true });
    }
});
