import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/svelte';
import HeartbeatBar from './HeartbeatBar.svelte';
import { beat } from './fixtures';

// jsdom has no layout, so the width the bar measures is set here.
let width = 0;
let resize: (() => void) | undefined;

beforeEach(() => {
  width = 100;
  resize = undefined;
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const cells = () => [...screen.getByTestId('heartbeat-bar').querySelectorAll<HTMLElement>('[data-kind]')];
const kinds = () => cells().map((c) => c.dataset.kind);

describe('HeartbeatBar', () => {
  it('shows as many bars as fit the width', async () => {
    render(HeartbeatBar, { beats: [], barWidth: 6, gap: 4 });
    await waitFor(() => expect(cells().length).toBe(10));
  });

  it('shows the newest beat on the right', async () => {
    render(HeartbeatBar, { beats: [beat(1), beat(2, false, null)], barWidth: 6, gap: 4 });
    await waitFor(() => expect(kinds().at(-1)).toBe('down'));
    expect(kinds().at(-2)).toBe('up');
  });

  it('fills the left with grey when there are fewer beats than room', async () => {
    render(HeartbeatBar, { beats: [beat(1), beat(2)], barWidth: 6, gap: 4 });
    await waitFor(() => expect(kinds()).toEqual([...Array(8).fill('none'), 'up', 'up']));
  });

  it('keeps only the newest beats when there are more than fit', async () => {
    const beats = Array.from({ length: 30 }, (_, i) => beat(i, i >= 25 ? false : true, i >= 25 ? null : 100));
    render(HeartbeatBar, { beats, barWidth: 6, gap: 4 });
    await waitFor(() => expect(cells().length).toBe(10));
    expect(kinds()).toEqual([...Array(5).fill('up'), ...Array(5).fill('down')]);
  });

  it('colours up green, down red and no data grey, with the status tokens', async () => {
    render(HeartbeatBar, { beats: [beat(1), beat(2, false, null)], barWidth: 6, gap: 4 });
    await waitFor(() => expect(cells().length).toBe(10));
    const [first] = cells();
    const [up, down] = cells().slice(-2);
    expect(first.classList.contains('bg-status-idle')).toBe(true);
    expect(up.classList.contains('bg-status-up')).toBe(true);
    expect(down.classList.contains('bg-status-down')).toBe(true);
  });

  it('shows more bars when the width grows', async () => {
    render(HeartbeatBar, { beats: [], barWidth: 6, gap: 4 });
    await waitFor(() => expect(cells().length).toBe(10));

    width = 206;
    resize?.();
    await waitFor(() => expect(cells().length).toBe(21));
  });

  it('titles a bar with its time and response time', async () => {
    const t = Date.UTC(2026, 9, 20, 12, 5) / 1000;
    render(HeartbeatBar, { beats: [beat(t, true, 271)], barWidth: 6, gap: 4 });
    await waitFor(() => expect(cells().length).toBe(10));
    expect(cells().at(-1)?.getAttribute('title')).toBe('20 October 2026 14:05, 271 ms');
  });

  it('is described as the recent checks', async () => {
    render(HeartbeatBar, { beats: [], barWidth: 6, gap: 4 });
    expect(screen.getByRole('img', { name: 'Recent checks' })).toBeTruthy();
  });
});
