<script lang="ts">
  import { formatMs, formatUptime, type DetailMonitor } from './monitors';

  let { detail }: { detail: DetailMonitor } = $props();

  // There is no certificate figure. A Worker's fetch does not expose the certificate.
  const figures = $derived([
    { title: 'Response', period: '(Current)', value: formatMs(detail.last_ms) },
    { title: 'Avg. Response', period: '(24-hour)', value: formatMs(detail.avg_ms_24h) },
    { title: 'Uptime', period: '(24-hour)', value: formatUptime(detail.uptime_24h) },
    { title: 'Uptime', period: '(30-day)', value: formatUptime(detail.uptime_30d) },
  ]);
</script>

<div class="grid grid-cols-2 gap-4 rounded-xl bg-card p-5 text-center lg:grid-cols-4" data-testid="stats">
  {#each figures as figure (figure.title + figure.period)}
    <div role="group" aria-label="{figure.title} {figure.period}" class="flex flex-col items-center gap-1">
      <span class="text-lg font-medium text-muted-foreground">{figure.title}</span>
      <span class="text-xs text-muted-foreground">{figure.period}</span>
      <span class="text-sm">{figure.value}</span>
    </div>
  {/each}
</div>
