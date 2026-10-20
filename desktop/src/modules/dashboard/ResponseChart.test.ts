import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/svelte';
import ResponseChart from './ResponseChart.svelte';
import { beat } from './fixtures';

const now = Date.UTC(2026, 9, 20, 12, 5) / 1000;

describe('ResponseChart', () => {
  it('is titled as the response time of the last 24 hours', () => {
    render(ResponseChart, { beats: [], now });
    expect(screen.getByRole('heading', { name: 'Response time' })).toBeTruthy();
    expect(screen.getByText('Last 24 hours, SAST')).toBeTruthy();
  });

  it('draws the chart when there are checks with a response time', () => {
    render(ResponseChart, { beats: [beat(now - 120, true, 100), beat(now - 60, true, 140)], now });
    const chart = screen.getByTestId('response-chart');
    expect(chart.querySelector('svg')).not.toBeNull();
    expect(chart.textContent).not.toContain('No data');
  });

  it('says "No data" when no check got a response', () => {
    render(ResponseChart, { beats: [beat(now - 60, false, null)], now });
    const chart = screen.getByTestId('response-chart');
    expect(chart.textContent).toContain('No data');
    expect(chart.querySelector('svg')).toBeNull();
  });
});
