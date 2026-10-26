export type Screen = 'dashboard' | 'settings';

// Lives in memory only. `startApp` picks the screen the app opens on.
let screen = $state<Screen>('settings');

export const navigation = {
  get screen() {
    return screen;
  },

  open(next: Screen) {
    screen = next;
  },
};
