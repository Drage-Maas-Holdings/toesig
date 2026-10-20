import { handleRequest } from './api';

export default {
  fetch: (request, env) => handleRequest(request, env),
  // The checks arrive with the next sub-issue.
  async scheduled() {},
} satisfies ExportedHandler<Cloudflare.Env>;
