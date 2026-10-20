import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dashboard, REFRESH_MS } from './dashboard.svelte';
import { detailMonitor, listMonitor } from './fixtures';
import type { ListMonitor } from './monitors';
import { settings } from '../../lib/settings.svelte';
import { fakeStore } from '../../test/fake-store';

type Call = { method: string; path: string; baseUrl: string };

const WORKER = 'https://toesig.example.workers.dev';

let calls: Call[];
let monitors: ListMonitor[];
// Set to make the next Worker call fail, with the error the backend would give.
let failure: unknown;
// Held back until the test lets a detail request answer, to test slow responses.
let holdDetail: Map<number, () => void>;

const monitorAt = (path: string) => monitors.find((m) => m.id === Number(path.split('/')[2])) ?? null;

async function setup(initial: ListMonitor[] = [listMonitor(1), listMonitor(2)]) {
  calls = [];
  monitors = initial;
  failure = undefined;
  holdDetail = new Map();
  fakeStore({ workerUrl: WORKER }, (cmd, args) => {
    if (cmd !== 'api') return undefined;
    const { baseUrl, method, path } = args as Call;
    calls.push({ baseUrl, method, path });
    if (failure !== undefined) return Promise.reject(failure);
    if (method === 'PATCH') return monitorAt(path);
    if (method === 'DELETE') {
      monitors = monitors.filter((m) => m.id !== Number(path.split('/')[2]));
      return null;
    }
    if (path === '/monitors') return { monitors, limit: 20 };
    const id = Number(path.split('/')[2]);
    const found = monitors.find((m) => m.id === id);
    if (!found) return Promise.reject({ kind: 'invalid', message: 'Monitor not found.' });
    const answer = detailMonitor(found.id, found);
    if (!holdDetail.has(id)) return answer;
    return new Promise((resolve) => holdDetail.set(id, () => resolve(answer)));
  });
  await settings.load();
  dashboard.reset();
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('dashboard state', () => {
  it('loads the monitors from the Worker saved in the settings', async () => {
    await setup();
    await dashboard.refresh();

    expect(calls).toEqual([{ baseUrl: WORKER, method: 'GET', path: '/monitors' }]);
    expect(dashboard.monitors.map((m) => m.id)).toEqual([1, 2]);
    expect(dashboard.loaded).toBe(true);
    expect(dashboard.error).toBe('');
  });

  it('is loaded with nothing in it when there are no monitors', async () => {
    await setup([]);
    await dashboard.refresh();

    expect(dashboard.loaded).toBe(true);
    expect(dashboard.monitors).toEqual([]);
  });

  it('is not loaded before the first answer', async () => {
    await setup();
    expect(dashboard.loaded).toBe(false);
  });

  it('shows no monitor as selected until one is chosen', async () => {
    await setup();
    await dashboard.refresh();

    expect(dashboard.selectedId).toBeNull();
    expect(dashboard.detail).toBeNull();
  });

  it('loads the details of the monitor that is selected', async () => {
    await setup();
    await dashboard.refresh();
    await dashboard.select(2);

    expect(calls.at(-1)).toEqual({ baseUrl: WORKER, method: 'GET', path: '/monitors/2' });
    expect(dashboard.selectedId).toBe(2);
    expect(dashboard.detail?.id).toBe(2);
    expect(dashboard.detail?.avg_ms_24h).toBe(138);
  });

  it('notes when the details arrived, in Unix seconds', async () => {
    await setup();
    vi.setSystemTime(new Date('2026-10-20T12:00:00Z'));
    await dashboard.refresh();
    await dashboard.select(1);

    expect(dashboard.detailAt).toBe(Date.UTC(2026, 9, 20, 12, 0) / 1000);
  });

  it('reloads the list and the selected monitor on every refresh', async () => {
    await setup();
    await dashboard.refresh();
    await dashboard.select(1);
    calls.length = 0;

    monitors = [listMonitor(1, { name: 'Renamed' }), listMonitor(2)];
    await dashboard.refresh();

    expect(calls.map((c) => c.path)).toEqual(['/monitors', '/monitors/1']);
    expect(dashboard.monitors[0].name).toBe('Renamed');
    expect(dashboard.detail?.name).toBe('Renamed');
  });

  it('clears the selection when the monitor is no longer in the list', async () => {
    await setup();
    await dashboard.refresh();
    await dashboard.select(2);

    monitors = [listMonitor(1)];
    await dashboard.refresh();

    expect(dashboard.selectedId).toBeNull();
    expect(dashboard.detail).toBeNull();
  });

  it('keeps the details of the monitor chosen last when answers arrive out of order', async () => {
    await setup();
    await dashboard.refresh();
    holdDetail.set(1, () => {});
    const first = dashboard.select(1);
    const second = dashboard.select(2);
    await second;
    holdDetail.get(1)!();
    await first;

    expect(dashboard.selectedId).toBe(2);
    expect(dashboard.detail?.id).toBe(2);
  });

  it('filters the list by the search text', async () => {
    await setup([listMonitor(1, { name: 'Church site' }), listMonitor(2, { name: 'Giving' })]);
    await dashboard.refresh();

    dashboard.search = 'giv';
    expect(dashboard.visible.map((m) => m.id)).toEqual([2]);
    dashboard.search = '';
    expect(dashboard.visible.map((m) => m.id)).toEqual([1, 2]);
  });

  it('keeps the selection while the search hides the selected monitor', async () => {
    await setup([listMonitor(1, { name: 'Church site' }), listMonitor(2, { name: 'Giving' })]);
    await dashboard.refresh();
    await dashboard.select(1);

    dashboard.search = 'giv';
    expect(dashboard.visible.map((m) => m.id)).toEqual([2]);
    expect(dashboard.detail?.id).toBe(1);
  });
});

describe('changing a monitor', () => {
  it('pauses a monitor with PATCH, then refreshes the list and the details at once', async () => {
    await setup();
    await dashboard.refresh();
    await dashboard.select(1);
    calls.length = 0;

    await dashboard.setPaused(1, true);

    expect(calls[0]).toEqual({ baseUrl: WORKER, method: 'PATCH', path: '/monitors/1' });
    expect(calls.slice(1).map((c) => c.path)).toEqual(['/monitors', '/monitors/1']);
  });

  it('resumes a monitor with PATCH', async () => {
    await setup();
    await dashboard.refresh();
    calls.length = 0;
    await dashboard.setPaused(2, false);
    expect(calls[0]).toEqual({ baseUrl: WORKER, method: 'PATCH', path: '/monitors/2' });
  });

  it('deletes a monitor with DELETE, then refreshes, and the selection goes with it', async () => {
    await setup();
    await dashboard.refresh();
    await dashboard.select(2);
    calls.length = 0;

    await dashboard.remove(2);

    expect(calls[0]).toEqual({ baseUrl: WORKER, method: 'DELETE', path: '/monitors/2' });
    expect(dashboard.monitors.map((m) => m.id)).toEqual([1]);
    expect(dashboard.selectedId).toBeNull();
    expect(dashboard.detail).toBeNull();
  });

  it('shows the error of a failed change and leaves the screen as it was', async () => {
    await setup();
    await dashboard.refresh();
    await dashboard.select(1);
    failure = { kind: 'network', message: 'The Worker could not be reached.' };

    await dashboard.setPaused(1, true);
    expect(dashboard.error).toBe('The Worker could not be reached.');
    await dashboard.remove(1);
    expect(dashboard.error).toBe('The Worker could not be reached.');
    expect(dashboard.monitors.map((m) => m.id)).toEqual([1, 2]);
    expect(dashboard.selectedId).toBe(1);
  });
});

describe('refresh loop', () => {
  it('refreshes at once and then every 30 seconds', async () => {
    await setup();
    expect(REFRESH_MS).toBe(30_000);
    const stop = dashboard.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.length).toBe(1);

    await vi.advanceTimersByTimeAsync(29_999);
    expect(calls.length).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls.length).toBe(2);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls.length).toBe(3);
    stop();
  });

  it('also reloads the selected monitor when the timer fires', async () => {
    await setup();
    await dashboard.refresh();
    await dashboard.select(1);
    const stop = dashboard.start();
    await vi.advanceTimersByTimeAsync(0);
    calls.length = 0;

    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls.map((c) => c.path)).toEqual(['/monitors', '/monitors/1']);
    stop();
  });

  it('stops refreshing when stopped', async () => {
    await setup();
    const stop = dashboard.start();
    await vi.advanceTimersByTimeAsync(0);
    stop();
    calls.length = 0;

    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls).toEqual([]);
  });

  it('shows the error of a failed refresh and keeps the last data on screen', async () => {
    await setup();
    await dashboard.refresh();
    await dashboard.select(1);

    failure = { kind: 'network', message: 'The Worker could not be reached.' };
    await dashboard.refresh();

    expect(dashboard.error).toBe('The Worker could not be reached.');
    expect(dashboard.monitors.map((m) => m.id)).toEqual([1, 2]);
    expect(dashboard.detail?.id).toBe(1);
    expect(dashboard.selectedId).toBe(1);
  });

  it('clears the error when the next refresh works', async () => {
    await setup();
    await dashboard.refresh();
    failure = { kind: 'network', message: 'The Worker could not be reached.' };
    await dashboard.refresh();
    failure = undefined;
    await dashboard.refresh();

    expect(dashboard.error).toBe('');
  });

  it('keeps trying after a failure', async () => {
    await setup();
    const stop = dashboard.start();
    await vi.advanceTimersByTimeAsync(0);
    failure = { kind: 'network', message: 'The Worker could not be reached.' };
    await vi.advanceTimersByTimeAsync(30_000);
    expect(dashboard.error).not.toBe('');

    failure = undefined;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(dashboard.error).toBe('');
    expect(dashboard.monitors.length).toBe(2);
    stop();
  });

  it('shows the error when the first load fails, with nothing to keep', async () => {
    await setup();
    failure = { kind: 'rejected_key', message: 'The Worker rejected the admin API key.' };
    await dashboard.refresh();

    expect(dashboard.error).toBe('The Worker rejected the admin API key.');
    expect(dashboard.monitors).toEqual([]);
    expect(dashboard.loaded).toBe(false);
  });
});
