<script lang="ts">
  import { onMount } from 'svelte';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Input } from '$lib/components/ui/input/index.js';
  import { Label } from '$lib/components/ui/label/index.js';
  import { connection } from '../../lib/connection.svelte';
  import { errorMessage } from '../../lib/errors';
  import { settings } from '../../lib/settings.svelte';
  import { api, saveKey } from '../../lib/worker';

  let url = $state(settings.workerUrl);
  // The key is typed here once. It is cleared as soon as the save call returns,
  // and nothing ever sends it back to the page.
  let key = $state('');
  let busy = $state(false);
  let checking = $state(false);
  let connected = $state(false);
  let error = $state('');

  const canSave = $derived(url.trim() !== '' && (key.trim() !== '' || connection.keySaved === true));

  // Trims the address, and the slashes at its end, so every path joins with one.
  const normalise = (value: string) => value.trim().replace(/\/+$/, '');

  // A saved connection is checked when the page opens, so the page shows whether it works.
  onMount(async () => {
    if (!connection.configured) return;
    checking = true;
    try {
      await api(settings.workerUrl, 'GET', '/monitors');
      connected = true;
    } catch (e) {
      error = errorMessage(e);
    } finally {
      checking = false;
    }
  });

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (busy || !canSave) return;

    const baseUrl = normalise(url);
    connected = false;
    if (!/^https?:\/\/\S+$/i.test(baseUrl)) {
      error = 'Enter a Worker URL that starts with http:// or https://.';
      return;
    }

    busy = true;
    error = '';
    try {
      // The key is saved first, because the backend reads it from the keyring
      // for the check. The address is kept only once the Worker accepts the key.
      if (key.trim()) {
        await saveKey(key.trim());
        connection.markKeySaved();
      }
      await api(baseUrl, 'GET', '/monitors');
      await settings.setWorkerUrl(baseUrl);
      url = baseUrl;
      connected = true;
    } catch (e) {
      error = errorMessage(e);
    } finally {
      key = '';
      busy = false;
    }
  }
</script>

<section class="flex flex-col gap-3">
  <h3 id="connection-label" class="text-sm font-medium text-muted-foreground">Connection</h3>

  <form class="flex flex-col gap-3" aria-labelledby="connection-label" onsubmit={save}>
    <div class="flex flex-col gap-1.5">
      <Label for="worker-url">Worker URL</Label>
      <Input
        id="worker-url"
        type="text"
        inputmode="url"
        autocomplete="off"
        spellcheck="false"
        placeholder="https://toesig.your-name.workers.dev"
        bind:value={url}
      />
    </div>

    <div class="flex flex-col gap-1.5">
      <Label for="admin-api-key">Admin API key</Label>
      <Input
        id="admin-api-key"
        type="password"
        autocomplete="off"
        spellcheck="false"
        placeholder={connection.keySaved ? 'Saved. Type a new key to replace it.' : 'Paste the admin API key'}
        bind:value={key}
      />
    </div>

    <div class="flex items-center gap-3">
      <Button type="submit" disabled={busy || !canSave}>Save</Button>
      {#if connected}
        <p role="status" class="text-sm">Connected</p>
      {:else if busy || checking}
        <p role="status" class="text-sm text-muted-foreground">Checking the connection…</p>
      {/if}
    </div>
  </form>

  {#if error}
    <p role="alert" class="text-sm text-destructive">{error}</p>
  {/if}

  {#if connection.error}
    <p role="alert" class="text-sm text-destructive">{connection.error}</p>
    <Button variant="secondary" class="self-start" onclick={() => connection.load()}>Retry</Button>
  {/if}
</section>
