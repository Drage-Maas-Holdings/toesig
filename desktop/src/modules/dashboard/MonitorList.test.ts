import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/svelte';
import MonitorList from './MonitorList.svelte';
import { beat, listMonitor } from './fixtures';
import type { ListMonitor } from './monitors';

const row = (name: string) => screen.getByRole('button', { name: new RegExp(name) });
const badge = (name: string) => within(row(name)).getByTestId('uptime-badge');

function show(monitors: ListMonitor[], extra: Partial<{ selectedId: number | null; search: string; onselect: (id: number) => void }> = {}) {
  return render(MonitorList, { monitors, selectedId: null, search: '', onselect: () => {}, ...extra });
}

describe('MonitorList', () => {
  it('shows each monitor with its uptime badge, name and tags', () => {
    show([
      listMonitor(1, { name: 'Church site', uptime_24h: 99.95, tags: [{ name: '3rd-party', colour: 'blue' }] }),
      listMonitor(2, { name: 'Giving', uptime_24h: 100 }),
    ]);

    expect(badge('Church site').textContent?.trim()).toBe('99.95%');
    expect(within(row('Church site')).getByText('Church site')).toBeTruthy();
    expect(within(row('Church site')).getByText('3rd-party')).toBeTruthy();
    expect(badge('Giving').textContent?.trim()).toBe('100%');
    expect(within(row('Giving')).queryByText('3rd-party')).toBeNull();
  });

  it('shows the badge green when up, red when down, and grey when paused or pending', () => {
    show([
      listMonitor(1, { name: 'Alpha', status: 'up' }),
      listMonitor(2, { name: 'Bravo', status: 'down', uptime_24h: 0 }),
      listMonitor(3, { name: 'Charlie', status: 'up', paused: true }),
      listMonitor(4, { name: 'Delta', status: 'pending', uptime_24h: null }),
    ]);

    expect(badge('Alpha').classList.contains('bg-status-up')).toBe(true);
    expect(badge('Bravo').classList.contains('bg-status-down')).toBe(true);
    expect(badge('Charlie').classList.contains('bg-status-idle')).toBe(true);
    expect(badge('Delta').classList.contains('bg-status-idle')).toBe(true);
    expect(badge('Alpha').dataset.status).toBe('up');
    expect(badge('Charlie').dataset.status).toBe('paused');
  });

  it('says "No data" in the badge when there are no checks yet', () => {
    show([listMonitor(1, { name: 'New', status: 'pending', uptime_24h: null })]);
    expect(badge('New').textContent?.trim()).toBe('No data');
  });

  it('shows the recent heartbeats of each monitor', () => {
    show([listMonitor(1, { name: 'Alpha', beats: [beat(1), beat(2)] }), listMonitor(2, { name: 'Bravo' })]);
    expect(within(row('Alpha')).getByTestId('heartbeat-bar')).toBeTruthy();
    expect(within(row('Bravo')).getByTestId('heartbeat-bar')).toBeTruthy();
  });

  it('tells the person which monitor is selected', () => {
    show([listMonitor(1, { name: 'Alpha' }), listMonitor(2, { name: 'Bravo' })], { selectedId: 2 });
    expect(row('Alpha').getAttribute('aria-pressed')).toBe('false');
    expect(row('Bravo').getAttribute('aria-pressed')).toBe('true');
  });

  it('selects a monitor when its row is clicked', async () => {
    const onselect = vi.fn();
    show([listMonitor(1, { name: 'Alpha' }), listMonitor(2, { name: 'Bravo' })], { onselect });

    await fireEvent.click(row('Bravo'));
    expect(onselect).toHaveBeenCalledWith(2);
  });

  it('has a search box for the name or URL', () => {
    show([listMonitor(1)], { search: 'church' });
    const box = screen.getByRole('searchbox', { name: 'Search monitors' }) as HTMLInputElement;
    expect(box.value).toBe('church');
    expect(box.placeholder).toBe('Search...');
  });

  it('says so when the search matches no monitor', () => {
    show([], { search: 'zzz' });
    expect(screen.getByText('No monitors match your search.')).toBeTruthy();
  });
});
