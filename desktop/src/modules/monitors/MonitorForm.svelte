<script lang="ts">
  import Check from '@lucide/svelte/icons/check';
  import Plus from '@lucide/svelte/icons/plus';
  import X from '@lucide/svelte/icons/x';
  import { untrack } from 'svelte';
  import { Button } from '$lib/components/ui/button/index.js';
  import * as Dialog from '$lib/components/ui/dialog/index.js';
  import { Input } from '$lib/components/ui/input/index.js';
  import { Label } from '$lib/components/ui/label/index.js';
  import { accentHex, accents, type AccentId } from '../../lib/accents';
  import { textOn } from '../../lib/contrast';
  import { errorField, errorMessage } from '../../lib/errors';
  import { dashboard } from '../dashboard/dashboard.svelte';
  import type { DetailMonitor, Tag } from '../dashboard/monitors';
  import { createMonitor, updateMonitor } from './api';
  import { changedFields, DEFAULT_INTERVAL, tagError, validateForm, type Field, type FormErrors } from './form';

  // `monitor` is the monitor to edit, or null to add one. A new form is mounted for each open.
  let { monitor = null, onclose }: { monitor?: DetailMonitor | null; onclose: () => void } = $props();

  const source = untrack(() => monitor);
  let name = $state(source?.name ?? '');
  let url = $state(source?.url ?? '');
  let interval = $state(source ? String(source.interval_s) : DEFAULT_INTERVAL);
  let tags = $state<Tag[]>(source ? source.tags.map((tag) => ({ ...tag })) : []);
  let tagName = $state('');
  let tagColour = $state<AccentId>('blue');

  // A message for each field the check or the Worker refused, and one for the whole form.
  let errors = $state<FormErrors>({});
  let formError = $state('');
  let saving = $state(false);

  const ids: Record<Field, string> = { name: 'monitor-name', url: 'monitor-url', interval_s: 'monitor-interval', tags: 'monitor-tags' };
  const describedBy = (field: Field) => (errors[field] ? `${ids[field]}-error` : undefined);

  function addTag() {
    const problem = tagError(tagName);
    if (problem) {
      errors = { ...errors, tags: problem };
      return;
    }
    tags = [...tags, { name: tagName.trim(), colour: tagColour }];
    tagName = '';
    errors = { ...errors, tags: undefined };
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (saving) return;
    formError = '';
    const { errors: found, input } = validateForm({ name, url, interval, tags });
    errors = found;
    if (!input) return;

    saving = true;
    try {
      if (source) {
        const patch = changedFields(
          { name: source.name, url: source.url, interval_s: source.interval_s, tags: source.tags },
          input,
        );
        if (Object.keys(patch).length > 0) await updateMonitor(source.id, patch);
      } else {
        await createMonitor(input);
      }
    } catch (e) {
      const field = errorField(e) as Field | undefined;
      if (field && field in ids) errors = { [field]: errorMessage(e) };
      else formError = errorMessage(e);
      saving = false;
      return;
    }
    await dashboard.refresh();
    onclose();
  }
</script>

<Dialog.Root open onOpenChange={(open) => !open && onclose()}>
  <Dialog.Content class="sm:max-w-lg">
    <Dialog.Header>
      <Dialog.Title>{source ? 'Edit monitor' : 'Add New Monitor'}</Dialog.Title>
      <Dialog.Description>
        {source ? 'Change what Toesig checks and how often.' : 'Toesig checks the address from the Worker, at the interval you choose.'}
      </Dialog.Description>
    </Dialog.Header>

    <form class="flex flex-col gap-4" onsubmit={save} novalidate>
      <div class="flex flex-col gap-1.5">
        <Label for={ids.name}>Name</Label>
        <Input
          id={ids.name}
          bind:value={name}
          aria-invalid={errors.name ? 'true' : undefined}
          aria-describedby={describedBy('name')}
        />
        {#if errors.name}<p id="{ids.name}-error" class="text-sm text-destructive">{errors.name}</p>{/if}
      </div>

      <div class="flex flex-col gap-1.5">
        <Label for={ids.url}>URL</Label>
        <Input
          id={ids.url}
          type="url"
          placeholder="https://"
          bind:value={url}
          aria-invalid={errors.url ? 'true' : undefined}
          aria-describedby={describedBy('url')}
        />
        {#if errors.url}<p id="{ids.url}-error" class="text-sm text-destructive">{errors.url}</p>{/if}
      </div>

      <div class="flex flex-col gap-1.5">
        <Label for={ids.interval_s}>Check every (seconds)</Label>
        <Input
          id={ids.interval_s}
          inputmode="numeric"
          bind:value={interval}
          aria-invalid={errors.interval_s ? 'true' : undefined}
          aria-describedby={describedBy('interval_s')}
        />
        {#if errors.interval_s}<p id="{ids.interval_s}-error" class="text-sm text-destructive">{errors.interval_s}</p>{/if}
      </div>

      <fieldset class="flex flex-col gap-2">
        <legend class="mb-1.5 text-sm font-medium">Tags</legend>

        {#if tags.length > 0}
          <ul class="flex flex-wrap gap-1.5">
            {#each tags as tag, i (i)}
              <li
                class="flex items-center gap-1 rounded-full py-0.5 pl-2.5 pr-1 text-xs font-medium"
                style:background-color={accentHex(tag.colour)}
                style:color={textOn(accentHex(tag.colour))}
              >
                <span>{tag.name}</span>
                <button
                  type="button"
                  class="rounded-full p-0.5 hover:bg-black/15"
                  aria-label="Remove tag {tag.name}"
                  onclick={() => (tags = tags.filter((_, index) => index !== i))}
                >
                  <X aria-hidden="true" class="size-3" />
                </button>
              </li>
            {/each}
          </ul>
        {/if}

        <div class="flex items-center gap-2">
          <Input
            id="monitor-tag-name"
            aria-label="Tag name"
            placeholder="New tag"
            bind:value={tagName}
            aria-invalid={errors.tags ? 'true' : undefined}
            aria-describedby={describedBy('tags')}
            onkeydown={(event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              addTag();
            }}
          />
          <Button type="button" variant="secondary" class="shrink-0 gap-1" onclick={addTag}>
            <Plus aria-hidden="true" />
            <span>Add tag</span>
          </Button>
        </div>

        <div role="group" aria-label="Tag colour" class="flex flex-wrap gap-2">
          {#each accents as accent (accent.id)}
            {@const chosen = tagColour === accent.id}
            <button
              type="button"
              aria-label={accent.name}
              aria-pressed={chosen}
              title={accent.name}
              class={[
                'flex size-6 items-center justify-center rounded-full',
                chosen && 'ring-2 ring-foreground ring-offset-2 ring-offset-popover',
              ]}
              style:background-color={accent.hex}
              onclick={() => (tagColour = accent.id)}
            >
              {#if chosen}<Check aria-hidden="true" class="size-3.5 text-white" />{/if}
            </button>
          {/each}
        </div>
        {#if errors.tags}<p id="{ids.tags}-error" class="text-sm text-destructive">{errors.tags}</p>{/if}
      </fieldset>

      {#if formError}
        <p role="alert" class="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {formError}
        </p>
      {/if}

      <Dialog.Footer>
        <Button type="button" variant="outline" onclick={onclose}>Cancel</Button>
        <Button type="submit" disabled={saving}>Save</Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
