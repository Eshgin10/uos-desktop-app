import test from 'node:test';
import assert from 'node:assert/strict';
import {desktopGateway, resolveGatewayModel, bytesToBase64} from '../src/managed-gateway.mjs';
import worker from '../src/worker.mjs';

const makeGatewayReq = (route, data, headers = {}) =>
  new Request(`https://utopia.example/api/desktop/${route}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'oai-authenticated-user-id': 'owner',
      ...headers,
    },
    body: JSON.stringify(data),
  });

const mockChatResponse = () =>
  Response.json({
    choices: [{message: {content: 'ok'}, finish_reason: 'stop'}],
    usage: {prompt_tokens: 5, completion_tokens: 2},
  });

test('managed-gateway clamps arbitrary models to default allowlisted model', async () => {
  const env = {NVIDIA_API_KEY: 'nv-default'};
  const sent = [];
  const fetchImpl = async (url, options) => {
    sent.push({url, headers: options.headers, body: JSON.parse(options.body)});
    return mockChatResponse();
  };

  for (const badModel of ['openai/gpt-4o', 'arbitrary-expensive-model', '', undefined]) {
    const res = await desktopGateway(
      makeGatewayReq('messages', {
        model: badModel,
        max_tokens: 128,
        messages: [{role: 'user', content: 'hi'}],
      }),
      env,
      {fetchImpl},
    );
    assert.equal(res.status, 200);
    assert.equal(sent.at(-1).url, 'https://integrate.api.nvidia.com/v1/chat/completions');
    assert.equal(sent.at(-1).body.model, 'nvidia/nemotron-3.5-bolt-e4b');
    assert.equal(sent.at(-1).headers.authorization, 'Bearer nv-default');
  }
});

test('managed-gateway routes per-model NVIDIA API keys matching device-service and fallback', async () => {
  const serviceEnv = {
    NVIDIA_API_KEY: 'nv-fallback',
    'NEMOTRON3.5_LIGHTNING_API_KEY': 'nv-lightning',
    MISTRAL4LARGE_API_KEY: 'nv-mistral-large',
  };
  const aliasEnv = {
    NVIDIA_API_KEY: 'nv-fallback',
    NVIDIA_ROUTER_KEY: 'nv-router',
    NVIDIA_FAST_KEY: 'nv-fast',
    NVIDIA_DEEP_KEY: 'nv-deep',
  };

  assert.deepEqual(resolveGatewayModel('mistralai/mistral-large-4-1t-a52b', serviceEnv), {
    model: 'mistralai/mistral-large-4-1t-a52b',
    key: 'nv-mistral-large',
  });
  assert.deepEqual(resolveGatewayModel('nvidia/nemotron-3.5-lightning-30b-a3b', serviceEnv), {
    model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    key: 'nv-lightning',
  });
  assert.deepEqual(resolveGatewayModel('nvidia/nemotron-3.5-bolt-e4b', serviceEnv), {
    model: 'nvidia/nemotron-3.5-bolt-e4b',
    key: 'nv-fallback',
  });

  assert.deepEqual(resolveGatewayModel('mistralai/mistral-large-4-1t-a52b', aliasEnv), {
    model: 'mistralai/mistral-large-4-1t-a52b',
    key: 'nv-deep',
  });
  assert.deepEqual(resolveGatewayModel('nvidia/nemotron-3.5-lightning-30b-a3b', aliasEnv), {
    model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    key: 'nv-fast',
  });
  assert.deepEqual(resolveGatewayModel('unknown/model', aliasEnv), {
    model: 'nvidia/nemotron-3.5-bolt-e4b',
    key: 'nv-router',
  });

  const sent = [];
  const fetchImpl = async (url, options) => {
    sent.push({headers: options.headers, body: JSON.parse(options.body)});
    return mockChatResponse();
  };

  const r1 = await desktopGateway(
    makeGatewayReq('messages', {
      model: 'mistralai/mistral-large-4-1t-a52b',
      max_tokens: 200,
      messages: [{role: 'user', content: 'deep'}],
    }),
    serviceEnv,
    {fetchImpl},
  );
  assert.equal(r1.status, 200);
  assert.equal(sent[0].body.model, 'mistralai/mistral-large-4-1t-a52b');
  assert.equal(sent[0].headers.authorization, 'Bearer nv-mistral-large');

  const r2 = await desktopGateway(
    makeGatewayReq('messages', {
      model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
      max_tokens: 200,
      messages: [{role: 'user', content: 'fast'}],
    }),
    serviceEnv,
    {fetchImpl},
  );
  assert.equal(r2.status, 200);
  assert.equal(sent[1].body.model, 'nvidia/nemotron-3.5-lightning-30b-a3b');
  assert.equal(sent[1].headers.authorization, 'Bearer nv-lightning');

  const statusRes = await desktopGateway(
    new Request('https://utopia.example/api/desktop/status', {
      headers: {'oai-authenticated-user-id': 'owner'},
    }),
    {MISTRAL4LARGE_API_KEY: 'nv-mistral-large', EXA_API_KEY: 'exa-key'},
  );
  assert.equal(statusRes.status, 200);
  assert.deepEqual(await statusRes.json(), {connected: true});
});

test('chunked base64 encoding handles >100KB audio buffers accurately in gateway and worker', async () => {
  const size = 150000;
  const audioBytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) audioBytes[i] = (i * 31 + 17) & 0xff;
  const expected = Buffer.from(audioBytes).toString('base64');

  assert.equal(bytesToBase64(new Uint8Array(0)), '');
  assert.equal(bytesToBase64(audioBytes), expected);

  const voiceEnv = {ELEVENLABS_API_KEY: 'el-key', ELEVENLABS_VOICE_ID: 'voice-1'};
  const gatewayRes = await desktopGateway(
    makeGatewayReq('voice', {text: 'Hello large audio buffer'}),
    voiceEnv,
    {fetchImpl: async () => new Response(audioBytes, {status: 200, headers: {'content-type': 'audio/mpeg'}})},
  );
  assert.equal(gatewayRes.status, 200);
  const gatewayJson = await gatewayRes.json();
  assert.equal(gatewayJson.contentType, 'audio/mpeg');
  assert.equal(gatewayJson.audio, expected);

  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(audioBytes, {status: 200, headers: {'content-type': 'audio/mpeg'}});
  try {
    const workerReq = new Request('https://utopia.example/api/voice', {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({text: 'Hello worker voice buffer'}),
    });
    const workerRes = await worker.fetch(workerReq, voiceEnv);
    assert.equal(workerRes.status, 200);
    const workerJson = await workerRes.json();
    assert.equal(workerJson.contentType, 'audio/mpeg');
    assert.equal(workerJson.audio, expected);
  } finally {
    globalThis.fetch = origFetch;
  }
});
