import pkg from '../package.json';
import { addListFigures, getDetail } from './figures';
import {
  createMonitor,
  deleteMonitor,
  getMonitor,
  listMonitors,
  MAX_MONITORS,
  updateMonitor,
  ValidationError,
  validateCreate,
  validatePatch,
} from './monitors';

// The desktop app's webview (`tauri://localhost`) and a local dev server on any port. Never `*`.
const ALLOWED_ORIGIN = /^(?:tauri:\/\/localhost|http:\/\/localhost(?::\d+)?)$/;

const encoder = new TextEncoder();

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

const nowSeconds = () => Math.floor(Date.now() / 1000);

const notFound = () => json({ error: 'not_found' }, 404);
const methodNotAllowed = () => json({ error: 'method_not_allowed' }, 405);

function allowedOrigin(request: Request): string | null {
  const origin = request.headers.get('Origin');
  return origin && ALLOWED_ORIGIN.test(origin) ? origin : null;
}

function withCors(request: Request, response: Response): Response {
  const origin = allowedOrigin(request);
  if (origin) {
    response.headers.set('Access-Control-Allow-Origin', origin);
    response.headers.append('Vary', 'Origin');
  }
  return response;
}

function preflight(request: Request): Response {
  const response = new Response(null, { status: 204 });
  if (allowedOrigin(request)) {
    response.headers.set('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    response.headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    response.headers.set('Access-Control-Max-Age', '86400');
  }
  return response;
}

/** Compares the Bearer token with the secret in constant time. The lengths must match first. */
function authorised(request: Request, secret: string): boolean {
  const match = /^Bearer\s+(.+)$/i.exec(request.headers.get('Authorization') ?? '');
  if (!match || !secret) return false;
  const given = encoder.encode(match[1]);
  const expected = encoder.encode(secret);
  return given.byteLength === expected.byteLength && crypto.subtle.timingSafeEqual(given, expected);
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  const message = 'Send the details as a JSON object.';
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new ValidationError('body', message);
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new ValidationError('body', message);
  return body as Record<string, unknown>;
}

async function route(request: Request, env: Cloudflare.Env): Promise<Response> {
  const { pathname } = new URL(request.url);
  const method = request.method;

  if (method === 'OPTIONS') return preflight(request);

  if (pathname === '/health') {
    return method === 'GET' ? json({ status: 'ok', version: pkg.version }) : methodNotAllowed();
  }

  if (!authorised(request, env.ADMIN_API_TOKEN)) return json({ error: 'unauthorized' }, 401);

  if (pathname === '/monitors') {
    if (method === 'GET') {
      const monitors = await addListFigures(env.DB, await listMonitors(env.DB), nowSeconds());
      return json({ monitors, limit: MAX_MONITORS });
    }
    if (method === 'POST') {
      const monitor = await createMonitor(env.DB, validateCreate(await readBody(request)));
      return monitor
        ? json(monitor, 201)
        : json({ error: 'limit', message: `Toesig is limited to ${MAX_MONITORS} monitors.` }, 409);
    }
    return methodNotAllowed();
  }

  const one = /^\/monitors\/(\d{1,15})$/.exec(pathname);
  if (one) {
    const id = Number(one[1]);
    if (method === 'GET') {
      const monitor = await getDetail(env.DB, id, nowSeconds());
      return monitor ? json(monitor) : notFound();
    }
    if (method === 'PATCH') {
      const existing = await getMonitor(env.DB, id);
      if (!existing) return notFound();
      const updated = await updateMonitor(env.DB, existing, validatePatch(await readBody(request)));
      return updated ? json(updated) : notFound();
    }
    if (method === 'DELETE') {
      return (await deleteMonitor(env.DB, id)) ? new Response(null, { status: 204 }) : notFound();
    }
    return methodNotAllowed();
  }

  return notFound();
}

export async function handleRequest(request: Request, env: Cloudflare.Env): Promise<Response> {
  try {
    return withCors(request, await route(request, env));
  } catch (err) {
    if (err instanceof ValidationError) {
      return withCors(request, json({ error: 'invalid', field: err.field, message: err.message }, 400));
    }
    console.error(err);
    return withCors(request, json({ error: 'internal' }, 500));
  }
}
