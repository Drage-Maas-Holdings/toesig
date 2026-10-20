import { describe, expect, it, vi } from 'vitest';
import { createRawSnippet } from 'svelte';
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import ConfirmDialog from './ConfirmDialog.svelte';

const body = createRawSnippet(() => ({ render: () => '<p>This cannot be undone.</p>' }));

function open(overrides: Record<string, unknown> = {}) {
  const onconfirm = vi.fn();
  const oncancel = vi.fn();
  render(ConfirmDialog, { title: 'Delete "Buy milk"?', confirmLabel: 'Delete', onconfirm, oncancel, children: body, ...overrides });
  return { onconfirm, oncancel };
}

describe('ConfirmDialog', () => {
  it('shows the title and the message in a modal alert dialog', () => {
    open();

    const dialog = screen.getByRole('alertdialog', { name: 'Delete "Buy milk"?' });
    expect(dialog.getAttribute('data-slot')).toBe('alert-dialog-content');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.textContent).toContain('This cannot be undone.');
  });

  it('confirms with the confirm button', async () => {
    const { onconfirm, oncancel } = open();

    await fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    expect(onconfirm).toHaveBeenCalledOnce();
    expect(oncancel).not.toHaveBeenCalled();
  });

  it('cancels with the cancel button', async () => {
    const { onconfirm, oncancel } = open();

    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(oncancel).toHaveBeenCalledOnce();
    expect(onconfirm).not.toHaveBeenCalled();
  });

  it('puts the focus on Cancel, so Enter never deletes by accident', async () => {
    open();

    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' })));
  });

  it('cancels on Escape and keeps the key from reaching the shell', async () => {
    const { oncancel } = open();
    const reachedWindow = vi.fn();
    window.addEventListener('keydown', reachedWindow);

    await fireEvent.keyDown(screen.getByRole('button', { name: 'Cancel' }), { key: 'Escape' });
    window.removeEventListener('keydown', reachedWindow);

    expect(oncancel).toHaveBeenCalledOnce();
    expect(reachedWindow).not.toHaveBeenCalled();
  });

  it('keeps the arrow keys and Backspace from reaching the shell', async () => {
    open();
    const reachedWindow = vi.fn();
    window.addEventListener('keydown', reachedWindow);

    for (const key of ['ArrowUp', 'ArrowDown', 'Backspace']) {
      await fireEvent.keyDown(screen.getByRole('button', { name: 'Cancel' }), { key });
    }
    window.removeEventListener('keydown', reachedWindow);

    expect(reachedWindow).not.toHaveBeenCalled();
  });

  it('uses "Confirm" when no label is given', () => {
    open({ confirmLabel: undefined });

    expect(screen.getByRole('button', { name: 'Confirm' })).toBeTruthy();
  });
});
