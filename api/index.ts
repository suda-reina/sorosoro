import type { IncomingMessage, ServerResponse } from 'node:http';
import { createApp } from '../server/app.js';
import { openDatabaseFromEnv } from '../server/db.js';

// Vercel serverless entrypoint. The Express app and DB connection are
// created once per warm instance and reused across invocations.
let appPromise: Promise<ReturnType<typeof createApp>> | undefined;

function getApp() {
  appPromise ??= openDatabaseFromEnv()
    .then((db) => createApp(db))
    .catch((error) => { appPromise = undefined; throw error; });
  return appPromise;
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  const app = await getApp();
  app(req as never, res as never);
}
