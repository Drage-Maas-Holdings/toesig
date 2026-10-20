import { describe, expect, it } from 'vitest';
import { navigation } from './navigation.svelte';

describe('navigation', () => {
  it('moves between the Dashboard and Settings', () => {
    navigation.open('dashboard');
    expect(navigation.screen).toBe('dashboard');
    navigation.open('settings');
    expect(navigation.screen).toBe('settings');
  });
});
