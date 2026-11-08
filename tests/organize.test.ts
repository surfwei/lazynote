import { createServer } from 'node:http';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { mkdtemp, mkdir, readFile, writeFile, rm, utimes } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { Workspace } from '../src/workspace.ts';

const execute = promisify(execFile);

test('真实整理命令按明确日期归档并保留文章名，重复执行不产生额外模型费用，API 失败不覆盖旧归档', async () => {
  const root = await mkdtemp(join(tmpdir(), 'lazynote-cli-'));
  let requests = 0;
  let unavailable = false;
  const model = createServer((_req, res) => {
    requests++;
    res.setHeader('Content-Type', 'application/json');
    if (unavailable) { res.statusCode = 503; res.end('{"error":"unavailable"}'); return; }
    res.end(JSON.stringify({ choices: [{ message: { content: '{"tags":["阅读","个人记录"]}' } }] }));
  });
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  const env = {
    ...process.env, LAZYNOTE_ROOT: root, OPENAI_API_KEY: 'local-contract-fixture', OPENAI_MODEL: 'fixture',
    OPENAI_BASE_URL: `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`,
  };
  const run = () => execute(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'organize'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)), env,
  });
  try {
    await mkdir(join(root, 'articles/inbox'), { recursive: true });
    await writeFile(join(root, 'inbox.md'), '## 2026-10-31 阅读\n\n原始读书记录。\n');
    await writeFile(join(root, 'articles/inbox/我自己起的名字.md'), '---\ndate: 2026-10-30\n---\n\n我写的文章正文。\n');
    await run();
    const notePath = join(root, 'archive/notes/2026/10/31.md');
    const articlePath = join(root, 'archive/articles/2026/10/我自己起的名字.md');
    const originalArchive = await readFile(notePath, 'utf8');
    expect(originalArchive).toContain('原始读书记录。');
    expect(await readFile(articlePath, 'utf8')).toContain('我写的文章正文。');
    expect(await readFile(join(root, 'articles/inbox/我自己起的名字.md'), 'utf8')).toContain('我写的文章正文。');
    expect(requests).toBe(2);
    await utimes(join(root, 'inbox.md'), new Date('2040-01-01'), new Date('2040-01-01'));
    await run();
    expect(requests).toBe(2);
    expect(await readFile(notePath, 'utf8')).toBe(originalArchive);
    unavailable = true;
    await writeFile(join(root, 'inbox.md'), (await readFile(join(root, 'inbox.md'), 'utf8')).replace('原始读书记录。', '修改后的读书记录。'));
    await expect(run()).rejects.toMatchObject({ code: 1 });
    expect(await readFile(notePath, 'utf8')).toBe(originalArchive);
    const snapshot = await new Workspace(root).snapshot();
    const note = snapshot.records.find(record => record.kind === 'note')!;
    expect(note.status).toBe('error');
    expect(note.content).toContain('修改后的读书记录。');
  } finally {
    const closed = Promise.withResolvers<void>();
    model.close(error => error ? closed.reject(error) : closed.resolve());
    await closed.promise;
    await rm(root, { recursive: true, force: true });
  }
}, 20_000);
