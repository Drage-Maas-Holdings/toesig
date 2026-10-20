<script lang="ts">
  import Pause from '@lucide/svelte/icons/pause';
  import Play from '@lucide/svelte/icons/play';
  import SquarePen from '@lucide/svelte/icons/square-pen';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Card } from '$lib/components/ui/card/index.js';
  import { openUrl } from '../../lib/platform';
  import HeartbeatBar from './HeartbeatBar.svelte';
  import ResponseChart from './ResponseChart.svelte';
  import Stats from './Stats.svelte';
  import { checkEvery, displayStatus, statusLabel, type DetailMonitor } from './monitors';

  // `now` is when `detail` arrived, which ends the chart's 24 hours. `onpause` pauses a running
  // monitor and resumes a paused one.
  let {
    detail,
    now,
    onpause,
    onedit,
    ondelete,
  }: { detail: DetailMonitor; now: number; onpause: () => void; onedit: () => void; ondelete: () => void } = $props();

  const status = $derived(displayStatus(detail));

  // Whole class names, so Tailwind finds them.
  const badge = {
    up: 'bg-status-up text-status-up-foreground',
    down: 'bg-status-down text-status-down-foreground',
    paused: 'bg-status-idle text-status-idle-foreground',
    pending: 'bg-status-idle text-status-idle-foreground',
  };
</script>

<section class="flex flex-col gap-4" data-testid="monitor-detail" aria-label="Monitor details">
  <div class="flex flex-col gap-1">
    <h2 class="truncate text-3xl font-semibold">{detail.name}</h2>
    <a
      href={detail.url}
      class="w-fit max-w-full truncate text-sm font-semibold text-accent-text underline underline-offset-2"
      onclick={(event) => {
        event.preventDefault();
        void openUrl(detail.url);
      }}>{detail.url}</a
    >
  </div>

  <div class="flex flex-wrap gap-2">
    <Button variant="outline" class="gap-1.5 rounded-full" onclick={onpause}>
      {#if detail.paused}
        <Play aria-hidden="true" />
        <span>Resume</span>
      {:else}
        <Pause aria-hidden="true" />
        <span>Pause</span>
      {/if}
    </Button>
    <Button variant="secondary" class="gap-1.5 rounded-full" onclick={onedit}>
      <SquarePen aria-hidden="true" />
      <span>Edit</span>
    </Button>
    <Button variant="destructive" class="gap-1.5 rounded-full" onclick={ondelete}>
      <Trash2 aria-hidden="true" />
      <span>Delete</span>
    </Button>
  </div>

  <Card class="flex flex-row items-center gap-4 p-5">
    <div class="flex min-w-0 flex-1 flex-col gap-3">
      <HeartbeatBar beats={detail.beats_24h} barWidth={7} gap={4} />
      <p class="text-xs text-muted-foreground">{checkEvery(detail.interval_s)}</p>
    </div>
    <span data-testid="monitor-status" class="shrink-0 rounded-full px-5 py-1.5 text-xl font-bold {badge[status]}">
      {statusLabel[status]}
    </span>
  </Card>

  <Stats {detail} />
  <ResponseChart beats={detail.beats_24h} {now} />
</section>
