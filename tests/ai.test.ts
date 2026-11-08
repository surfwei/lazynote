import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { expect, test } from 'vitest';
import { createTagger } from '../src/ai.ts';

async function withModelResponse(content: string, action: (baseURL: string) => Promise<void>) {
  const server = createServer((_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try { await action(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`); }
  finally {
    const completion = Promise.withResolvers<void>();
    server.close(error => error ? completion.reject(error) : completion.resolve());
    await completion.promise;
  }
}

test('模型返回中文标签时去重，不使用模型指定的路径或改写内容', async () => {
  await withModelResponse('{"tags":["阅读","个人成长","阅读"]}', async baseURL => {
    const tagger = createTagger({ baseURL, apiKey: 'fixture-key', model: 'fixture-model' });
    expect(await tagger({ title: '读书笔记', content: '阅读给我新的视角。' })).toEqual(['阅读', '个人成长']);
  });
});

test('不把英语标签或无效响应当作整理成功', async () => {
  await withModelResponse('{"tags":["reading"]}', async baseURL => {
    const tagger = createTagger({ baseURL, apiKey: 'fixture-key', model: 'fixture-model' });
    await expect(tagger({ title: '读书笔记', content: '阅读' })).rejects.toThrow();
  });
});
