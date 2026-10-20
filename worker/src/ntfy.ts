const TIMEOUT_MS = 10_000;

export interface Push {
  title: string;
  body: string;
  priority: 'default' | 'high';
  /** ntfy emoji short codes, comma separated. */
  tags: string;
}

/** HTTP headers carry Latin-1 only, so other text goes as an RFC 2047 encoded word, which ntfy decodes. */
function headerValue(text: string): string {
  if (/^[\x20-\x7e]*$/.test(text)) return text;
  let binary = '';
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return `=?UTF-8?B?${btoa(binary)}?=`;
}

/** The error text with the secrets taken out, since the topic URL is itself a secret. */
function scrub(err: unknown, env: Cloudflare.Env): string {
  let text = err instanceof Error ? err.message : String(err);
  for (const secret of [env.NTFY_URL, env.NTFY_TOKEN]) {
    if (secret) text = text.replaceAll(secret, '[secret]');
  }
  return text;
}

/** Posts a push to the ntfy topic. A failure is logged and not retried, and never reaches the caller. */
export async function sendPush(env: Cloudflare.Env, push: Push): Promise<void> {
  const headers: Record<string, string> = {
    Title: headerValue(push.title),
    Priority: push.priority,
    Tags: push.tags,
  };
  if (env.NTFY_TOKEN) headers.Authorization = `Bearer ${env.NTFY_TOKEN}`;

  try {
    const response = await globalThis.fetch(env.NTFY_URL, {
      method: 'POST',
      headers,
      body: push.body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await response.body?.cancel();
    if (!response.ok) console.error(`ntfy answered ${response.status}`);
  } catch (err) {
    console.error(`ntfy push failed: ${scrub(err, env)}`);
  }
}
