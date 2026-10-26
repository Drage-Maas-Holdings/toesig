import type { AccentId } from '../../lib/accents';
import { sastDateTime } from '../../lib/time';

const HOUR_S = 3600;

// The shapes the Worker's admin API returns. See DESIGN.md, "Admin API".
export interface Tag {
  name: string;
  colour: AccentId;
}

export interface Beat {
  t: number;
  ok: boolean;
  ms: number | null;
}

export interface DetailBeat extends Beat {
  reason: string | null;
}

export interface ListMonitor {
  id: number;
  name: string;
  url: string;
  interval_s: number;
  tags: Tag[];
  paused: boolean;
  status: 'pending' | 'up' | 'down';
  fail_streak: number;
  first_fail_at: number | null;
  last_checked_at: number | null;
  last_ms: number | null;
  last_error: string | null;
  created_at: number;
  uptime_24h: number | null;
  beats: Beat[];
}

export interface DetailMonitor extends ListMonitor {
  avg_ms_24h: number | null;
  uptime_30d: number | null;
  beats_24h: DetailBeat[];
}

export type DisplayStatus = 'up' | 'down' | 'paused' | 'pending';

export const statusLabel: Record<DisplayStatus, string> = {
  up: 'Up',
  down: 'Down',
  paused: 'Paused',
  pending: 'Pending',
};

/** A paused monitor shows as paused, whatever status it had when it was paused. */
export const displayStatus = (monitor: Pick<ListMonitor, 'paused' | 'status'>): DisplayStatus =>
  monitor.paused ? 'paused' : monitor.status;

const NO_DATA = 'No data';

export const formatUptime = (percent: number | null): string => (percent === null ? NO_DATA : `${percent}%`);

export const formatMs = (ms: number | null): string => (ms === null ? NO_DATA : `${ms} ms`);

export const checkEvery = (intervalSeconds: number): string => `Check every ${intervalSeconds} seconds.`;

/** The monitors whose name or URL contains the text, ignoring case. An empty search keeps them all. */
export function filterMonitors<T extends Pick<ListMonitor, 'name' | 'url'>>(monitors: T[], query: string): T[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') return monitors;
  return monitors.filter((m) => m.name.toLowerCase().includes(needle) || m.url.toLowerCase().includes(needle));
}

export interface Cell {
  kind: 'up' | 'down' | 'none';
  label: string;
}

const cellLabel = (beat: Beat | DetailBeat): string => {
  const when = sastDateTime(beat.t);
  if (beat.ok) return `${when}, ${formatMs(beat.ms)}`;
  return `${when}, ${'reason' in beat && beat.reason ? beat.reason : 'failed'}`;
};

/** `count` cells, the newest beat last. Grey cells fill the left when there are fewer beats than room. */
export function heartbeatCells(beats: Beat[], count: number): Cell[] {
  if (count <= 0) return [];
  const shown = beats.slice(-count);
  const filler: Cell[] = Array.from({ length: count - shown.length }, () => ({ kind: 'none', label: 'No check' }));
  return [...filler, ...shown.map((b): Cell => ({ kind: b.ok ? 'up' : 'down', label: cellLabel(b) }))];
}

/** How many bars of `barWidth` with `gap` between them fit in `width`, all in the same unit. */
export const fitCount = (width: number, barWidth: number, gap: number): number =>
  Math.max(0, Math.floor((width + gap) / (barWidth + gap)));

export interface ChartPoint {
  t: number;
  ms: number;
}

/** The checks that got a response. A failed check has no time to plot, and shows in the heartbeat bar. */
export const chartPoints = (beats: Beat[]): ChartPoint[] =>
  beats.flatMap((b) => (b.ms === null ? [] : [{ t: b.t, ms: b.ms }]));

const SAST_OFFSET_S = 2 * HOUR_S;
const TICK_EVERY_S = 4 * HOUR_S;

/** The axis ticks for the 24 hours up to `now`: every 4 hours, on the SAST hour. */
export function chartTicks(now: number): number[] {
  const first = now - 24 * HOUR_S;
  const firstTick = Math.floor((first + SAST_OFFSET_S) / TICK_EVERY_S) * TICK_EVERY_S - SAST_OFFSET_S + TICK_EVERY_S;
  return Array.from({ length: 6 }, (_, i) => firstTick + i * TICK_EVERY_S);
}
