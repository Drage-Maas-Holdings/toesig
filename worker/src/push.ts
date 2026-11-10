const TIMEOUT_MS = 10_000;

/** Pushover's limit for a message, in code points. */
export const MESSAGE_LIMIT = 1_024;

export interface Push {
  title: string;
  body: string;
  priority: 'default' | 'high';
}

/** The error text with the secrets taken out. */
function scrub(err: unknown, env: Cloudflare.Env): string {
  let text = err instanceof Error ? err.message : String(err);
  for (const secret of [env.PUSHOVER_TOKEN, env.PUSHOVER_USER]) {
    if (secret) text = text.replaceAll(secret, '[secret]');
  }
  return text;
}

/** Cuts a message to Pushover's limit, ending with an ellipsis when it was too long. */
function cut(text: string): string {
  const codePoints = Array.from(text);
  if (codePoints.length <= MESSAGE_LIMIT) return text;
  return `${codePoints.slice(0, MESSAGE_LIMIT - 1).join('')}…`;
}

/** Pushover's `errors` text from a refused answer, or the body as it came. */
async function refusalText(response: Response): Promise<string> {
  const text = await response.text();
  try {
    const errors = (JSON.parse(text) as { errors?: unknown }).errors;
    if (Array.isArray(errors) && errors.length > 0) return errors.join('; ');
  } catch {
    // Not JSON, so the body is all there is.
  }
  return text;
}

/** Posts a push to Pushover. A failure is logged and not retried, and never reaches the caller. */
export async function sendPush(env: Cloudflare.Env, push: Push): Promise<void> {
  const body = new URLSearchParams({
    token: env.PUSHOVER_TOKEN,
    user: env.PUSHOVER_USER,
    title: push.title,
    message: cut(push.body),
    priority: push.priority === 'high' ? '1' : '0',
  });

  try {
    const response = await globalThis.fetch(env.PUSHOVER_API_URL, {
      method: 'POST',
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.ok) {
      await response.body?.cancel();
      return;
    }
    if (response.status === 429) {
      await response.body?.cancel();
      console.error("pushover answered 429: the month's Pushover quota is used up");
      return;
    }
    console.error(`pushover answered ${response.status}: ${scrub(await refusalText(response), env)}`);
  } catch (err) {
    console.error(`pushover push failed: ${scrub(err, env)}`);
  }
}
