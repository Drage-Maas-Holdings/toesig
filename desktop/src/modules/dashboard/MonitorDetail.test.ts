import { describe, expect, it, vi } from 'vitest';
import { fireEvent } from '@testing-library/svelte';
import { mockIPC } from '@tauri-apps/api/mocks';
import { render, screen, waitFor, within } from '@testing-library/svelte';
import MonitorDetail from './MonitorDetail.svelte';
import { beat, detailMonitor } from './fixtures';

const now = Date.UTC(2026, 9, 20, 12, 5) / 1000;

const handlers = () => ({ onpause: vi.fn(), onedit: vi.fn(), ondelete: vi.fn() });

const show = (detail = detailMonitor(1, { name: 'Church site', url: 'https://church.example/' }), on = handlers()) =>
  render(MonitorDetail, { detail, now, ...on });

describe('MonitorDetail', () => {
  it('shows the name and the URL as a link', () => {
    show();
    expect(screen.getByRole('heading', { name: 'Church site' })).toBeTruthy();
    const link = screen.getByRole('link', { name: 'https://church.example/' }) as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('https://church.example/');
  });

  it('opens the URL in the default browser, and does not navigate the app away', async () => {
    const opened: string[] = [];
    mockIPC((cmd, args) => {
      if (cmd === 'plugin:opener|open_url') opened.push((args as { url: string }).url);
    });
    show();

    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    screen.getByRole('link', { name: 'https://church.example/' }).dispatchEvent(click);

    expect(click.defaultPrevented).toBe(true);
    await waitFor(() => expect(opened).toEqual(['https://church.example/']));
  });

  it('shows the Pause, Edit and Delete buttons', () => {
    show();
    expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy();
  });

  it('shows the status as Up, Down, Paused or Pending', () => {
    const status = () => screen.getByTestId('monitor-status');
    const { unmount } = show(detailMonitor(1, { status: 'up' }));
    expect(status().textContent?.trim()).toBe('Up');
    expect(status().classList.contains('bg-status-up')).toBe(true);
    unmount();

    const down = show(detailMonitor(1, { status: 'down' }));
    expect(status().textContent?.trim()).toBe('Down');
    expect(status().classList.contains('bg-status-down')).toBe(true);
    down.unmount();

    const paused = show(detailMonitor(1, { status: 'up', paused: true }));
    expect(status().textContent?.trim()).toBe('Paused');
    expect(status().classList.contains('bg-status-idle')).toBe(true);
    paused.unmount();

    show(detailMonitor(1, { status: 'pending' }));
    expect(status().textContent?.trim()).toBe('Pending');
    expect(status().classList.contains('bg-status-idle')).toBe(true);
  });

  it('says how often the monitor is checked', () => {
    show(detailMonitor(1, { interval_s: 300 }));
    expect(screen.getByText('Check every 300 seconds.')).toBeTruthy();
  });

  it('shows the heartbeat bar of the last 24 hours', () => {
    show(detailMonitor(1, { beats_24h: [{ ...beat(now - 60), reason: null }] }));
    expect(screen.getByTestId('heartbeat-bar')).toBeTruthy();
  });

  it('shows the figures and the response-time chart', () => {
    show(detailMonitor(1, { last_ms: 271, beats_24h: [{ ...beat(now - 60, true, 271), reason: null }] }));
    expect(within(screen.getByRole('group', { name: 'Response (Current)' })).getByText('271 ms')).toBeTruthy();
    expect(screen.getByTestId('response-chart')).toBeTruthy();
  });

  it('shows Resume instead of Pause for a paused monitor', () => {
    show(detailMonitor(1, { paused: true }));
    expect(screen.getByRole('button', { name: 'Resume' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
  });

  it('asks to pause a running monitor, and to resume a paused one', async () => {
    const running = handlers();
    const { unmount } = show(detailMonitor(1), running);
    await fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(running.onpause).toHaveBeenCalledOnce();
    unmount();

    const paused = handlers();
    show(detailMonitor(1, { paused: true }), paused);
    await fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(paused.onpause).toHaveBeenCalledOnce();
  });

  it('asks to edit and to delete', async () => {
    const on = handlers();
    show(detailMonitor(1), on);
    await fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(on.onedit).toHaveBeenCalledOnce();
    expect(on.ondelete).toHaveBeenCalledOnce();
  });
});
