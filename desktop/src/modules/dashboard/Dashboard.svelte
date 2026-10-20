<script lang="ts">
  import { onMount } from 'svelte';
  import Plus from '@lucide/svelte/icons/plus';
  import { Button } from '$lib/components/ui/button/index.js';
  import { dashboard } from './dashboard.svelte';
  import MonitorDetail from './MonitorDetail.svelte';
  import MonitorList from './MonitorList.svelte';

  // Loads now, then every 30 seconds, until the person leaves the dashboard.
  onMount(() => dashboard.start());
</script>

<section class="flex h-full flex-col gap-3 px-6 pb-6 pt-4" data-testid="dashboard-page" aria-label="Dashboard">
  {#if dashboard.error}
    <p role="alert" class="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
      {dashboard.error}
    </p>
  {/if}

  <div class="grid min-h-0 flex-1 grid-cols-[minmax(17rem,22rem)_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] gap-4">
    <div class="flex min-h-0 flex-col gap-3">
      <!-- The next sub-issue connects this button. -->
      <Button class="w-fit gap-1.5 rounded-full">
        <Plus aria-hidden="true" />
        <span>Add New Monitor</span>
      </Button>

      {#if dashboard.loaded && dashboard.monitors.length > 0}
        <MonitorList
          monitors={dashboard.visible}
          selectedId={dashboard.selectedId}
          bind:search={dashboard.search}
          onselect={(id) => dashboard.select(id)}
        />
      {/if}
    </div>

    <div class="min-h-0 overflow-y-auto">
      {#if dashboard.detail}
        <MonitorDetail detail={dashboard.detail} now={dashboard.detailAt} />
      {:else if dashboard.loaded && dashboard.monitors.length === 0}
        <p class="pt-2 text-muted-foreground" data-testid="empty-state">
          No monitors yet. Choose Add New Monitor to start watching a site.
        </p>
      {:else if dashboard.loaded && dashboard.selectedId === null}
        <p class="pt-2 text-muted-foreground">Select a monitor to see its details.</p>
      {/if}
    </div>
  </div>
</section>
