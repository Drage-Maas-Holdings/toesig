// Secrets. `wrangler types` writes the bindings from wrangler.jsonc (worker-configuration.d.ts).
declare namespace Cloudflare {
  interface Env {
    ADMIN_API_TOKEN: string;
    NTFY_URL: string;
    NTFY_TOKEN?: string;
  }
}
