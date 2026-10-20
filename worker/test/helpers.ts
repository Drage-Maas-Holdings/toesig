import { env } from 'cloudflare:workers';
import worker from '../src/index';

export const TOKEN = 'test-admin-token';

interface CallOptions {
  /** `undefined` sends the right token, `null` sends none. */
  token?: string | null;
  origin?: string;
  headers?: Record<string, string>;
  body?: unknown;
  rawBody?: string;
}

export async function call(method: string, path: string, opts: CallOptions = {}): Promise<Response> {
  const headers = new Headers(opts.headers);
  const token = opts.token === undefined ? TOKEN : opts.token;
  if (token !== null) headers.set('Authorization', `Bearer ${token}`);
  if (opts.origin) headers.set('Origin', opts.origin);
  let body: string | undefined = opts.rawBody;
  if (opts.body !== undefined) {
    body = JSON.stringify(opts.body);
    headers.set('Content-Type', 'application/json');
  }
  return worker.fetch(new Request(`https://toesig.test${path}`, { method, headers, body }), env);
}

export async function json<T = any>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

/** Creates a monitor through the API and returns it. */
export async function addMonitor(fields: Record<string, unknown> = {}): Promise<any> {
  const res = await call('POST', '/monitors', {
    body: { name: 'Site', url: 'https://site.test', ...fields },
  });
  if (res.status !== 201) throw new Error(`addMonitor got ${res.status}: ${await res.text()}`);
  return json(res);
}

/** Reads a monitor row straight from D1. */
export async function monitorRow(id: number): Promise<Record<string, any> | null> {
  return env.DB.prepare('SELECT * FROM monitors WHERE id = ?').bind(id).first();
}

export async function count(table: 'monitors' | 'check_hours'): Promise<number> {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>();
  return row?.n ?? 0;
}

export async function seedHour(monitorId: number, hour: number): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO check_hours (monitor_id, hour, checks, up, timed, total_ms, beats) VALUES (?, ?, 1, 1, 1, 100, '[[0,1,100]]')",
  )
    .bind(monitorId, hour)
    .run();
}
