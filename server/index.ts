import express from 'express';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from './app.js';
import { openDatabase } from './db.js';

const port = Number(process.env.PORT ?? 8787);
const dbPath = process.env.DATABASE_PATH ?? join(process.cwd(), 'data', 'sorosoro.sqlite');
const db = openDatabase(dbPath);
const app = createApp(db);

const clientDir = join(process.cwd(), 'dist');
if (existsSync(clientDir)) {
  app.use(express.static(clientDir));
  app.get('*', (_req, res) => {
    res.sendFile(join(clientDir, 'index.html'));
  });
}

app.listen(port, () => {
  console.log(`sorosoro server listening on http://localhost:${port}`);
});
