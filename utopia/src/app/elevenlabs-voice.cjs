'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_VOICE_ID = 'JBFqnCBsd6RMkjVDRZzb'; // George (pre-made voice, works on all plans)
const TTS_MODELS = ['eleven_flash_v2_5', 'eleven_multilingual_v2', 'eleven_v4'];
const STT_MODELS = ['scribe_v2', 'scribe_v1'];

const EXT_BY_TYPE = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mp4': 'mp4',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
};

function loadProjectEnv(envPath) {
  if (!envPath || !fs.existsSync(envPath)) return false;
  if (typeof process.loadEnvFile === 'function') {
    try {
      process.loadEnvFile(envPath);
      return true;
    } catch {
      // fall through to manual parse
    }
  }
  try {
    const raw = fs.readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || process.env[key]) continue;
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      process.env[key] = val;
    }
    return true;
  } catch {
    return false;
  }
}

function createElevenLabsVoice({ envPath, fetchImpl = fetch } = {}) {
  const resolvedEnv = envPath || path.resolve(__dirname, '..', '..', '.env');
  loadProjectEnv(resolvedEnv);

  return {
    isConfigured() {
      return Boolean(process.env.ELEVENLABS_API_KEY);
    },
    async speak(text) {
      const apiKey = process.env.ELEVENLABS_API_KEY;
      if (!apiKey) throw new Error('ElevenLabs API key is not configured.');
      const clean = String(text || '').trim().slice(0, 1600);
      if (!clean) throw new Error('Text is empty.');

      const voiceId = process.env.ELEVENLABS_VOICE_ID || DEFAULT_VOICE_ID;
      const models = process.env.ELEVENLABS_TTS_MODEL
        ? [process.env.ELEVENLABS_TTS_MODEL, ...TTS_MODELS.filter(m => m !== process.env.ELEVENLABS_TTS_MODEL)]
        : TTS_MODELS;

      let lastErr;
      for (const modelId of models) {
        try {
          const r = await fetchImpl(
            `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`,
            {
              method: 'POST',
              headers: {
                'xi-api-key': apiKey,
                'content-type': 'application/json',
                accept: 'audio/mpeg',
              },
              body: JSON.stringify({ text: clean, model_id: modelId }),
              signal: AbortSignal.timeout(15000),
            }
          );
          if (!r.ok) {
            const errText = await r.text().catch(() => '');
            const err = new Error(`ElevenLabs TTS failed (${r.status}): ${errText.slice(0, 140)}`);
            lastErr = err;
            if (r.status === 400 || r.status === 404 || r.status === 422) continue;
            break;
          }
          const bytes = Buffer.from(await r.arrayBuffer());
          if (!bytes.length) throw new Error('Empty audio returned.');
          return { audio: bytes.toString('base64'), contentType: 'audio/mpeg' };
        } catch (err) {
          lastErr = err;
          if (err?.name === 'TimeoutError' || err?.name === 'AbortError') break;
        }
      }
      throw lastErr || new Error('Voice generation failed.');
    },
    async transcribe(audioBase64, contentType) {
      const apiKey = process.env.ELEVENLABS_API_KEY;
      if (!apiKey) throw new Error('ElevenLabs API key is not configured.');
      const mime = EXT_BY_TYPE[contentType] ? contentType : 'audio/wav';
      const ext = EXT_BY_TYPE[mime] || 'wav';
      const bytes = Buffer.from(String(audioBase64 || ''), 'base64');
      if (!bytes.length || bytes.length > 3000000) throw new Error('Audio is empty or too large.');

      const models = process.env.ELEVENLABS_STT_MODEL
        ? [process.env.ELEVENLABS_STT_MODEL, ...STT_MODELS.filter(m => m !== process.env.ELEVENLABS_STT_MODEL)]
        : STT_MODELS;

      let lastErr;
      for (const modelId of models) {
        try {
          const fd = new FormData();
          fd.append('file', new Blob([bytes], { type: mime }), `speech.${ext}`);
          fd.append('model_id', modelId);
          const r = await fetchImpl('https://api.elevenlabs.io/v1/speech-to-text', {
            method: 'POST',
            headers: { 'xi-api-key': apiKey },
            body: fd,
            signal: AbortSignal.timeout(12000),
          });
          if (!r.ok) {
            const errText = await r.text().catch(() => '');
            const err = new Error(`ElevenLabs STT failed (${r.status}): ${errText.slice(0, 140)}`);
            lastErr = err;
            if (r.status === 400 || r.status === 404 || r.status === 422) continue;
            break;
          }
          const data = await r.json();
          const transcript = String(data?.text || '')
            .replace(/\s*[\[(](?:outro|intro|music|jingle|applause|laughter|silence|noise|background\s+noise|sigh|cough|static|inaudible)[^\])]*[\])]/gi, '')
            .replace(/\s{2,}/g, ' ')
            .trim();
          return { text: transcript.slice(0, 8000) };
        } catch (err) {
          lastErr = err;
          if (err?.name === 'TimeoutError' || err?.name === 'AbortError') break;
        }
      }
      throw lastErr || new Error('Speech transcription failed.');
    },
  };
}

module.exports = {
  createElevenLabsVoice,
  loadProjectEnv,
  DEFAULT_VOICE_ID,
};
