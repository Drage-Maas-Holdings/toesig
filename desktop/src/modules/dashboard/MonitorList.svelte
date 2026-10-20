<script lang="ts">
  import Search from '@lucide/svelte/icons/search';
  import { Input } from '$lib/components/ui/input/index.js';
  import MonitorRow from './MonitorRow.svelte';
  import type { ListMonitor } from './monitors';

  let {
    monitors,
    selectedId,
    search = $bindable(),
    onselect,
  }: { monitors: ListMonitor[]; selectedId: number | null; search: string; onselect: (id: number) => void } = $props();
</script>

<div class="flex min-h-0 flex-1 flex-col rounded-xl bg-card" data-testid="monitor-list">
  <div class="relative p-3">
    <Search aria-hidden="true" class="absolute left-5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
    <Input type="search" aria-label="Search monitors" placeholder="Search..." class="rounded-full pl-8" bind:value={search} />
  </div>

  {#if monitors.length === 0}
    <p class="px-4 pb-4 text-sm text-muted-foreground">No monitors match your search.</p>
  {:else}
    <ul class="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
      {#each monitors as monitor (monitor.id)}
        <li>
          <MonitorRow {monitor} selected={monitor.id === selectedId} {onselect} />
        </li>
      {/each}
    </ul>
  {/if}
</div>
