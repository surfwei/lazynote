import { once } from 'node:events';
import { createServer as createHttpServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { Workspace } from './workspace.ts';
import { createApplication } from './api.ts';
import { workspaceRoot } from './config.ts';

async function start() {
  const rawPort = process.env.LAZYNOTE_PORT || '5173';
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('LAZYNOTE_PORT 必须是 1–65535 的端口号');
  const workspace = new Workspace(workspaceRoot());
  await workspace.initialize();
  const app = createApplication(workspace);
  const server = createHttpServer(app);
  const vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    server: { middlewareMode: true, hmr: { server } },
    appType: 'spa',
  });
  app.use(vite.middlewares);
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  console.log(`懒记已启动：http://127.0.0.1:${port}`);
  console.log(`内容目录：${workspace.root}`);
  console.log('需要整理时另开终端执行：vp run organize');
  const stop = async () => {
    await vite.close();
    server.close();
    server.closeAllConnections();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
start().catch(error => {
  console.error(error instanceof Error ? error.message : '启动失败');
  process.exitCode = 1;
});
