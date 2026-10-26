<script lang="ts">
  import { accentHex } from '../../lib/accents';
  import { textOn } from '../../lib/contrast';
  import { cn } from '$lib/utils.js';
  import HeartbeatBar from './HeartbeatBar.svelte';
  import { displayStatus, formatUptime, type ListMonitor } from './monitors';

  let { monitor, selected, onselect }: { monitor: ListMonitor; selected: boolean; onselect: (id: number) => void } = $props();

  const status = $derived(displayStatus(monitor));

  // Whole class names, so Tailwind finds them.
  const badge = {
    up: 'bg-status-up text-status-up-foreground',
    down: 'bg-status-down text-status-down-foreground',
    paused: 'bg-status-idle text-status-idle-foreground',
    pending: 'bg-status-idle text-status-idle-foreground',
  };
</script>

<button
  type="button"
  data-testid="monitor-row"
  aria-pressed={selected}
  class={cn(
    'flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-muted',
    selected && 'bg-muted',
  )}
  onclick={() => onselect(monitor.id)}
>
  <span
    data-testid="uptime-badge"
    data-status={status}
    class="min-w-14 shrink-0 rounded-full px-2 py-0.5 text-center text-xs font-semibold {badge[status]}"
  >
    {formatUptime(monitor.uptime_24h)}
  </span>

  <span class="flex min-w-0 flex-1 flex-col items-start gap-1">
    <span class="w-full truncate text-sm font-medium" data-testid="monitor-name">{monitor.name}</span>
    {#if monitor.tags.length > 0}
      <span class="flex flex-wrap gap-1">
        {#each monitor.tags as tag (tag.name)}
          <span
            class="rounded-full px-2 py-0.5 text-xs font-medium"
            style:background-color={accentHex(tag.colour)}
            style:color={textOn(accentHex(tag.colour))}
          >
            {tag.name}
          </span>
        {/each}
      </span>
    {/if}
  </span>

  <span class="w-28 shrink-0">
    <HeartbeatBar beats={monitor.beats} barWidth={5} gap={3} />
  </span>
</button>
