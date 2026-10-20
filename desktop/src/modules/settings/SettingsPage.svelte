<script lang="ts">
  import Appearance from './Appearance.svelte';
  import Connection from './Connection.svelte';
</script>

<section class="mx-auto flex max-w-xl flex-col gap-8 px-6 pb-6 pt-4" data-testid="settings-page">
  <h1 class="text-2xl font-semibold">Settings</h1>
  <Connection />
  <Appearance />
</section>
