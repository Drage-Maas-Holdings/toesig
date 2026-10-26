import { connection } from './connection.svelte';
import { navigation } from './navigation.svelte';
import { settings } from './settings.svelte';

// Runs before the first frame: applies the saved theme and accent, then opens on
// the Dashboard when a Worker URL and a key are saved, and on Settings when not.
export async function startApp() {
  // If the store can't be read, index.html and app.css already give Dark and Blue.
  await settings.load().catch((error) => console.error('Could not load settings', error));
  await connection.load();
  navigation.open(connection.configured ? 'dashboard' : 'settings');
}
