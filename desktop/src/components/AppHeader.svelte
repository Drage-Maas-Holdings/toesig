<script lang="ts">
  import LayoutDashboard from '@lucide/svelte/icons/layout-dashboard';
  import List from '@lucide/svelte/icons/list';
  import SettingsIcon from '@lucide/svelte/icons/settings';
  import { Button } from '$lib/components/ui/button/index.js';
  import type { Screen } from '../lib/navigation.svelte';
  import Logo from './Logo.svelte';

  let { screen, onselect }: { screen: Screen; onselect: (screen: Screen) => void } = $props();
</script>

<header class="flex shrink-0 items-center justify-between px-6 pt-5" data-testid="app-header">
  <Logo />

  <nav aria-label="Main" class="flex items-center gap-2">
    <!-- Disabled for now. A later issue turns it into the SSH section. -->
    <Button variant="secondary" size="sm" disabled class="gap-1.5 rounded-full">
      <List aria-hidden="true" class="size-4" />
      <span>Status Page</span>
    </Button>
    <Button
      variant={screen === 'dashboard' ? 'default' : 'ghost'}
      size="sm"
      aria-current={screen === 'dashboard' ? 'page' : undefined}
      class="gap-1.5 rounded-full"
      onclick={() => onselect('dashboard')}
    >
      <LayoutDashboard aria-hidden="true" class="size-4" />
      <span>Dashboard</span>
    </Button>
    <Button
      variant={screen === 'settings' ? 'default' : 'ghost'}
      size="sm"
      aria-current={screen === 'settings' ? 'page' : undefined}
      class="gap-1.5 rounded-full"
      onclick={() => onselect('settings')}
    >
      <SettingsIcon aria-hidden="true" class="size-4" />
      <span>Settings</span>
    </Button>
  </nav>
</header>
