<script lang="ts">
  import { AreaChart } from 'layerchart';
  import { Card } from '$lib/components/ui/card/index.js';
  import { ChartContainer, type ChartConfig } from '$lib/components/ui/chart/index.js';
  import { sastDateTime, sastTime } from '../../lib/time';
  import { chartPoints, chartTicks, type Beat } from './monitors';

  // `now` ends the 24 hours. It is the time the details arrived, so the chart does not move on its own.
  let { beats, now }: { beats: Beat[]; now: number } = $props();

  const points = $derived(chartPoints(beats));
  const highest = $derived(Math.max(100, ...points.map((p) => p.ms)));

  const config: ChartConfig = { ms: { label: 'Response time', color: 'var(--accent-bg)' } };
</script>

<Card class="flex flex-col gap-1 p-5" data-testid="response-chart">
  <h3 class="text-lg font-medium">Response time</h3>
  <p class="text-sm text-muted-foreground">Last 24 hours, SAST</p>

  {#if points.length === 0}
    <p class="py-10 text-center text-sm text-muted-foreground">No data</p>
  {:else}
    <ChartContainer {config} class="mt-2 aspect-auto h-[220px] w-full">
      <AreaChart
        data={points}
        x="t"
        y="ms"
        xDomain={[now - 24 * 3600, now]}
        yDomain={[0, highest]}
        series={[{ key: 'ms', label: 'Response time', value: 'ms', color: 'var(--accent-bg)' }]}
        legend={false}
        points={false}
        props={{
          xAxis: { ticks: chartTicks(now), format: (value: number) => sastTime(value) },
          yAxis: { format: (value: number) => `${value} ms` },
          tooltip: { header: { format: (value: number) => sastDateTime(value) } },
        }}
      />
    </ChartContainer>
  {/if}
</Card>
