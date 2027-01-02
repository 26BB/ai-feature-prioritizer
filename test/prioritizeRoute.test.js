import { test } from 'node:test';
import assert from 'node:assert/strict';
import { POST } from '../app/api/prioritize/route.js';

test('POST /api/prioritize handles malformed JSON request gracefully', async () => {
  const req = new Request('http://localhost/api/prioritize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-real-ip': '10.0.0.1' },
    body: 'invalid-json-{',
  });

  const res = await POST(req);
  assert.strictEqual(res.status, 400);
  const data = await res.json();
  assert.strictEqual(data.error, 'Invalid JSON request payload');
});

test('POST /api/prioritize handles null or non-object JSON payload gracefully', async () => {
  const req = new Request('http://localhost/api/prioritize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-real-ip': '10.0.0.2' },
    body: 'null',
  });

  const res = await POST(req);
  assert.strictEqual(res.status, 400);
  const data = await res.json();
  assert.strictEqual(data.error, 'Invalid JSON request payload');
});

test('POST /api/prioritize handles invalid feature payload without scope error', async () => {
  const req = new Request('http://localhost/api/prioritize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-real-ip': '10.0.0.3' },
    body: JSON.stringify({ features: [{ description: 'missing name field' }] }),
  });

  const res = await POST(req);
  assert.strictEqual(res.status, 400);
  const data = await res.json();
  assert.strictEqual(data.error, 'Feature #1 requires a valid name');
});

test('POST /api/prioritize rejects unsupported x-provider header', async () => {
  const req = new Request('http://localhost/api/prioritize', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-real-ip': '10.0.0.4',
      'x-provider': 'anthropic',
    },
    body: JSON.stringify({
      features: [{ name: 'Test Feature', description: 'Valid description', category: 'Growth' }],
    }),
  });

  const res = await POST(req);
  assert.strictEqual(res.status, 400);
  const data = await res.json();
  assert.strictEqual(data.error, 'Unsupported provider specified');
});

test('POST /api/prioritize rejects oversized payloads and >10 features', async () => {
  const bigReq = new Request('http://localhost/api/prioritize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-real-ip': '10.0.0.5' },
    body: JSON.stringify({ features: [{ name: 'A'.repeat(35000) }] }),
  });
  const bigRes = await POST(bigReq);
  assert.strictEqual(bigRes.status, 413);

  const manyFeatures = Array.from({ length: 11 }, (_, i) => ({ name: `Feature ${i + 1}` }));
  const manyReq = new Request('http://localhost/api/prioritize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-real-ip': '10.0.0.6' },
    body: JSON.stringify({ features: manyFeatures }),
  });
  const manyRes = await POST(manyReq);
  assert.strictEqual(manyRes.status, 400);
});

test('POST /api/prioritize rejects oversized x-api-key header', async () => {
  const req = new Request('http://localhost/api/prioritize', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-real-ip': '10.0.0.7',
      'x-provider': 'openai',
      'x-api-key': 'k'.repeat(257),
    },
    body: JSON.stringify({
      features: [{ name: 'Test Feature', description: 'Valid description', category: 'Growth' }],
    }),
  });

  const res = await POST(req);
  assert.strictEqual(res.status, 400);
});

test('POST /api/prioritize processes valid features array successfully', async () => {
  const req = new Request('http://localhost/api/prioritize', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-real-ip': '10.0.0.8',
      'x-provider': 'auto',
    },
    body: JSON.stringify({
      features: [{ name: 'Test Feature 1', description: 'Testing prioritize route', category: 'Growth' }],
    }),
  });

  const res = await POST(req);
  assert.strictEqual(res.status, 200);
  const data = await res.json();
  assert.ok(Array.isArray(data.features));
  assert.strictEqual(data.features.length, 1);
  assert.strictEqual(data.features[0].name, 'Test Feature 1');
  assert.ok(Number.isFinite(data.features[0].rice_score));
  assert.ok(['NOW', 'NEXT', 'LATER'].includes(data.features[0].sprint));
  assert.ok(data.model);
});

test('POST /api/prioritize falls back whitespace x-real-ip to x-forwarded-for and rate-limits default bucket', async () => {
  // Use a raw header accessor because Fetch Headers strips surrounding whitespace before POST runs
  const reqWithWhitespaceRealIp = {
    headers: {
      get(name) {
        const key = String(name).toLowerCase();
        if (key === 'content-type') return 'application/json';
        if (key === 'x-real-ip') return '   ';
        if (key === 'x-forwarded-for') return ' 198.51.100.7 , 10.0.0.99 ';
        return null;
      },
    },
    body: null,
    text: async () => 'null',
    signal: undefined,
  };
  for (let i = 0; i < 10; i++) {
    const res = await POST(reqWithWhitespaceRealIp);
    assert.strictEqual(res.status, 400);
  }
  const forwardedBlocked = await POST(new Request('http://localhost/api/prioritize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-real-ip': '198.51.100.7' },
    body: 'null',
  }));
  assert.strictEqual(forwardedBlocked.status, 429);

  for (let i = 0; i < 10; i++) {
    const req = new Request('http://localhost/api/prioritize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-real-ip': '   ' },
      body: 'null',
    });
    const res = await POST(req);
    assert.strictEqual(res.status, 400);
  }

  const blockedReq = new Request('http://localhost/api/prioritize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-real-ip': '127.0.0.1' },
    body: 'null',
  });
  const blockedRes = await POST(blockedReq);
  assert.strictEqual(blockedRes.status, 429);
  assert.ok(Number(blockedRes.headers.get('Retry-After')) >= 1);
});
