import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/svelte';
import Stats from './Stats.svelte';
import { detailMonitor } from './fixtures';

const figure = (label: string, period: string) => screen.getByRole('group', { name: `${label} ${period}` });

describe('Stats', () => {
  it('shows the current and 24-hour average response times and the 24-hour and 30-day uptime', () => {
    render(Stats, { detail: detailMonitor(1, { last_ms: 271, avg_ms_24h: 138, uptime_24h: 100, uptime_30d: 99.95 }) });

    expect(figure('Response', '(Current)').textContent).toContain('271 ms');
    expect(figure('Avg. Response', '(24-hour)').textContent).toContain('138 ms');
    expect(figure('Uptime', '(24-hour)').textContent).toContain('100%');
    expect(figure('Uptime', '(30-day)').textContent).toContain('99.95%');
  });

  it('says "No data" for a figure with none', () => {
    render(Stats, { detail: detailMonitor(1, { last_ms: null, avg_ms_24h: null, uptime_24h: null, uptime_30d: null }) });

    expect(figure('Response', '(Current)').textContent).toContain('No data');
    expect(figure('Avg. Response', '(24-hour)').textContent).toContain('No data');
    expect(figure('Uptime', '(24-hour)').textContent).toContain('No data');
    expect(figure('Uptime', '(30-day)').textContent).toContain('No data');
  });

  it('has no certificate figure', () => {
    render(Stats, { detail: detailMonitor(1) });
    expect(screen.queryByText(/Cert/i)).toBeNull();
  });
});
