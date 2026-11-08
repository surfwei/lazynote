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
    next();
  });
  app.use('/api', express.json({ limit: '1100kb' }));
  app.get('/api/workspace', async (_req, res) => { res.json(await workspace.snapshot()); });
  app.post('/api/records', async (req, res) => {
    if (!req.body || typeof req.body !== 'object') throw new WorkspaceError('请求内容不能为空');
    res.status(201).json(await workspace.create(req.body));
  });
  app.put('/api/records/:id', async (req, res) => {
    if (!req.body || typeof req.body.revision !== 'string') throw new WorkspaceError('缺少文件修订标识，请重新读取');
    res.json(await workspace.update(String(req.params.id), req.body.content, req.body.revision));
  });
  app.patch('/api/records/:id', async (req, res) => {
    if (!req.body || typeof req.body.revision !== 'string') throw new WorkspaceError('缺少文件修订标识，请重新读取');
    res.json(await workspace.toggle(String(req.params.id), req.body.done, req.body.revision));
  });
  app.use('/api', (_req, res) => { res.status(404).json({ error: '接口不存在' }); });
  const errors: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
    if (error instanceof WorkspaceError) { res.status(error.status).json({ error: error.message }); return; }
    const requestError = error as { type?: string; status?: number };
    if (requestError.type === 'entity.parse.failed') { res.status(400).json({ error: '请求内容不是合法 JSON' }); return; }
    if (requestError.status === 413) { res.status(413).json({ error: '内容过大，请分成较小的记录' }); return; }
    console.error('本地文件操作失败', error instanceof Error ? error.message : '未知错误');
    res.status(500).json({ error: '本地文件操作失败，请检查终端输出与文件权限；你的草稿仍保留' });
  };
  app.use(errors);
  return app;
}
