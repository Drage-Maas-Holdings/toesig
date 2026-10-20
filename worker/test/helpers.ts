import { createScheduledController } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { vi } from 'vitest';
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

/** 20 October 2026, 12:00 UTC, a Tuesday. */
export const T0 = Date.UTC(2026, 9, 20, 12, 0, 0);
export const S0 = T0 / 1000;

/** Runs the cron handler as if it fired at `scheduledTime` (milliseconds). */
export async function runCron(scheduledTime: number, cronEnv: Cloudflare.Env = env): Promise<void> {
  await worker.scheduled(createScheduledController({ scheduledTime, cron: '* * * * *' }), cronEnv);
}

type SiteHandler = (url: string, init: RequestInit) => Response | Promise<Response>;

/** Replaces global fetch, so monitored sites and ntfy answer from the handler. */
export function stubFetch(handler: SiteHandler) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => handler(String(input), init ?? {}));
}

export async function setColumns(id: number, columns: Record<string, unknown>): Promise<void> {
  const names = Object.keys(columns);
  await env.DB.prepare(`UPDATE monitors SET ${names.map((n) => `${n} = ?`).join(', ')} WHERE id = ?`)
    .bind(...names.map((n) => columns[n]), id)
    .run();
}

export interface HourRow {
  monitor_id: number;
  hour: number;
  checks: number;
  up: number;
  timed: number;
  total_ms: number;
  beats: any[];
}

export async function hourRows(monitorId?: number): Promise<HourRow[]> {
  const stmt =
    monitorId === undefined
      ? env.DB.prepare('SELECT * FROM check_hours ORDER BY monitor_id, hour')
      : env.DB.prepare('SELECT * FROM check_hours WHERE monitor_id = ? ORDER BY hour').bind(monitorId);
  const { results } = await stmt.all<Omit<HourRow, 'beats'> & { beats: string }>();
  return results.map((r) => ({ ...r, beats: JSON.parse(r.beats) }));
}

/** Wraps DB so the rows read and written by every `batch()` are totalled. */
export function countingDb() {
  const stats = { rowsWritten: 0, rowsRead: 0 };
  const db = new Proxy(env.DB, {
    get(target, prop) {
      if (prop === 'batch') {
        return async (statements: D1PreparedStatement[]) => {
          const results = await target.batch(statements);
          for (const r of results) {
            stats.rowsWritten += r.meta.rows_written;
            stats.rowsRead += r.meta.rows_read;
          }
          return results;
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { db, stats, env: { ...env, DB: db } as Cloudflare.Env };
}
