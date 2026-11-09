import express, { type ErrorRequestHandler } from 'express';
import { Workspace, WorkspaceError } from './workspace.ts';

export function createApplication(workspace: Workspace) {
  const app = express();
  app.disable('x-powered-by');
  app.use('/api', (req, res, next) => {
    const host = req.get('host') || '';
    try {
      const target = new URL(`http://${host}`);
      if (!['localhost', '127.0.0.1', '[::1]'].includes(target.hostname)) throw new Error();
      const origin = req.get('origin');
      if (origin && new URL(origin).origin !== target.origin) throw new Error();
      if (req.get('sec-fetch-site') === 'cross-site') throw new Error();
    } catch { res.status(403).json({ error: '仅允许本机同源访问' }); return; }
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      res.status(405).json({ error: '网页仅支持只读访问' });
      return;
    }
    next();
  });
  app.get('/api/workspace', async (_req, res) => { res.json(await workspace.snapshot()); });
  app.use('/api', (_req, res) => { res.status(404).json({ error: '接口不存在' }); });
  const errors: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
    if (error instanceof WorkspaceError) { res.status(error.status).json({ error: error.message }); return; }
    console.error('本地文件读取失败', error instanceof Error ? error.message : '未知错误');
    res.status(500).json({ error: '本地文件读取失败，请检查终端输出与文件权限' });
  };
  app.use(errors);
  return app;
}
