const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const CLIENT_ID_RE = /^[\w.-]{10,200}\.apps\.googleusercontent\.com$/;
const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const SCOPES = 'https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/gmail.send';

function base64url(buf) {
  return Buffer.from(buf).toString('base64url');
}

function decodeBase64Url(str) {
  if (typeof str !== 'string' || !str) return '';
  try {
    return Buffer.from(str.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  } catch {
    return '';
  }
}

function stripHtml(html) {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractBody(payload) {
  if (!payload || typeof payload !== 'object') return '';
  if (payload.mimeType === 'text/plain' && payload.body?.data) {
    return decodeBase64Url(payload.body.data).trim();
  }
  const parts = Array.isArray(payload.parts) ? payload.parts : [];
  for (const part of parts) {
    if (part.mimeType === 'text/plain' && part.body?.data) {
      return decodeBase64Url(part.body.data).trim();
    }
    if (Array.isArray(part.parts)) {
      const nested = extractBody(part);
      if (nested) return nested;
    }
  }
  if (payload.mimeType === 'text/html' && payload.body?.data) {
    return stripHtml(decodeBase64Url(payload.body.data));
  }
  for (const part of parts) {
    if (part.mimeType === 'text/html' && part.body?.data) {
      return stripHtml(decodeBase64Url(part.body.data));
    }
  }
  return payload.body?.data ? decodeBase64Url(payload.body.data).trim() : '';
}

function headerValue(headers, name) {
  const lower = name.toLowerCase();
  const match = (Array.isArray(headers) ? headers : []).find(
    h => String(h?.name || '').toLowerCase() === lower,
  );
  return String(match?.value || '');
}

function sanitizeHeader(val) {
  return String(val || '').replace(/[\r\n]+/g, ' ').trim();
}

function buildRawReply({ to, subject, body, inReplyTo = '', references = '' }) {
  const cleanTo = sanitizeHeader(to);
  if (!cleanTo) throw Error('Recipient email address is required.');
  const rawSubj = sanitizeHeader(subject || 'Re:');
  const cleanSubj = /^re:/i.test(rawSubj) ? rawSubj : `Re: ${rawSubj}`;
  const lines = [
    `To: ${cleanTo}`,
    `Subject: ${cleanSubj}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
  ];
  if (inReplyTo) {
    const cleanRef = sanitizeHeader(inReplyTo);
    lines.push(`In-Reply-To: ${cleanRef}`);
    lines.push(`References: ${sanitizeHeader(references || cleanRef)}`);
  }
  lines.push('', String(body || '').trim());
  return base64url(Buffer.from(lines.join('\r\n'), 'utf8'));
}

class GmailClient {
  constructor({
    dir,
    fetchImpl = fetch,
    secure = () => false,
    encrypt = s => Buffer.from(s, 'utf8'),
    decrypt = b => b.toString('utf8'),
    openExternal = async () => {},
  }) {
    this.dir = dir;
    this.file = path.join(dir, 'gmail.encrypted');
    this.fetch = fetchImpl;
    this.secure = secure;
    this.encrypt = encrypt;
    this.decrypt = decrypt;
    this.openExternal = openExternal;
    this.state = {
      clientId: '',
      accessToken: '',
      refreshToken: '',
      expiresAt: 0,
      email: '',
    };
  }

  async init() {
    try {
      const raw = await fs.readFile(this.file);
      const data = JSON.parse(this.decrypt(raw));
      if (data && typeof data === 'object') {
        Object.assign(this.state, {
          clientId: typeof data.clientId === 'string' ? data.clientId : '',
          accessToken: typeof data.accessToken === 'string' ? data.accessToken : '',
          refreshToken: typeof data.refreshToken === 'string' ? data.refreshToken : '',
          expiresAt: Number(data.expiresAt) || 0,
          email: typeof data.email === 'string' ? data.email : '',
        });
      }
    } catch {}
    return this;
  }

  async persist() {
    if (!this.secure()) {
      throw Error('Windows secure credential storage is unavailable.');
    }
    await fs.mkdir(this.dir, { recursive: true });
    const encrypted = this.encrypt(JSON.stringify(this.state));
    await fs.writeFile(this.file, encrypted, { mode: 0o600 });
  }

  status() {
    return {
      connected: !!this.state.refreshToken,
      hasClientId: !!this.state.clientId,
      email: this.state.email || '',
    };
  }

  async setClientId(id) {
    const clean = String(id || '').trim();
    if (!CLIENT_ID_RE.test(clean)) {
      throw Error('Enter a valid Google OAuth Desktop Client ID (ends with .apps.googleusercontent.com).');
    }
    this.state.clientId = clean;
    await this.persist();
    return this.status();
  }

  async connect() {
    if (!this.state.clientId) {
      throw Error('Save your Google OAuth Client ID first.');
    }
    if (!this.secure()) {
      throw Error('Windows secure credential storage is unavailable.');
    }

    const codeVerifier = base64url(crypto.randomBytes(32));
    const codeChallenge = base64url(crypto.createHash('sha256').update(codeVerifier).digest());
    const oauthState = base64url(crypto.randomBytes(16));

    const code = await new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { server.close(); } catch {}
        reject(Error('Google sign-in timed out. Please try again.'));
      }, 180000);

      const server = http.createServer((req, res) => {
        try {
          const url = new URL(req.url, 'http://127.0.0.1');
          if (url.pathname !== '/callback') {
            res.writeHead(404).end('Not found');
            return;
          }
          const err = url.searchParams.get('error');
          const returnedState = url.searchParams.get('state');
          const authCode = url.searchParams.get('code');
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          res.end('<html><body style="font-family:sans-serif;padding:40px;text-align:center"><h2>Utopia</h2><p>You can close this tab and return to UOS.</p></body></html>');

          if (settled) return;
          settled = true;
          clearTimeout(timer);
          server.close();
          if (err) reject(Error('Google sign-in was cancelled or denied.'));
          else if (returnedState !== oauthState || !authCode) reject(Error('Invalid Google sign-in response.'));
          else resolve(authCode);
        } catch (e) {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            try { server.close(); } catch {}
            reject(e);
          }
        }
      });

      server.listen(0, '127.0.0.1', () => {
        const { port } = server.address();
        const redirectUri = `http://127.0.0.1:${port}/callback`;
        this._lastRedirectUri = redirectUri;
        const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
        authUrl.searchParams.set('client_id', this.state.clientId);
        authUrl.searchParams.set('redirect_uri', redirectUri);
        authUrl.searchParams.set('response_type', 'code');
        authUrl.searchParams.set('scope', SCOPES);
        authUrl.searchParams.set('access_type', 'offline');
        authUrl.searchParams.set('prompt', 'consent');
        authUrl.searchParams.set('code_challenge', codeChallenge);
        authUrl.searchParams.set('code_challenge_method', 'S256');
        authUrl.searchParams.set('state', oauthState);
        Promise.resolve(this.openExternal(authUrl.href)).catch(err => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            try { server.close(); } catch {}
            reject(err);
          }
        });
      });
    });

    const tokenRes = await this.fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: this.state.clientId,
        code,
        code_verifier: codeVerifier,
        grant_type: 'authorization_code',
        redirect_uri: this._lastRedirectUri,
      }),
    });
    const tokens = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok || !tokens.access_token) {
      throw Error(tokens.error_description || 'Could not complete Gmail sign-in.');
    }
    this.state.accessToken = tokens.access_token;
    if (tokens.refresh_token) this.state.refreshToken = tokens.refresh_token;
    this.state.expiresAt = Date.now() + (Number(tokens.expires_in) || 3600) * 1000;

    const profRes = await this.fetch(`${GMAIL_API}/profile`, {
      headers: { authorization: `Bearer ${this.state.accessToken}` },
    });
    const prof = await profRes.json().catch(() => ({}));
    if (prof.emailAddress) this.state.email = prof.emailAddress;

    await this.persist();
    return this.status();
  }

  async disconnect() {
    const token = this.state.refreshToken || this.state.accessToken;
    if (token) {
      this.fetch('https://oauth2.googleapis.com/revoke', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token }),
      }).catch(() => {});
    }
    this.state = {
      clientId: this.state.clientId || '',
      accessToken: '',
      refreshToken: '',
      expiresAt: 0,
      email: '',
    };
    await this.persist().catch(async () => {
      await fs.rm(this.file, { force: true }).catch(() => {});
    });
    return this.status();
  }

  async ensureAccessToken() {
    if (!this.state.refreshToken && !this.state.accessToken) {
      throw Error('Gmail is not connected yet. Open Your space → Connect Gmail to sign in.');
    }
    if (this.state.accessToken && Date.now() < this.state.expiresAt - 60000) {
      return this.state.accessToken;
    }
    if (!this.state.refreshToken || !this.state.clientId) {
      throw Error('Gmail session expired. Reconnect Gmail in Your space.');
    }
    const r = await this.fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: this.state.clientId,
        refresh_token: this.state.refreshToken,
        grant_type: 'refresh_token',
      }),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data.access_token) {
      throw Error('Gmail access expired. Please sign in again in Your space.');
    }
    this.state.accessToken = data.access_token;
    this.state.expiresAt = Date.now() + (Number(data.expires_in) || 3600) * 1000;
    await this.persist().catch(() => {});
    return this.state.accessToken;
  }

  async gmailJson(urlPath, options = {}) {
    const token = await this.ensureAccessToken();
    const r = await this.fetch(`${GMAIL_API}${urlPath}`, {
      ...options,
      headers: {
        authorization: `Bearer ${token}`,
        ...(options.headers || {}),
      },
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      throw Error(data?.error?.message || `Gmail request failed (${r.status}).`);
    }
    return data;
  }

  formatMessage(msg) {
    const headers = msg?.payload?.headers || [];
    const body = extractBody(msg?.payload) || String(msg?.snippet || '');
    return {
      id: msg.id,
      threadId: msg.threadId,
      from: headerValue(headers, 'From'),
      to: headerValue(headers, 'To'),
      subject: headerValue(headers, 'Subject') || '(No subject)',
      date: headerValue(headers, 'Date'),
      messageId: headerValue(headers, 'Message-ID'),
      snippet: String(msg.snippet || ''),
      body: body.slice(0, 6000),
    };
  }

  async listMessages({ query = 'newer_than:1d in:inbox', maxResults = 20 } = {}) {
    const q = String(query || 'newer_than:1d in:inbox').trim().slice(0, 200);
    const max = Math.max(1, Math.min(25, Number(maxResults) || 20));
    const list = await this.gmailJson(
      `/messages?q=${encodeURIComponent(q)}&maxResults=${max}`,
    );
    const refs = Array.isArray(list.messages) ? list.messages.slice(0, 15) : [];
    const messages = await Promise.all(
      refs.map(async ref => {
        const msg = await this.gmailJson(`/messages/${encodeURIComponent(ref.id)}?format=full`);
        return this.formatMessage(msg);
      }),
    );
    return { count: messages.length, query: q, messages };
  }

  async getMessage(id) {
    const cleanId = String(id || '').trim();
    if (!cleanId) throw Error('Message ID is required.');
    const msg = await this.gmailJson(`/messages/${encodeURIComponent(cleanId)}?format=full`);
    return this.formatMessage(msg);
  }

  async sendReply({ threadId, to, subject, body, inReplyTo = '' }) {
    const raw = buildRawReply({ to, subject, body, inReplyTo });
    const sent = await this.gmailJson('/messages/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        raw,
        ...(threadId ? { threadId: String(threadId) } : {}),
      }),
    });
    return {
      ok: true,
      verified: true,
      id: sent.id,
      threadId: sent.threadId || threadId || '',
      to: sanitizeHeader(to),
      subject: sanitizeHeader(subject),
      body: String(body || '').trim(),
      sentAt: new Date().toISOString(),
    };
  }
}

module.exports = { GmailClient, buildRawReply, extractBody, stripHtml };
