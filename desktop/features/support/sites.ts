import { createServer, type IncomingMessage, type Server } from 'node:http';
import { SITES_PORT } from './constants';

// Two things in one small server, for the end-to-end runs.
//
// Test sites. Any path under /site/ answers 200, or the status a scenario set for it with
// POST /control/status?path=/site/a&status=503. The Worker checks these as monitors.
//
// A fake ntfy. POST /ntfy records the push the Worker sends, and GET /control/pushes lists
// them. DELETE /control/pushes forgets them. POST /control/reset restores every site and
// forgets the pushes.

export type RecordedPush = {
  title: string | null;
  priority: string | null;
  tags: string | null;
  authorization: string | null;
  body: string;
};

const statuses = new Map<string, number>();
let pushes: RecordedPush[] = [];

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

const header = (request: IncomingMessage, name: string) => {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : (value ?? null);
};

export function startSites(): Promise<Server> {
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', `http://127.0.0.1:${SITES_PORT}`);
    const send = (status: number, body = '', type = 'text/plain') => {
      response.writeHead(status, { 'Content-Type': type });
      response.end(body);
    };

    if (url.pathname.startsWith('/site/')) {
      const status = statuses.get(url.pathname) ?? 200;
      return send(status, status < 300 ? 'ok' : 'down');
    }

    if (url.pathname === '/ntfy' && request.method === 'POST') {
      pushes.push({
        title: header(request, 'title'),
        priority: header(request, 'priority'),
        tags: header(request, 'tags'),
        authorization: header(request, 'authorization'),
        body: await readBody(request),
      });
      return send(200, 'ok');
    }

    if (url.pathname === '/control/status' && request.method === 'POST') {
      statuses.set(url.searchParams.get('path') ?? '', Number(url.searchParams.get('status')));
      return send(204);
    }
    if (url.pathname === '/control/pushes' && request.method === 'GET') {
      return send(200, JSON.stringify(pushes), 'application/json');
    }
    if (url.pathname === '/control/pushes' && request.method === 'DELETE') {
      pushes = [];
      return send(204);
    }
    if (url.pathname === '/control/reset' && request.method === 'POST') {
      statuses.clear();
      pushes = [];
      return send(204);
    }
    return send(404, 'not found');
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(SITES_PORT, '127.0.0.1', () => resolve(server));
  });
}
