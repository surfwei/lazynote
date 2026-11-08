import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { expect, test } from 'vitest';
import { createApplication } from '../src/api.ts';
import { Workspace } from '../src/workspace.ts';

test('其他网站不能通过浏览器请求修改本机笔记', async () => {
  const root = await mkdtemp(join(tmpdir(), 'lazynote-api-'));
  const store = new Workspace(root);
  const server = createApplication(store).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const rejected = await fetch(`${address}/api/records`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://untrusted.example' },
      body: JSON.stringify({ kind: 'note', content: '不应写入' }),
    });
    expect(rejected.status).toBe(403);
    expect((await store.snapshot()).records).toEqual([]);
    const accepted = await fetch(`${address}/api/records`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: address },
      body: JSON.stringify({ kind: 'note', content: '同源写入' }),
    });
    expect(accepted.status).toBe(201);
    expect((await store.snapshot()).records.map(record => record.content)).toEqual(['同源写入']);
  } finally {
    const completion = Promise.withResolvers<void>();
    server.close(error => error ? completion.reject(error) : completion.resolve());
    await completion.promise;
    await rm(root, { recursive: true, force: true });
  }
});
