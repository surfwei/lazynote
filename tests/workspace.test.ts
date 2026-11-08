import { mkdtemp, mkdir, readFile, writeFile, rm, rename, utimes, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { Workspace } from '../src/workspace.ts';

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});
async function workspace() {
  const root = await mkdtemp(join(tmpdir(), 'lazynote-test-'));
  roots.push(root);
  const store = new Workspace(root);
  await store.initialize();
  return { root, store };
}

describe('文件与网页共用的记录接口', () => {
  test('固定入口的文件修改可读，网页修改回写同一条记录', async () => {
    const { root, store } = await workspace();
    await writeFile(join(root, 'inbox.md'), '## 周末想法\n\n把阳台改成阅读角。\n');
    const before = await store.snapshot();
    const note = before.records.find(record => record.kind === 'note')!;
    expect(note.content).toContain('把阳台改成阅读角。');
    await store.update(note.id, '## 周末想法\n\n把阳台改成阅读角，先量尺寸。', note.revision);
    expect(await readFile(join(root, 'inbox.md'), 'utf8')).toContain('先量尺寸。');
    const after = await store.snapshot();
    expect(after.records.map(record => record.id)).toEqual([note.id]);
    expect(after.records[0].content).toContain('先量尺寸。');
  });

  test('陈旧编辑不能覆盖外部文件修改', async () => {
    const { root, store } = await workspace();
    const note = await store.create({ kind: 'note', content: '初稿' });
    await writeFile(join(root, 'inbox.md'), (await readFile(join(root, 'inbox.md'), 'utf8')).replace('初稿', '文件中的新稿'));
    await expect(store.update(note.id, '旧网页草稿', note.revision)).rejects.toMatchObject({ status: 409 });
    expect(await readFile(join(root, 'inbox.md'), 'utf8')).toContain('文件中的新稿');
  });

  test('待办完成状态回写源文件且不产生新记录', async () => {
    const { root, store } = await workspace();
    const task = await store.create({ kind: 'task', content: '- [ ] 周五交材料 📅 2026-11-13' });
    const done = await store.toggle(task.id, true, task.revision);
    expect(await readFile(join(root, 'tasks.md'), 'utf8')).toContain('- [x] 周五交材料');
    expect(done.done).toBe(true);
    expect(done.due).toBe('2026-11-13');
    expect((await store.snapshot()).records.map(record => record.id)).toEqual([task.id]);
  });
});

test('补抓成功后根据新正文重新生成标签，不沿用仅根据网址生成的标签', async () => {
  const { root } = await workspace();
  let available = false;
  const store = new Workspace(root, {
    collector: async url => {
      if (!available) throw new Error('公开正文暂不可用');
      return { url, title: '恒星的演化', content: '这篇文章介绍恒星从形成到超新星的演化过程。' };
    },
    tagger: async input => input.content.includes('超新星') ? ['天文学'] : ['待阅读'],
  });
  const link = await store.create({ kind: 'note', content: '以后读：https://example.org/stars' });
  expect((await store.organize()).failed).toBe(1);
  available = true;
  expect((await store.organize()).organized).toBe(1);
  const result = (await store.snapshot()).records.find(record => record.id === link.id)!;
  expect(result.tags).toEqual(['天文学']);
  expect(result.collectionStatus).toBe('saved');
});

test('跨本地午夜修订不改变首次收录日期，次日新增记录归入新的一天', async () => {
  vi.stubEnv('TZ', 'Asia/Shanghai');
  const { root } = await workspace();
  let clock = new Date('2026-11-08T15:59:00Z');
  const store = new Workspace(root, { now: () => clock, tagger: async () => ['生活记录'] });
  const old = await store.create({ kind: 'note', content: '午夜之前的记录' });
  await store.organize();
  clock = new Date('2026-11-08T16:01:00Z');
  await store.update(old.id, '午夜之前的记录，之后补充', old.revision);
  await store.create({ kind: 'note', content: '次日新记录' });
  await store.organize();
  expect(await readFile(join(root, 'archive/notes/2026/11/08.md'), 'utf8')).toContain('午夜之前的记录，之后补充');
  expect(await readFile(join(root, 'archive/notes/2026/11/09.md'), 'utf8')).toContain('次日新记录');
  const snapshot = await store.snapshot();
  expect(snapshot.records.find(record => record.id === old.id)?.date).toBe('2026-11-08');
});

test('模型请求期间的源修改不会被过时整理结果覆盖', async () => {
  const { root } = await workspace();
  const store = new Workspace(root, {
    tagger: async () => {
      const path = join(root, 'inbox.md');
      await writeFile(path, (await readFile(path, 'utf8')).replace('整理前正文', '整理期间的新正文'));
      return ['生活记录'];
    },
  });
  await store.create({ kind: 'note', content: '整理前正文' });
  const report = await store.organize();
  expect(report.failed).toBe(1);
  expect(report.organized).toBe(0);
  const [latest] = (await store.snapshot()).records;
  expect(latest.content).toBe('整理期间的新正文');
  expect(latest.archivePath).toBeNull();
  expect(latest.tags).toEqual([]);
});

test('不同来源的同名文章归档冲突时保留来源，不覆盖已归档文章', async () => {
  const { root } = await workspace();
  const store = new Workspace(root, { tagger: async () => ['独立文章'] });
  await store.create({ kind: 'article', filename: '同名.md', content: '第一篇独立正文' });
  await mkdir(join(root, 'articles/other'), { recursive: true });
  await writeFile(join(root, 'articles/other/同名.md'), '第二篇独立正文');
  const report = await store.organize();
  expect(report.organized).toBe(1);
  expect(report.failed).toBe(1);
  const records = (await store.snapshot()).records;
  const archived = records.find(record => record.status === 'organized')!;
  const conflict = records.find(record => record.status === 'error')!;
  const output = await readFile(join(root, archived.archivePath!), 'utf8');
  expect(output).toContain(archived.content);
  expect(output).not.toContain(conflict.content);
  expect(await readFile(join(root, conflict.source), 'utf8')).toContain(conflict.content);
  await expect(store.create({ kind: 'article', filename: '../逃逸.md', content: '不应写出工作区' })).rejects.toMatchObject({ status: 400 });
});

test('文章改名后保留新文件名更新归档，不为未变化正文重新调用模型', async () => {
  const { root } = await workspace();
  let requests = 0;
  const store = new Workspace(root, {
    now: () => new Date('2026-11-08T08:00:00Z'),
    tagger: async () => { requests++; return ['文章记录']; },
  });
  await store.create({ kind: 'article', filename: '原文件名.md', content: '正文保持不变' });
  await store.organize();
  await rename(join(root, 'articles/inbox/原文件名.md'), join(root, 'articles/inbox/新文件名.md'));
  expect((await store.organize()).organized).toBe(1);
  expect(await readFile(join(root, 'archive/articles/2026/11/新文件名.md'), 'utf8')).toContain('正文保持不变');
  await expect(readFile(join(root, 'archive/articles/2026/11/原文件名.md'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  expect(requests).toBe(1);
});

test('中断留下的过期无主锁不会永久阻塞工作区', async () => {
  const { root, store } = await workspace();
  const abandoned = join(root, '.lazynote/write.lock');
  await mkdir(abandoned);
  const past = new Date(Date.now() - 30_000);
  await utimes(abandoned, past, past);
  const note = await store.create({ kind: 'note', content: '恢复后能正常记录' });
  expect((await store.snapshot()).records.find(record => record.id === note.id)?.content).toBe('恢复后能正常记录');
});

test('首次收录与网页编辑保留 Markdown 缩进、首尾空白和原文历史', async () => {
  const { root, store } = await workspace();
  const original = '    const x = 1;\n\n末行保留两个空格  \n\n';
  const path = join(root, 'articles/inbox/缩进代码.md');
  await writeFile(path, original);
  const article = (await store.snapshot()).records.find(record => record.kind === 'article')!;
  expect(article.content).toBe(original);
  expect(await readFile(path, 'utf8')).toContain(original);
  const versions = await readdir(join(root, '.lazynote/history', article.id));
  expect(await readFile(join(root, '.lazynote/history', article.id, versions[0]), 'utf8')).toBe(original);
  const edited = '    const x = 2;\n\n新末行也保留两个空格  \n';
  const updated = await store.update(article.id, edited, article.revision);
  expect(updated.content).toBe(edited);
  expect((await store.snapshot()).records.find(record => record.id === article.id)?.content).toBe(edited);
});
