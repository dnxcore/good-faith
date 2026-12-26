// The page is served by a dev server that can read files. It must not serve the local keys.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createServer as createVite } from 'vite';
import { afterAll, beforeAll, expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));
const folder = join(root, '.testnet-probe');
const secret = 'PROBE-SECRET-MUST-NOT-BE-SERVED';
let close: () => Promise<void>;
let origin: string;

beforeAll(async () => {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'keys.json'), JSON.stringify({ sponsor: secret }));
  const app = express();
  const http = createServer(app);
  const vite = await createVite({
    configFile: join(root, 'web', 'vite.config.ts'),
    server: { middlewareMode: true, hmr: false },
    appType: 'spa',
    logLevel: 'silent',
  });
  app.use(vite.middlewares);
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  close = async () => {
    await vite.close();
    http.close();
  };
}, 60_000);

afterAll(async () => {
  await close();
  rmSync(folder, { recursive: true, force: true });
});

it('serves the page but never the key file', async () => {
  const page = await (await fetch(`${origin}/inbox`)).text();
  expect(page).toContain('<div id="root">');
  for (const path of [`/@fs${folder}/keys.json`, `/@fs${folder}/keys.json?raw`, '/../.testnet-probe/keys.json']) {
    const response = await fetch(origin + path);
    expect(await response.text()).not.toContain(secret);
  }
});
