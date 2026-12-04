'use strict';

const path = require('path');

const PROFILE_FILENAME_RE = /(?:^|[^a-z0-9])(resume|cv|curriculum|bio|about|profile|portfolio|cover[-_ ]?letter|linkedin)(?:[^a-z0-9]|$)/i;
const DOC_FOLDER_RE = /[\\/](documents|desktop)[\\/]/i;

function pickTopLocalFiles(fileIndex, limit = 3) {
    if (!Array.isArray(fileIndex) || !fileIndex.length) return [];
    const readable = fileIndex.filter(f => f && f.readable && f.path);
    const scored = readable.map((f, idx) => {
        let score = 0;
        if (PROFILE_FILENAME_RE.test(f.name || '')) score += 100;
        if (DOC_FOLDER_RE.test(f.path || '')) score += 25;
        // File index is already sorted newest-first; give gentle recency boost
        score += Math.max(0, 20 - idx * 0.5);
        return { item: f, score };
    });
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit).map(s => s.item);
}

function summarizeFileLandscape(fileIndex) {
    if (!Array.isArray(fileIndex) || !fileIndex.length) return '';
    const extCounts = new Map();
    for (const f of fileIndex.slice(0, 500)) {
        const ext = path.extname(f.name || '').toLowerCase().replace(/^\./, '');
        if (!ext) continue;
        extCounts.set(ext, (extCounts.get(ext) || 0) + 1);
    }
    const topExts = [...extCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([ext, count]) => `.${ext} (${count})`);
    return topExts.length ? `Common file types (${fileIndex.length} indexed): ${topExts.join(', ')}` : '';
}

async function gatherLocalSignals(store) {
    if (!store?.data?.roots?.length) return { landscape: '', snippets: [] };
    if (!store.fileIndex.length) {
        try { await store.scanFiles(); } catch { return { landscape: '', snippets: [] }; }
    }
    const landscape = summarizeFileLandscape(store.fileIndex);
    const topFiles = pickTopLocalFiles(store.fileIndex, 3);
    const snippets = [];
    for (const item of topFiles) {
        try {
            const meta = await store.getSnippetMeta(item, 900);
            const text = String(meta?.text || '').replace(/\s+/g, ' ').trim().slice(0, 900);
            if (text) snippets.push({ name: item.name, text });
        } catch {
            // Skip unreadable file without failing the scan
        }
    }
    return { landscape, snippets };
}

async function gatherGmailSignals({ gmailStatus, listMessages }) {
    if (!gmailStatus?.connected || typeof listMessages !== 'function') {
        return { email: gmailStatus?.email || '', messages: [] };
    }
    const email = String(gmailStatus.email || '').trim();
    try {
        const res = await listMessages({ query: '', maxResults: 8 });
        const rawList = Array.isArray(res?.messages) ? res.messages : [];
        const messages = rawList.slice(0, 8).map(m => ({
            from: String(m.from || '').replace(/\s+/g, ' ').trim().slice(0, 80),
            subject: String(m.subject || '').replace(/\s+/g, ' ').trim().slice(0, 120),
            snippet: String(m.snippet || '').replace(/\s+/g, ' ').trim().slice(0, 140)
        })).filter(m => m.subject || m.from);
        return { email, messages };
    } catch {
        return { email, messages: [] };
    }
}

function buildDeterministicAboutUser(local, mail) {
    const parts = [];
    if (mail.email) parts.push(`Primary email is ${mail.email}.`);
    if (local.snippets.length) {
        const names = local.snippets.map(s => s.name).join(', ');
        parts.push(`Key recent documents include ${names}.`);
    } else if (local.landscape) {
        parts.push(local.landscape + '.');
    }
    if (mail.messages.length) {
        const subjects = mail.messages.slice(0, 3).map(m => `"${m.subject}"`).filter(Boolean).join(', ');
        if (subjects) parts.push(`Recent inbox topics include ${subjects}.`);
    }
    return parts.join(' ').trim().slice(0, 380);
}

async function synthesizeAboutUserWithModel(local, mail, { fetchImpl, apiKey, model = 'nvidia/nemotron-3.5-bolt-e4b' }) {
    if (typeof fetchImpl !== 'function' || !apiKey) return '';
    const sections = [];
    if (mail.email) sections.push(`User email: ${mail.email}`);
    if (local.landscape) sections.push(local.landscape);
    if (local.snippets.length) {
        sections.push('Top local file excerpts:\n' + local.snippets.map(s => `- ${s.name}: ${s.text}`).join('\n'));
    }
    if (mail.messages.length) {
        sections.push('Recent inbox headers:\n' + mail.messages.map(m => `- From: ${m.from} | Subject: ${m.subject} | ${m.snippet}`).join('\n'));
    }
    const contextBlob = sections.join('\n\n').slice(0, 2800);
    if (!contextBlob) return '';

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 18000);
    try {
        const resp = await fetchImpl('https://integrate.api.nvidia.com/v1/chat/completions', {
            method: 'POST',
            signal: controller.signal,
            headers: {
                'content-type': 'application/json',
                'authorization': `Bearer ${apiKey}`
            },
            body: JSON.stringify({
                model,
                max_tokens: 140,
                temperature: 0.2,
                messages: [
                    {
                        role: 'system',
                        content: 'Write a concise 2-3 sentence "About User" memory summary based ONLY on the provided signals (name/role if clear, main work or interests, key tools/topics). Be factual, neutral, and under 65 words. Do not include raw file paths, passwords, or speculation.'
                    },
                    { role: 'user', content: contextBlob }
                ]
            })
        });
        if (!resp.ok) return '';
        const data = await resp.json();
        const text = String(data?.choices?.[0]?.message?.content || '').replace(/\s+/g, ' ').trim();
        return text.slice(0, 420);
    } catch {
        return '';
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Perform a fast, low-token scan of top local files and recent Gmail headers
 * and store an initial `about_user` summary in UOS Brain Layer A.
 */
async function buildInitialAboutUser({
    store,
    brain,
    userId = 'default',
    gmailStatus = null,
    listMessages = null,
    fetchImpl = null,
    apiKey = '',
    model = 'nvidia/nemotron-3.5-bolt-e4b',
    force = false
} = {}) {
    if (!store || !brain) return { skipped: true, reason: 'missing_dependencies' };
    const state = store.data.settings.initialProfile || {};
    const hasRoots = Array.isArray(store.data.roots) && store.data.roots.length > 0;
    const hasGmail = !!gmailStatus?.connected;

    const needFiles = hasRoots && (force || !state.filesAt);
    const needGmail = hasGmail && (force || !state.gmailAt);
    if (!needFiles && !needGmail) {
        return { skipped: true, reason: 'already_built' };
    }

    const local = hasRoots ? await gatherLocalSignals(store) : { landscape: '', snippets: [] };
    const mail = hasGmail ? await gatherGmailSignals({ gmailStatus, listMessages }) : { email: '', messages: [] };

    if (!local.snippets.length && !local.landscape && !mail.messages.length && !mail.email) {
        return { skipped: true, reason: 'no_signals' };
    }

    let aboutText = await synthesizeAboutUserWithModel(local, mail, { fetchImpl, apiKey, model });
    let method = 'model';
    if (!aboutText) {
        aboutText = buildDeterministicAboutUser(local, mail);
        method = 'deterministic';
    }
    if (!aboutText) return { skipped: true, reason: 'empty_summary' };

    if (mail.email) {
        try {
            brain.setFact(userId, {
                key: 'email',
                value: mail.email,
                source: 'initial_scan',
                confidence: 0.95,
                overwrite: true
            });
        } catch {}
    }

    brain.setFact(userId, {
        key: 'about_user',
        value: aboutText,
        source: 'initial_scan',
        confidence: method === 'model' ? 0.85 : 0.7,
        overwrite: true
    });

    const now = new Date().toISOString();
    store.data.settings.initialProfile = {
        filesAt: hasRoots ? (state.filesAt || now) : state.filesAt || null,
        gmailAt: hasGmail ? (state.gmailAt || now) : state.gmailAt || null,
        updatedAt: now,
        method
    };
    await store.persist();

    return {
        ok: true,
        method,
        aboutUser: aboutText,
        filesChecked: local.snippets.length,
        emailsChecked: mail.messages.length
    };
}

module.exports = {
    pickTopLocalFiles,
    summarizeFileLandscape,
    gatherLocalSignals,
    gatherGmailSignals,
    buildDeterministicAboutUser,
    buildInitialAboutUser
};
