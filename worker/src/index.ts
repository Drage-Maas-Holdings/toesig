import { handleRequest } from './api';
import { runCron } from './cron';

export default {
  fetch: (request, env) => handleRequest(request, env),
  scheduled: (controller, env) => runCron(env, controller.scheduledTime),
} satisfies ExportedHandler<Cloudflare.Env>;
