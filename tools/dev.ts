import { createServer as createViteServer } from 'vite';
import { createLastlightServer } from '../server/index';

const apiPort = Number(process.env.LASTLIGHT_API_PORT ?? 3000);
const clientPort = Number(process.env.LASTLIGHT_CLIENT_PORT ?? 5180);
const app = await createLastlightServer({
  port: apiPort,
  staticDir: null,
  publicOrigin: [`http://localhost:${clientPort}`, `http://127.0.0.1:${clientPort}`],
  ownerUsername: process.env.LASTLIGHT_OWNER_USERNAME ?? 'parent',
  ownerPassword: process.env.LASTLIGHT_OWNER_PASSWORD ?? 'lastlight-dev',
});
await app.listen();

const vite = await createViteServer({
  server: {
    port: clientPort,
    open: true,
    proxy: {
      '/api': `http://127.0.0.1:${apiPort}`,
      '/ws': { target: `ws://127.0.0.1:${apiPort}`, ws: true },
    },
  },
});
await vite.listen();
vite.printUrls();

let stopping = false;
const stop = async (): Promise<void> => {
  if (stopping) return;
  stopping = true;
  await vite.close();
  await app.close();
};
process.once('SIGINT', () => void stop().then(() => process.exit(0)));
process.once('SIGTERM', () => void stop().then(() => process.exit(0)));
