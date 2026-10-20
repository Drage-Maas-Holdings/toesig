import { describe, expect, it } from 'vitest';
import pkg from '../package.json';
import { addMonitor, call, count, json, monitorRow, TOKEN } from './helpers';

describe('GET /health', () => {
  it('returns 200 and the package version without a token', async () => {
    const res = await call('GET', '/health', { token: null });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ status: 'ok', version: pkg.version });
  });

  it('ignores a wrong token', async () => {
    const res = await call('GET', '/health', { token: 'wrong' });
    expect(res.status).toBe(200);
  });
});

describe('authentication', () => {
  it('lets the right token through', async () => {
    const res = await call('GET', '/monitors');
    expect(res.status).toBe(200);
  });

  it.each([
    ['no token', null],
    ['a wrong token of another length', 'nope'],
    ['a wrong token of the same length', 'x'.repeat(TOKEN.length)],
    ['an empty token', ''],
  ])('rejects %s with 401', async (_label, token) => {
    const res = await call('GET', '/monitors', { token });
    expect(res.status).toBe(401);
    expect(await json(res)).toEqual({ error: 'unauthorized' });
  });

  it('rejects a scheme other than Bearer', async () => {
    const res = await call('GET', '/monitors', { token: null, headers: { Authorization: `Basic ${TOKEN}` } });
    expect(res.status).toBe(401);
  });

  it('answers 401 on an unknown route without a token and 404 with one', async () => {
    expect((await call('GET', '/nothing', { token: null })).status).toBe(401);
    const res = await call('GET', '/nothing');
    expect(res.status).toBe(404);
    expect(await json(res)).toEqual({ error: 'not_found' });
  });

  it('changes nothing when a POST has no token', async () => {
    const res = await call('POST', '/monitors', { token: null, body: { name: 'A', url: 'https://a.test' } });
    expect(res.status).toBe(401);
    expect(await count('monitors')).toBe(0);
  });

  it('changes nothing when a PATCH or DELETE has the wrong token', async () => {
    const m = await addMonitor({ name: 'Keep' });
    const patch = await call('PATCH', `/monitors/${m.id}`, { token: 'wrong', body: { name: 'Changed' } });
    const del = await call('DELETE', `/monitors/${m.id}`, { token: 'wrong' });
    expect(patch.status).toBe(401);
    expect(del.status).toBe(401);
    expect((await monitorRow(m.id))?.name).toBe('Keep');
  });
});

describe('CORS', () => {
  it.each(['tauri://localhost', 'http://localhost', 'http://localhost:1420', 'http://localhost:5173'])(
    'echoes the allowed origin %s',
    async (origin) => {
      const res = await call('GET', '/monitors', { origin });
      expect(res.headers.get('Access-Control-Allow-Origin')).toBe(origin);
      expect(res.headers.get('Vary')).toContain('Origin');
    },
  );

  it.each([
    'https://evil.example',
    'http://localhost.evil.example',
    'https://localhost',
    'http://127.0.0.1:1420',
    'tauri://localhost.evil.example',
    'http://localhost:abc',
    'http://localhost:1420/path',
  ])('sends no CORS headers for the refused origin %s', async (origin) => {
    const res = await call('GET', '/monitors', { origin });
    expect(res.status).toBe(200);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('sends no CORS headers without an Origin header', async () => {
    const res = await call('GET', '/monitors');
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('never answers *', async () => {
    for (const origin of ['tauri://localhost', 'https://evil.example', undefined]) {
      const res = await call('GET', '/monitors', { origin });
      expect(res.headers.get('Access-Control-Allow-Origin')).not.toBe('*');
    }
  });

  it('adds the headers to a 401 and to /health for an allowed origin', async () => {
    const unauthorised = await call('GET', '/monitors', { token: null, origin: 'tauri://localhost' });
    const health = await call('GET', '/health', { token: null, origin: 'tauri://localhost' });
    expect(unauthorised.status).toBe(401);
    expect(unauthorised.headers.get('Access-Control-Allow-Origin')).toBe('tauri://localhost');
    expect(health.headers.get('Access-Control-Allow-Origin')).toBe('tauri://localhost');
  });

  it('answers a preflight from an allowed origin without a token', async () => {
    const res = await call('OPTIONS', '/monitors', {
      token: null,
      origin: 'http://localhost:1420',
      headers: { 'Access-Control-Request-Method': 'POST' },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:1420');
    const methods = res.headers.get('Access-Control-Allow-Methods') ?? '';
    for (const m of ['GET', 'POST', 'PATCH', 'DELETE']) expect(methods).toContain(m);
    expect(res.headers.get('Access-Control-Allow-Headers')).toContain('Authorization');
  });

  it('answers a preflight from a refused origin without CORS headers', async () => {
    const res = await call('OPTIONS', '/monitors', {
      token: null,
      origin: 'https://evil.example',
      headers: { 'Access-Control-Request-Method': 'POST' },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(res.headers.get('Access-Control-Allow-Methods')).toBeNull();
  });
});

describe('routing', () => {
  it('answers 405 for a method a route does not take', async () => {
    const m = await addMonitor();
    expect((await call('PUT', `/monitors/${m.id}`, { body: {} })).status).toBe(405);
    expect((await call('DELETE', '/monitors')).status).toBe(405);
  });

  it('answers 404 for a monitor id that is not a number', async () => {
    const res = await call('GET', '/monitors/abc');
    expect(res.status).toBe(404);
  });
});
