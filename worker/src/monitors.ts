export const MAX_MONITORS = 20;
export const MIN_INTERVAL_S = 60;
export const MAX_INTERVAL_S = 86_400;
export const ACCENTS = ['blue', 'teal', 'green', 'yellow', 'orange', 'red', 'pink', 'purple', 'slate'] as const;

export type Accent = (typeof ACCENTS)[number];
export type Status = 'pending' | 'up' | 'down';

export interface Tag {
  name: string;
  colour: Accent;
}

export interface Monitor {
  id: number;
  name: string;
  url: string;
  interval_s: number;
  tags: Tag[];
  paused: boolean;
  status: Status;
  fail_streak: number;
  first_fail_at: number | null;
  last_checked_at: number | null;
  last_ms: number | null;
  last_error: string | null;
  created_at: number;
}

export type MonitorRow = Omit<Monitor, 'tags' | 'paused'> & { tags: string; paused: number };

export class ValidationError extends Error {
  constructor(
    readonly field: string,
    message: string,
  ) {
    super(message);
  }
}

export const toMonitor = (row: MonitorRow): Monitor => ({
  ...row,
  tags: JSON.parse(row.tags) as Tag[],
  paused: row.paused === 1,
});

// Validation. Each function returns the cleaned value or throws a ValidationError for its field.

function validName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : '';
  if (name.length < 1 || name.length > 60) throw new ValidationError('name', 'Enter a name of 1 to 60 characters.');
  return name;
}

function validUrl(value: unknown): string {
  const url = typeof value === 'string' ? value.trim() : '';
  const message = 'Enter a URL that starts with http:// or https://.';
  if (!/^https?:\/\//i.test(url)) throw new ValidationError('url', message);
  try {
    new URL(url);
  } catch {
    throw new ValidationError('url', message);
  }
  return url;
}

function validInterval(value: unknown): number {
  if (!Number.isInteger(value) || (value as number) < MIN_INTERVAL_S || (value as number) > MAX_INTERVAL_S) {
    throw new ValidationError('interval_s', `Enter a whole number of seconds from ${MIN_INTERVAL_S} to ${MAX_INTERVAL_S}.`);
  }
  return value as number;
}

function validTags(value: unknown): Tag[] {
  const message = 'Give each tag a name of 1 to 24 characters and a colour from the list.';
  if (!Array.isArray(value)) throw new ValidationError('tags', message);
  return value.map((tag: unknown) => {
    const { name, colour } = (typeof tag === 'object' && tag !== null ? tag : {}) as Record<string, unknown>;
    const trimmed = typeof name === 'string' ? name.trim() : '';
    if (trimmed.length < 1 || trimmed.length > 24 || !ACCENTS.includes(colour as Accent)) {
      throw new ValidationError('tags', message);
    }
    return { name: trimmed, colour: colour as Accent };
  });
}

function validPaused(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new ValidationError('paused', 'Paused must be true or false.');
  return value;
}

export interface MonitorInput {
  name: string;
  url: string;
  interval_s: number;
  tags: Tag[];
}

export function validateCreate(body: Record<string, unknown>): MonitorInput {
  return {
    name: validName(body.name),
    url: validUrl(body.url),
    interval_s: body.interval_s === undefined ? MIN_INTERVAL_S : validInterval(body.interval_s),
    tags: body.tags === undefined ? [] : validTags(body.tags),
  };
}

export type MonitorPatch = Partial<MonitorInput & { paused: boolean }>;

export function validatePatch(body: Record<string, unknown>): MonitorPatch {
  const patch: MonitorPatch = {};
  if (body.name !== undefined) patch.name = validName(body.name);
  if (body.url !== undefined) patch.url = validUrl(body.url);
  if (body.interval_s !== undefined) patch.interval_s = validInterval(body.interval_s);
  if (body.tags !== undefined) patch.tags = validTags(body.tags);
  if (body.paused !== undefined) patch.paused = validPaused(body.paused);
  return patch;
}

// Database access.

export async function listMonitors(db: D1Database): Promise<Monitor[]> {
  const { results } = await db.prepare('SELECT * FROM monitors ORDER BY id').all<MonitorRow>();
  return results.map(toMonitor);
}

export async function getMonitor(db: D1Database, id: number): Promise<Monitor | null> {
  const row = await db.prepare('SELECT * FROM monitors WHERE id = ?').bind(id).first<MonitorRow>();
  return row ? toMonitor(row) : null;
}

/** Inserts a monitor, or returns null when the table already holds MAX_MONITORS. One statement, so no race. */
export async function createMonitor(db: D1Database, input: MonitorInput): Promise<Monitor | null> {
  const row = await db
    .prepare(
      `INSERT INTO monitors (name, url, interval_s, tags, created_at)
       SELECT ?1, ?2, ?3, ?4, ?5 WHERE (SELECT COUNT(*) FROM monitors) < ?6
       RETURNING *`,
    )
    .bind(input.name, input.url, input.interval_s, JSON.stringify(input.tags), Math.floor(Date.now() / 1000), MAX_MONITORS)
    .first<MonitorRow>();
  return row ? toMonitor(row) : null;
}

/**
 * Applies a patch to an existing monitor. Resuming a paused monitor or changing its URL puts it back to
 * `pending`: a new check is due at the next cron run and the old failure state is cleared. Only the changed
 * columns are written, so a check that finished in between is not overwritten.
 */
export async function updateMonitor(db: D1Database, existing: Monitor, patch: MonitorPatch): Promise<Monitor | null> {
  const sets: string[] = [];
  const values: unknown[] = [];
  const set = (column: string, value: unknown) => {
    sets.push(`${column} = ?`);
    values.push(value);
  };

  if (patch.name !== undefined) set('name', patch.name);
  if (patch.url !== undefined) set('url', patch.url);
  if (patch.interval_s !== undefined) set('interval_s', patch.interval_s);
  if (patch.tags !== undefined) set('tags', JSON.stringify(patch.tags));
  if (patch.paused !== undefined) set('paused', patch.paused ? 1 : 0);

  const resumed = patch.paused === false && existing.paused;
  const urlChanged = patch.url !== undefined && patch.url !== existing.url;
  if (resumed || urlChanged) {
    for (const column of ['first_fail_at', 'last_checked_at', 'last_ms', 'last_error']) set(column, null);
    set('status', 'pending');
    set('fail_streak', 0);
  }

  if (sets.length === 0) return existing;
  const row = await db
    .prepare(`UPDATE monitors SET ${sets.join(', ')} WHERE id = ? RETURNING *`)
    .bind(...values, existing.id)
    .first<MonitorRow>();
  return row ? toMonitor(row) : null;
}

/** Deletes a monitor and its check_hours rows together. Returns false when the id is unknown. */
export async function deleteMonitor(db: D1Database, id: number): Promise<boolean> {
  const [, monitor] = await db.batch([
    db.prepare('DELETE FROM check_hours WHERE monitor_id = ?').bind(id),
    db.prepare('DELETE FROM monitors WHERE id = ?').bind(id),
  ]);
  return monitor.meta.changes > 0;
}
