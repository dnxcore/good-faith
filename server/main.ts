// The whole app in one process: the report address, the facilitator, the keeper and the page.
import { createServer } from 'node:http';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { createServer as createVite } from 'vite';
import { seed } from '../cli/seed.ts';
import { setup } from '../cli/setup.ts';
import { ROOT, localKey } from '../cli/state.ts';
import { assemble } from './assemble.ts';

const { values } = parseArgs({
  options: {
    port: { type: 'string', default: process.env.PORT ?? '5215' },
    strictPort: { type: 'boolean', default: false },
    seed: { type: 'boolean', default: false },
  },
});

const log = (line: string) => console.log(line);
const deployment = await setup(log);
const { app, startKeeper } = assemble(deployment, log);

const http = createServer(app);
const vite = await createVite({
  configFile: join(ROOT, 'web', 'vite.config.ts'),
  server: { middlewareMode: true, ws: { server: http } },
  appType: 'spa',
});
app.use(vite.middlewares);

/** Listen on this machine only. Without --strictPort, a busy port moves on to the next one. */
function listen(port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const failed = (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE' && !values.strictPort) resolve(listen(port + 1));
      else reject(error);
    };
    http.once('error', failed);
    http.listen(port, '127.0.0.1', () => {
      http.off('error', failed);
      resolve(port);
    });
  });
}

const port = await listen(Number(values.port));
const origin = `http://localhost:${port}`;

startKeeper();

if (values.seed) await seed(origin, deployment, log).catch((error: Error) => log(`seeding failed: ${error.message}`));

log(`
Good Faith is running on Stellar testnet.
  Contract         https://stellar.expert/explorer/testnet/contract/${deployment.contract}
  Page             ${origin}
  Report address   ${origin}/r/${deployment.demoInbox}
  Lena's inbox     ${origin}/inbox#signin=${localKey('maintainer').secret()}
                   (a throwaway testnet key; the part after # never leaves your browser)
`);
