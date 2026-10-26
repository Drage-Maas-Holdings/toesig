import '@fontsource-variable/geist';
import './app.css';
import { mount } from 'svelte';
import App from './App.svelte';
import { startApp } from './lib/start';

if (import.meta.env.VITE_E2E) {
  await import('@wdio/tauri-plugin');
}

// Applies the saved theme and accent and picks the first screen before the first frame.
await startApp();

const target = document.getElementById('app');
if (!target) {
  throw new Error('Missing #app element');
}

export default mount(App, { target });
