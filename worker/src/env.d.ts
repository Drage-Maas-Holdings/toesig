// Secrets. `wrangler types` writes the bindings from wrangler.jsonc (worker-configuration.d.ts).
declare namespace Cloudflare {
  interface Env {
    ADMIN_API_TOKEN: string;
    PUSHOVER_TOKEN: string;
    PUSHOVER_USER: string;
  }
}
