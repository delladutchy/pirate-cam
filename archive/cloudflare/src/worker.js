// Pirate View archive Worker entry (Cloudflare Workers Free + R2). Logic: lib.js.
import { runHour } from './lib.js';

export default {
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(runHour(env, controller.scheduledTime, controller.cron));
  },
  // no public endpoint: workers_dev is off and there are no routes; this only answers if one is added
  async fetch() { return new Response('Not found', { status: 404 }); },
};
