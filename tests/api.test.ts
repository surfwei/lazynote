import { once } from 'node:events';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { expect, test } from 'vitest';
import { createApplication } from '../src/api.ts';
import { Workspace } from '../src/workspace.ts';

async function withApplication(action: (address: string, root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'lazynote-api-'));
  const store = new Workspace(root);
  await store.initialize();
  await writeFile(join(root, 'inbox.md'), '保留在源文件中的记录');
  await writeFile(join(root, 'tasks.md'), '- [ ] 只在文件中完成的事项');
  const server = createApplication(store).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try { await action(address, root); }
  finally {
    const completion = Promise.withResolvers<void>();
    server.close(error => error ? completion.reject(error) : completion.resolve());
    await completion.promise;
    await rm(root, { recursive: true, force: true });
  }
}

test('同源网页也不能新建、编辑、勾选或删除内容，源文件保持不变', async () => {
  await withApplication(async (address, root) => {
    const originalNote = await readFile(join(root, 'inbox.md'), 'utf8');
    const originalTasks = await readFile(join(root, 'tasks.md'), 'utf8');
    for (const [method, path, body] of [
      ['POST', '/api/records', { kind: 'note', content: '不得写入' }],
      ['PUT', '/api/records/record-id', { content: '不得修改', revision: 'old' }],
      ['PATCH', '/api/records/record-id', { done: true, revision: 'old' }],
      ['DELETE', '/api/records/record-id', {}],
    ] as const) {
      const response = await fetch(`${address}${path}`, {
        method, headers: { 'Content-Type': 'application/json', Origin: address }, body: JSON.stringify(body),
      });
      expect(response.status).toBe(405);
    }
    expect(await readFile(join(root, 'inbox.md'), 'utf8')).toBe(originalNote);
    expect(await readFile(join(root, 'tasks.md'), 'utf8')).toBe(originalTasks);
    const response = await fetch(`${address}/api/workspace`);
    expect(response.status).toBe(200);
    const snapshot = await response.json();
    expect(snapshot.records.find((record: { kind: string }) => record.kind === 'note').content).toBe(originalNote);
    expect(snapshot.records.find((record: { kind: string }) => record.kind === 'task').done).toBe(false);
  });
});

test('其他网站不能读取本机笔记', async () => {
  await withApplication(async address => {
    const response = await fetch(`${address}/api/workspace`, { headers: { Origin: 'https://untrusted.example' } });
    expect(response.status).toBe(403);
  });
});
