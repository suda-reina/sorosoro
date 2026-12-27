import express from 'express';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from './app.js';
import { openDatabase } from './db.js';

const port = Number(process.env.PORT ?? 8787);
if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  throw new Error(`Invalid PORT: ${process.env.PORT}`);
}
const dbPath = process.env.DATABASE_PATH ?? join(process.cwd(), 'data', 'sorosoro.sqlite');
const db = openDatabase(dbPath);
const app = createApp(db);

const clientDir = join(process.cwd(), 'dist');
if (existsSync(clientDir)) {
  app.use(express.static(clientDir));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) {
      next();
      return;
    }
    res.sendFile(join(clientDir, 'index.html'));
  });
}

const server = app.listen(port, '0.0.0.0', () => {
  console.log(`sorosoro server listening on port ${port}`);
});

function shutdown(signal: string) {
  console.log(`${signal} received, shutting down`);
  server.close(() => {
    db.close();
    process.exit(0);
  });
  // Do not hang forever on keep-alive connections during a redeploy.
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
