import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import Dashboard from './Dashboard.svelte';
import { dashboard } from './dashboard.svelte';
import { detailMonitor, listMonitor } from './fixtures';
import type { ListMonitor } from './monitors';
import { settings } from '../../lib/settings.svelte';
import { fakeStore } from '../../test/fake-store';

let monitors: ListMonitor[];
let failure: unknown;
let paths: string[];

async function setup(initial: ListMonitor[]) {
  monitors = initial;
  failure = undefined;
  paths = [];
  fakeStore({ workerUrl: 'https://toesig.example.workers.dev' }, (cmd, args) => {
    if (cmd !== 'api') return undefined;
    const { path } = args as { path: string };
    paths.push(path);
    if (failure !== undefined) return Promise.reject(failure);
    if (path === '/monitors') return { monitors, limit: 20 };
    const found = monitors.find((m) => m.id === Number(path.split('/')[2]));
    return found ? detailMonitor(found.id, found) : Promise.reject({ kind: 'invalid', message: 'Monitor not found.' });
  });
  await settings.load();
  dashboard.reset();
}

const row = (name: string) => screen.getByRole('button', { name: new RegExp(name) });

beforeEach(() => {
  paths = [];
});

afterEach(() => {
  vi.useRealTimers();
});

describe('Dashboard', () => {
  it('lists the monitors from the Worker', async () => {
    await setup([listMonitor(1, { name: 'Church site' }), listMonitor(2, { name: 'Giving' })]);
    render(Dashboard);

    await waitFor(() => expect(row('Church site')).toBeTruthy());
    expect(row('Giving')).toBeTruthy();
  });

  it('has an Add New Monitor button above the list', async () => {
    await setup([listMonitor(1)]);
    render(Dashboard);
    expect(screen.getByRole('button', { name: 'Add New Monitor' })).toBeTruthy();
  });

  it('says there are no monitors yet, and points to Add New Monitor', async () => {
    await setup([]);
    render(Dashboard);

    await waitFor(() => expect(screen.getByText(/No monitors yet/)).toBeTruthy());
    expect(screen.getByTestId('empty-state').textContent).toContain('Add New Monitor');
    expect(screen.getByRole('button', { name: 'Add New Monitor' })).toBeTruthy();
  });

  it('does not say there are no monitors before the first answer', async () => {
    await setup([]);
    render(Dashboard);
    expect(screen.queryByText(/No monitors yet/)).toBeNull();
    await waitFor(() => expect(screen.getByText(/No monitors yet/)).toBeTruthy());
  });

  it('shows only the monitors whose name or URL contains the search text, ignoring case', async () => {
    await setup([
      listMonitor(1, { name: 'Church site', url: 'https://church.example/' }),
      listMonitor(2, { name: 'Giving', url: 'https://PAY.example/donate' }),
    ]);
    render(Dashboard);
    await waitFor(() => expect(row('Church site')).toBeTruthy());

    const box = screen.getByRole('searchbox', { name: 'Search monitors' });
    await fireEvent.input(box, { target: { value: 'CHURCH' } });
    expect(screen.queryByRole('button', { name: /Giving/ })).toBeNull();
    expect(row('Church site')).toBeTruthy();

    await fireEvent.input(box, { target: { value: 'pay.' } });
    expect(screen.queryByRole('button', { name: /Church site/ })).toBeNull();
    expect(row('Giving')).toBeTruthy();
  });

  it('asks the person to select a monitor before one is chosen', async () => {
    await setup([listMonitor(1)]);
    render(Dashboard);
    await waitFor(() => expect(row('Monitor 1')).toBeTruthy());
    expect(screen.getByText('Select a monitor to see its details.')).toBeTruthy();
  });

  it('shows the details of the monitor that is selected', async () => {
    await setup([listMonitor(1, { name: 'Church site' }), listMonitor(2, { name: 'Giving', interval_s: 300 })]);
    render(Dashboard);
    await waitFor(() => expect(row('Giving')).toBeTruthy());

    await fireEvent.click(row('Giving'));
    const detail = await screen.findByTestId('monitor-detail');
    expect(within(detail).getByRole('heading', { name: 'Giving' })).toBeTruthy();
    expect(within(detail).getByText('Check every 300 seconds.')).toBeTruthy();
    expect(screen.queryByText('Select a monitor to see its details.')).toBeNull();
  });

  it('refreshes the list on its own every 30 seconds', async () => {
    vi.useFakeTimers();
    await setup([listMonitor(1, { name: 'Church site' })]);
    render(Dashboard);
    await vi.advanceTimersByTimeAsync(0);
    expect(row('Church site')).toBeTruthy();

    monitors = [listMonitor(1, { name: 'Church site' }), listMonitor(2, { name: 'Giving' })];
    await vi.advanceTimersByTimeAsync(30_000);
    expect(row('Giving')).toBeTruthy();
  });

  it('stops refreshing when the dashboard closes', async () => {
    vi.useFakeTimers();
    await setup([listMonitor(1)]);
    const { unmount } = render(Dashboard);
    await vi.advanceTimersByTimeAsync(0);
    unmount();
    paths.length = 0;

    await vi.advanceTimersByTimeAsync(90_000);
    expect(paths).toEqual([]);
  });

  it('shows the error of a failed refresh and keeps the last data on screen', async () => {
    vi.useFakeTimers();
    await setup([listMonitor(1, { name: 'Church site' })]);
    render(Dashboard);
    await vi.advanceTimersByTimeAsync(0);
    expect(screen.queryByRole('alert')).toBeNull();

    failure = { kind: 'network', message: 'The Worker could not be reached.' };
    await vi.advanceTimersByTimeAsync(30_000);

    expect(screen.getByRole('alert').textContent).toContain('The Worker could not be reached.');
    expect(row('Church site')).toBeTruthy();

    failure = undefined;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
