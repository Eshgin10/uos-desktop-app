'use strict';

const fs = require('node:fs');
const path = require('node:path');

function cleanString(value, maxLen) {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/[\r\n\t]+/g, ' ').trim();
  return trimmed ? trimmed.slice(0, maxLen) : null;
}

function cleanNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : null;
}

function sanitizeEvent(event) {
  const e = event && typeof event === 'object' ? event : {};
  return {
    ts: cleanString(e.ts, 40) || new Date().toISOString(),
    agent: cleanString(e.agent, 64),
    model: cleanString(e.model, 128),
    route: cleanString(e.route, 64),
    tokensIn: cleanNumber(e.tokensIn),
    tokensOut: cleanNumber(e.tokensOut),
    latencyMs: cleanNumber(e.latencyMs),
    brainTokens: cleanNumber(e.brainTokens),
    brainSearchHit: typeof e.brainSearchHit === 'boolean' ? e.brainSearchHit : null,
    ok: Boolean(e.ok),
    errorCode: cleanString(e.errorCode, 64),
  };
}

function createTelemetry({ filePath, maxBytes = 2 * 1024 * 1024 } = {}) {
  const target = typeof filePath === 'string' && filePath.trim() ? filePath.trim() : null;
  const limitBytes = typeof maxBytes === 'number' && Number.isFinite(maxBytes) && maxBytes > 0
    ? maxBytes
    : 2 * 1024 * 1024;
  let closed = false;
  let dirReady = false;

  function log(event) {
    if (closed || !target) return false;
    try {
      if (!dirReady) {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        dirReady = true;
      }
      try {
        if (fs.statSync(target).size >= limitBytes) {
          const rotated = `${target}.1`;
          try { fs.unlinkSync(rotated); } catch {}
          fs.renameSync(target, rotated);
        }
      } catch {}
      const line = `${JSON.stringify(sanitizeEvent(event))}\n`;
      fs.appendFileSync(target, line, { encoding: 'utf8', mode: 0o600 });
      return true;
    } catch {
      return false;
    }
  }

  function readRecent(limit = 50) {
    if (!target) return [];
    const maxItems = Number.isInteger(limit) && limit > 0 ? limit : 50;
    try {
      const raw = fs.readFileSync(target, 'utf8');
      const lines = raw.split(/\r?\n/).filter(Boolean);
      const out = [];
      for (const line of lines.slice(-maxItems)) {
        try { out.push(JSON.parse(line)); } catch {}
      }
      return out;
    } catch {
      return [];
    }
  }

  function close() {
    closed = true;
  }

  return { log, readRecent, close };
}

module.exports = { createTelemetry };
