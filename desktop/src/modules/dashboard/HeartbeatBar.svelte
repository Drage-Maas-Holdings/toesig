<script lang="ts">
  import { fitCount, heartbeatCells, type Beat } from './monitors';

  let { beats, barWidth = 6, gap = 4 }: { beats: Beat[]; barWidth?: number; gap?: number } = $props();

  let element = $state<HTMLElement>();
  let width = $state(0);

  // Shows as many bars as fit, so the bar is measured and measured again when it resizes.
  $effect(() => {
    const bar = element;
    if (!bar) return;
    width = bar.clientWidth;
    const observer = new ResizeObserver(() => (width = bar.clientWidth));
    observer.observe(bar);
    return () => observer.disconnect();
  });

  const cells = $derived(heartbeatCells(beats, fitCount(width, barWidth, gap)));

  // Whole class names, so Tailwind finds them.
  const fill = { up: 'bg-status-up', down: 'bg-status-down', none: 'bg-status-idle opacity-40' };
</script>

<div
  bind:this={element}
  role="img"
  aria-label="Recent checks"
  data-testid="heartbeat-bar"
  class="flex h-5 w-full min-w-0 justify-end overflow-hidden"
  style:gap="{gap}px"
>
  {#each cells as cell, i (i)}
    <span class="h-full shrink-0 rounded-full {fill[cell.kind]}" data-kind={cell.kind} title={cell.label} style:width="{barWidth}px"
    ></span>
  {/each}
</div>
