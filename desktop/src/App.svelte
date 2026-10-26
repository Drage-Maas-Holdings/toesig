<script lang="ts">
  import AppHeader from './components/AppHeader.svelte';
  import { navigation } from './lib/navigation.svelte';
  import { screenTransition } from './lib/motion';
  import Dashboard from './modules/dashboard/Dashboard.svelte';
  import SettingsPage from './modules/settings/SettingsPage.svelte';
</script>

<main class="flex h-screen w-screen flex-col overflow-hidden bg-background text-foreground" data-testid="app-shell">
  <AppHeader screen={navigation.screen} onselect={(screen) => navigation.open(screen)} />

  <!-- Both screens are absolutely positioned, so the outgoing one can fade out
       over the incoming one. -->
  <div class="relative min-h-0 flex-1">
    {#key navigation.screen}
      <div class="absolute inset-0 overflow-y-auto" transition:screenTransition>
        {#if navigation.screen === 'dashboard'}
          <Dashboard />
        {:else}
          <SettingsPage />
        {/if}
      </div>
    {/key}
  </div>
</main>
