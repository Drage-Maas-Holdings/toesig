import { createScheduledController } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { vi } from 'vitest';
import worker from '../src/index';

export const TOKEN = 'test-admin-token';

interface CallOptions {
  /** `undefined` sends the right token, `null` sends none. */
  token?: string | null;
  /** The bindings the Worker sees, for tests that wrap DB. */
  env?: Cloudflare.Env;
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
  return worker.fetch(new Request(`https://toesig.test${path}`, { method, headers, body }), opts.env ?? env);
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

/** Replaces global fetch, so monitored sites and Pushover answer from the handler. */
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

/** Wraps DB so the rows read and written by every query and batch are totalled. */
export function countingDb() {
  const stats = { rowsRead: 0, rowsWritten: 0 };
  const originals = new WeakMap<object, D1PreparedStatement>();
  const add = (meta: D1Meta) => {
    stats.rowsRead += meta.rows_read;
    stats.rowsWritten += meta.rows_written;
  };

  const wrap = (statement: D1PreparedStatement): D1PreparedStatement => {
    const proxy: D1PreparedStatement = new Proxy(statement, {
      get(target, prop) {
        if (prop === 'bind') return (...values: unknown[]) => wrap(target.bind(...values));
        if (prop === 'all' || prop === 'run') {
          return async () => {
            const result = await target[prop]();
            add(result.meta);
            return result;
          };
        }
        if (prop === 'first') {
          return async (column?: string) => {
            const result = await target.all<Record<string, unknown>>();
            add(result.meta);
            const row = result.results[0] ?? null;
            return column === undefined ? row : (row?.[column] ?? null);
          };
        }
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    originals.set(proxy, statement);
    return proxy;
  };

  const db: D1Database = new Proxy(env.DB, {
    get(target, prop) {
      if (prop === 'prepare') return (sql: string) => wrap(target.prepare(sql));
      if (prop === 'batch') {
        return async (statements: D1PreparedStatement[]) => {
          const results = await target.batch(statements.map((s) => originals.get(s) ?? s));
          for (const result of results) add(result.meta);
          return results;
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });

  return { db, stats, env: { ...env, DB: db } as Cloudflare.Env };
}

/** A stored check: [second_in_hour, ok (1 or 0), ms or null, reason when it failed]. */
export type Beat = [number, 0 | 1, number | null] | [number, 0 | 1, number | null, string];

/** Inserts an hour row whose counters are worked out from its beats. */
export async function seedBeats(monitorId: number, hour: number, beats: Beat[]): Promise<void> {
  const up = beats.filter((b) => b[1] === 1).length;
  const timed = beats.filter((b) => b[2] !== null).length;
  const totalMs = beats.reduce((sum, b) => sum + (b[2] ?? 0), 0);
  await env.DB.prepare('INSERT INTO check_hours (monitor_id, hour, checks, up, timed, total_ms, beats) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(monitorId, hour, beats.length, up, timed, totalMs, JSON.stringify(beats))
    .run();
}

/** Inserts an hour row with the given counters and no beats. */
export async function seedCounters(
  monitorId: number,
  hour: number,
  c: { checks: number; up: number; timed?: number; total_ms?: number },
): Promise<void> {
  await env.DB.prepare('INSERT INTO check_hours (monitor_id, hour, checks, up, timed, total_ms) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(monitorId, hour, c.checks, c.up, c.timed ?? c.checks, c.total_ms ?? 0)
    .run();
}

/** Inserts 721 hourly rows for a monitor, the current hour and the 720 before it. */
export async function seedThirtyDays(monitorId: number, currentHour: number): Promise<void> {
  await env.DB.prepare(
    `WITH RECURSIVE h(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM h WHERE n < 720)
     INSERT INTO check_hours (monitor_id, hour, checks, up, timed, total_ms, beats)
     SELECT ?1, ?2 - n * 3600, 60, 59, 60, 6000, '[[0,1,100],[60,1,100]]' FROM h`,
  )
    .bind(monitorId, currentHour)
    .run();
}
