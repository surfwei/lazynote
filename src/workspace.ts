import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { parse as parseYaml, stringify as yaml } from 'yaml';
import { readModelConfig } from './config.ts';
import type { Collector, NoteRecord, OrganizeReport, RecordKind, Tagger, WorkspaceSnapshot } from './shared.ts';

type StoredRecord = NoteRecord & { hash: string; organizedHash: string | null; archivedContent: string | null };
type State = { version: 1; timeZone: string; records: Record<string, StoredRecord> };
type Segment = { start: number; end: number; raw: string };
type Services = { tagger?: Tagger; collector?: Collector; now?: () => Date };
const markerPattern = /<!-- lazynote:([a-f0-9-]{36}) -->/;
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const message = (error: unknown) => error instanceof Error ? error.message : '操作失败';
const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

export class WorkspaceError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

export function localDate(instant: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(instant);
  return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type)!.value).join('-');
}

function validDate(value: string | null | undefined): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : null;
}

function stripMarker(text: string): string {
  return text.replace(/^<!-- lazynote:[a-f0-9-]{36} -->[ \t]*\r?\n?/gm, '').replace(/[ \t]*<!-- lazynote:[a-f0-9-]{36} -->/g, '').trim();
}

function noteSegments(text: string): Segment[] {
  const result: Segment[] = [];
  let start = 0;
  let offset = 0;
  let fence: { char: string; length: number } | null = null;
  for (const line of text.match(/.*(?:\n|$)/g) || []) {
    const match = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (match) {
      if (!fence) fence = { char: match[1][0], length: match[1].length };
      else if (fence.char === match[1][0] && match[1].length >= fence.length) fence = null;
    } else if (!fence && /^[ \t]*---[ \t]*\r?\n?$/.test(line)) {
      if (stripMarker(text.slice(start, offset))) result.push({ start, end: offset, raw: text.slice(start, offset) });
      start = offset + line.length;
    }
    offset += line.length;
  }
  if (stripMarker(text.slice(start))) result.push({ start, end: text.length, raw: text.slice(start) });
  return result;
}

function taskSegments(text: string): Segment[] {
  const starts = [...text.matchAll(/^[ \t]*[-*+] \[[ xX]\][ \t]+/gm)].map(match => match.index!);
  return starts.map((start, i) => ({ start, end: starts[i + 1] ?? text.length, raw: text.slice(start, starts[i + 1] ?? text.length) }));
}

function withMarker(content: string, id: string, task: boolean): string {
  if (task) {
    const lines = content.trim().split('\n');
    lines[0] += ` <!-- lazynote:${id} -->`;
    return lines.join('\n') + '\n';
  }
  return `${content.trim()}\n\n<!-- lazynote:${id} -->\n`;
}

function articleMetadata(content: string): Record<string, unknown> {
  const front = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!front) return {};
  try {
    const data: unknown = parseYaml(front[1]);
    return data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : {};
  } catch { return {}; }
}

function titleOf(content: string, kind: RecordKind, source: string): string {
  if (kind === 'article') return basename(source, '.md');
  return (content.split('\n').find(line => line.trim() && !line.startsWith('<!--')) || '未命名记录')
    .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+\[[ xX]\]\s+)/, '').slice(0, 90);
}

function datesOf(content: string, kind: RecordKind, fallback: string): { date: string; due: string | null } {
  const meta = kind === 'article' ? articleMetadata(content) : {};
  const explicit = typeof meta.date === 'string' ? meta.date : content.match(/^(?:date\s*[:：]\s*|#{1,6}\s+)(\d{4}-\d{2}-\d{2})(?:\b|\s)/m)?.[1];
  const dueText = content.match(/(?:📅\s*|\bdue\s*[:：]\s*|截止\s*[:：]?\s*)(\d{4}-\d{2}-\d{2})/)?.[1];
  return { date: validDate(explicit) || fallback, due: kind === 'task' ? validDate(dueText) : null };
}

function toPublic(record: StoredRecord): NoteRecord {
  const { hash: _hash, organizedHash: _organizedHash, archivedContent: _archivedContent, ...dto } = record;
  return dto;
}

export class Workspace {
  readonly root: string;
  private readonly now: () => Date;
  constructor(root: string, private readonly services: Services = {}) {
    this.root = resolve(root);
    this.now = services.now || (() => new Date());
  }

  async initialize(): Promise<void> {
    await mkdir(this.root, { recursive: true });
    for (const directory of ['.lazynote', '.lazynote/history', 'articles/inbox']) {
      const path = await this.safePath(directory);
      await mkdir(path, { recursive: true });
    }
    for (const file of ['inbox.md', 'tasks.md']) {
      try { const handle = await open(await this.safePath(file), 'wx', 0o600); await handle.close(); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    }
  }

  private async safePath(path: string): Promise<string> {
    const absolute = resolve(this.root, path);
    const rel = relative(this.root, absolute);
    if (!rel || rel.startsWith(`..${sep}`) || rel === '..' || rel.startsWith(sep)) throw new WorkspaceError('路径必须位于内容工作区内');
    let current = this.root;
    for (const segment of rel.split(sep)) {
      current = join(current, segment);
      try { if ((await lstat(current)).isSymbolicLink()) throw new WorkspaceError('内容路径不能使用符号链接'); }
      catch (error) { if (!isMissing(error)) throw error; }
    }
    return absolute;
  }

  private async read(path: string): Promise<string | null> {
    try { return await readFile(await this.safePath(path), 'utf8'); }
    catch (error) { if (isMissing(error)) return null; throw error; }
  }

  private async atomic(path: string, content: string): Promise<void> {
    const destination = await this.safePath(path);
    await mkdir(dirname(destination), { recursive: true });
    const temporary = `${destination}.tmp-${randomUUID()}`;
    try { await writeFile(temporary, content, { flag: 'wx', mode: 0o600 }); await rename(temporary, destination); }
    finally { await unlink(temporary).catch(error => { if (!isMissing(error)) throw error; }); }
  }

  private async lock<T>(name: string, action: () => Promise<T>): Promise<T> {
    await this.initialize();
    const path = await this.safePath(`.lazynote/${name}.lock`);
    try { await mkdir(path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      let stale = false;
      try {
        const pid = Number(await readFile(join(path, 'pid'), 'utf8'));
        if (!Number.isInteger(pid) || pid <= 0) throw new WorkspaceError('工作区正在写入，请稍后重试', 423);
        try { process.kill(pid, 0); } catch (failure) { stale = (failure as NodeJS.ErrnoException).code === 'ESRCH'; }
      } catch (failure) { if (!isMissing(failure)) throw failure; }
      if (!stale) throw new WorkspaceError('工作区正在处理其他操作，请稍后重试', 423);
      await rm(path, { recursive: true });
      await mkdir(path);
    }
    try { await writeFile(join(path, 'pid'), String(process.pid)); return await action(); }
    finally { await rm(path, { recursive: true, force: true }); }
  }

  private async state(): Promise<State> {
    const raw = await this.read('.lazynote/state.json');
    if (!raw) return { version: 1, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, records: {} };
    let state: State;
    try { state = JSON.parse(raw); } catch { throw new WorkspaceError('本地索引损坏；请保留 .lazynote 并检查备份', 500); }
    if (state.version !== 1 || !state.records || !state.timeZone) throw new WorkspaceError('不支持的本地索引格式', 500);
    return state;
  }

  private async saveState(state: State): Promise<void> { await this.atomic('.lazynote/state.json', JSON.stringify(state, null, 2) + '\n'); }

  private async preserve(id: string, content: string): Promise<void> {
    const path = await this.safePath(`.lazynote/history/${id}/${hash(content)}.md`);
    await mkdir(dirname(path), { recursive: true });
    try { await writeFile(path, content, { flag: 'wx', mode: 0o600 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }

  private async articleFiles(directory = 'articles'): Promise<string[]> {
    const entries = await readdir(await this.safePath(directory), { withFileTypes: true });
    const result: string[] = [];
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith('.')) continue;
      const path = `${directory}/${entry.name}`;
      if (entry.isSymbolicLink()) throw new WorkspaceError('文章目录不能包含符号链接');
      if (entry.isDirectory()) result.push(...await this.articleFiles(path));
      else if (entry.isFile() && /\.md$/i.test(entry.name)) result.push(path);
    }
    return result;
  }

  private async sync(state: State): Promise<void> {
    const seen = new Set<string>();
    for (const record of Object.values(state.records)) record.sourceAvailable = false;
    const files: { source: string; kind: RecordKind }[] = [
      { source: 'inbox.md', kind: 'note' }, { source: 'tasks.md', kind: 'task' },
      ...(await this.articleFiles()).map(source => ({ source, kind: 'article' as const })),
    ];
    for (const { source, kind: baseKind } of files) {
      const original = await this.read(source) || '';
      const segments = baseKind === 'article' ? (stripMarker(original) ? [{ start: 0, end: original.length, raw: original }] : []) : baseKind === 'task' ? taskSegments(original) : noteSegments(original);
      const items = segments.map(segment => {
        const proposed = segment.raw.match(markerPattern)?.[1];
        const id = proposed && !seen.has(proposed) ? proposed : randomUUID();
        seen.add(id);
        return { ...segment, id, content: stripMarker(segment.raw), needsMarker: id !== proposed };
      });
      let updated = original;
      for (const item of [...items].reverse()) if (item.needsMarker) {
        updated = updated.slice(0, item.start) + withMarker(item.content, item.id, baseKind === 'task') + updated.slice(item.end);
      }
      if (updated !== original) {
        if (await this.read(source) !== original) throw new WorkspaceError('源文件在读取期间发生变化，请重新读取', 409);
        await this.atomic(source, updated);
      }
      const revision = hash(updated);
      for (const item of items) {
        const previous = state.records[item.id];
        const contentHash = hash(item.content);
        const changed = previous?.hash !== contentHash;
        const now = this.now().toISOString();
        const createdAt = previous?.createdAt || now;
        const url = item.content.match(/https?:\/\/[^\s<>"\]\)]+/)?.[0] || null;
        const kind = baseKind === 'note' && url ? 'link' : baseKind;
        const dates = datesOf(item.content, kind, localDate(new Date(createdAt), state.timeZone));
        const sameUrl = previous?.url === url;
        await this.preserve(item.id, item.content);
        state.records[item.id] = {
          id: item.id, kind, title: titleOf(item.content, kind, source), content: item.content, source, revision, sourceAvailable: true,
          createdAt, updatedAt: changed ? now : previous.updatedAt, ...dates, hash: contentHash,
          organizedHash: previous?.organizedHash || null, archivedContent: previous?.archivedContent || null,
          tags: previous?.tags || [], status: changed ? 'pending' : previous.status, error: changed ? null : previous.error,
          archivePath: previous?.archivePath || null, url,
          collectedTitle: sameUrl ? previous?.collectedTitle || null : null,
          collectedContent: sameUrl ? previous?.collectedContent || null : null,
          collectionStatus: url ? (sameUrl ? previous?.collectionStatus || 'pending' : 'pending') : 'none',
          collectionError: sameUrl ? previous?.collectionError || null : null,
          done: kind === 'task' && /^\s*[-*+] \[[xX]\]/.test(item.content),
        };
      }
    }
    for (const [id, record] of Object.entries(state.records)) {
      if (!record.sourceAvailable && !record.archivePath) delete state.records[id];
    }
  }

  async snapshot(): Promise<WorkspaceSnapshot> {
    return this.lock('write', async () => {
      const state = await this.state();
      await this.sync(state);
      await this.saveState(state);
      const sources = await Promise.all(['inbox.md', 'tasks.md'].map(async path => {
        const content = await this.read(path) || '';
        return { path, label: path === 'inbox.md' ? '随手记' : '待办', content, revision: hash(content) };
      }));
      let modelConfigured = false;
      try { modelConfigured = readModelConfig() !== null; } catch { /* Configuration error is shown by the explicit organize command. */ }
      return {
        records: Object.values(state.records).map(toPublic).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
        sources, tags: [...new Set(Object.values(state.records).flatMap(record => record.tags))].sort((a, b) => a.localeCompare(b, 'zh-CN')),
        timeZone: state.timeZone, modelConfigured,
      };
    });
  }

  private validateContent(content: unknown): asserts content is string {
    if (typeof content !== 'string' || !content.trim()) throw new WorkspaceError('内容不能为空');
    if (Buffer.byteLength(content, 'utf8') > 1_000_000) throw new WorkspaceError('单条内容不能超过 1 MB');
    if (markerPattern.test(content)) throw new WorkspaceError('请勿手工写入内部记录标识');
  }

  async create(input: { kind: 'note' | 'task' | 'article'; content: string; filename?: string }): Promise<NoteRecord> {
    this.validateContent(input.content);
    if (!['note', 'task', 'article'].includes(input.kind)) throw new WorkspaceError('不支持的记录类型');
    return this.lock('write', async () => {
      const state = await this.state();
      await this.sync(state);
      const id = randomUUID();
      let content = input.content.trim();
      if (input.kind === 'article') {
        let filename = input.filename?.trim();
        if (!filename || filename.startsWith('.') || /[\/\\\x00-\x1f:*?"<>|]/.test(filename) || filename.length > 180) throw new WorkspaceError('请填写合法文章文件名，不包含路径');
        if (!/\.md$/i.test(filename)) filename += '.md';
        const destination = `articles/inbox/${filename}`;
        const absolute = await this.safePath(destination);
        try { await writeFile(absolute, withMarker(content, id, false), { flag: 'wx', mode: 0o600 }); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new WorkspaceError('同名文章已存在，请换一个文件名', 409); throw error; }
      } else {
        const source = input.kind === 'task' ? 'tasks.md' : 'inbox.md';
        if (input.kind === 'task' && !/^\s*[-*+] \[[ xX]\]\s+/.test(content)) content = `- [ ] ${content}`;
        if (input.kind === 'task' ? taskSegments(content).length !== 1 : noteSegments(content).length !== 1) throw new WorkspaceError('一次创建一条记录；多个记录请在源文件中编辑');
        const original = await this.read(source) || '';
        const separator = original.trim() ? (input.kind === 'task' ? '\n' : '\n\n---\n\n') : '';
        await this.atomic(source, original.trimEnd() + separator + withMarker(content, id, input.kind === 'task'));
      }
      await this.sync(state);
      await this.saveState(state);
      return toPublic(state.records[id]);
    });
  }

  private async edit(state: State, id: string, content: string, revision: string): Promise<StoredRecord> {
    const record = state.records[id];
    if (!record) throw new WorkspaceError('记录不存在', 404);
    if (!record.sourceAvailable) throw new WorkspaceError('源记录已移除，归档仍保留；请先恢复源文件', 409);
    if (record.revision !== revision) throw new WorkspaceError('文件已在其他位置修改。草稿已保留，请重新读取后再保存', 409);
    const original = await this.read(record.source);
    if (original === null || hash(original) !== revision) throw new WorkspaceError('文件已发生变化，请重新读取', 409);
    const segments = record.kind === 'article' ? [{ start: 0, end: original.length, raw: original }] : record.kind === 'task' ? taskSegments(original) : noteSegments(original);
    const segment = segments.find(item => item.raw.match(markerPattern)?.[1] === id);
    if (!segment) throw new WorkspaceError('源记录位置已改变，请重新读取', 409);
    if (record.kind === 'task' && taskSegments(content).length !== 1) throw new WorkspaceError('待办必须保留一条 Markdown 复选清单');
    if (record.kind !== 'article' && record.kind !== 'task' && noteSegments(content).length !== 1) throw new WorkspaceError('单条记录中不能包含记录分隔线');
    await this.preserve(id, record.content);
    const next = original.slice(0, segment.start) + withMarker(content, id, record.kind === 'task') + original.slice(segment.end);
    await this.atomic(record.source, next);
    await this.sync(state);
    return state.records[id];
  }

  async update(id: string, content: string, revision: string): Promise<NoteRecord> {
    this.validateContent(content);
    return this.lock('write', async () => {
      const state = await this.state(); await this.sync(state);
      const record = await this.edit(state, id, content.trim(), revision);
      await this.saveState(state); return toPublic(record);
    });
  }

  async toggle(id: string, done: boolean, revision: string): Promise<NoteRecord> {
    if (typeof done !== 'boolean') throw new WorkspaceError('待办状态必须为布尔值');
    return this.lock('write', async () => {
      const state = await this.state(); await this.sync(state);
      const previous = state.records[id];
      if (!previous || previous.kind !== 'task') throw new WorkspaceError('待办不存在', 404);
      const wasOrganized = previous.organizedHash === previous.hash;
      const record = await this.edit(state, id, previous.content.replace(/^(\s*[-*+] \[)[ xX](\])/, `$1${done ? 'x' : ' '}$2`), revision);
      if (wasOrganized) { record.organizedHash = record.hash; record.archivedContent = record.content; record.status = 'organized'; await this.writeArchives(state); }
      await this.saveState(state); return toPublic(record);
    });
  }

  private archivePath(record: StoredRecord): string {
    const [year, month, day] = record.date.split('-');
    if (record.kind === 'article') return `archive/articles/${year}/${month}/${basename(record.source)}`;
    if (record.kind === 'link') return `archive/links/${year}/${month}/${record.id}.md`;
    return `archive/${record.kind === 'task' ? 'tasks' : 'notes'}/${year}/${month}/${day}.md`;
  }

  private async writeArchives(state: State): Promise<void> {
    const groups = new Map<string, StoredRecord[]>();
    for (const record of Object.values(state.records)) if (record.archivePath && record.archivedContent !== null) {
      const group = groups.get(record.archivePath) || []; group.push(record); groups.set(record.archivePath, group);
    }
    for (const [path, records] of groups) {
      const standalone = records[0].kind === 'article' || records[0].kind === 'link';
      if (standalone && records.length > 1) throw new WorkspaceError(`归档文件名冲突：${path}`, 409);
      const existing = await this.read(path);
      if (existing !== null && (!existing.startsWith('---\nlazynote_generated: true\n') || (standalone && !existing.includes(`lazynote_id: ${records[0].id}\n`)))) throw new WorkspaceError(`目标已有非本记录文件，未覆盖：${path}`, 409);
      const metadata = { lazynote_generated: true, ...(standalone ? { lazynote_id: records[0].id } : {}), date: records[0].date, tags: [...new Set(records.flatMap(record => record.tags))] };
      const body = records.map(record => {
        const original = standalone ? record.archivedContent : `## ${record.title}\n\n<!-- lazynote:${record.id} -->\n\n${record.archivedContent}`;
        const fetched = record.collectedContent ? `\n\n## 收藏正文\n\n来源：${record.url}\n\n${record.collectedContent}` : '';
        const failed = record.collectionError ? `\n\n> 正文尚未获取：${record.collectionError}` : '';
        return `${original}\n\n<!-- source: ${record.source} -->${fetched}${failed}`;
      }).join('\n\n---\n\n');
      const output = `---\n${yaml(metadata)}---\n\n${body}\n`;
      if (existing !== output) await this.atomic(path, output);
    }
  }

  async organize(): Promise<OrganizeReport> {
    return this.lock('organize', async () => {
      const initial = await this.snapshot();
      const report: OrganizeReport = { organized: 0, skipped: 0, failed: 0, errors: [] };
      for (const input of initial.records) {
        if (!input.sourceAvailable) { report.skipped++; continue; }
        if (input.status === 'organized') { report.skipped++; continue; }
        let tags = input.tags;
        let collectedContent = input.collectedContent;
        let collectedTitle = input.collectedTitle;
        let collectionError: string | null = null;
        let errorText: string | null = null;
        let tagSucceeded = false;
        if (input.url && input.collectionStatus !== 'saved') {
          try {
            if (!this.services.collector) throw new Error('公开正文获取尚未配置');
            const collected = await this.services.collector(input.url);
            collectedContent = collected.content; collectedTitle = collected.title;
          } catch (error) { collectionError = message(error); }
        }
        try {
          const state = await this.state();
          const stored = state.records[input.id];
          if (stored?.organizedHash === hash(input.content) && tags.length && collectedContent === input.collectedContent) tagSucceeded = true;
          else {
            if (!this.services.tagger) throw new Error('模型 API 未配置，请在 .env 中设置 OPENAI_API_KEY 和 OPENAI_MODEL');
            tags = await this.services.tagger({ title: collectedTitle || input.title, content: input.content + (collectedContent ? `\n\n公开正文：\n${collectedContent}` : '') });
            tagSucceeded = true;
          }
        } catch (error) { errorText = message(error); }
        try {
          await this.lock('write', async () => {
            const state = await this.state(); await this.sync(state);
            const current = state.records[input.id];
            if (!current || !current.sourceAvailable || current.hash !== hash(input.content)) throw new WorkspaceError('整理期间源记录发生变化，本次结果未覆盖新内容', 409);
            current.collectedContent = collectedContent; current.collectedTitle = collectedTitle;
            current.collectionError = collectionError;
            current.collectionStatus = input.url ? (collectionError ? 'error' : collectedContent ? 'saved' : 'pending') : 'none';
            current.error = [errorText, collectionError].filter(Boolean).join('；') || null;
            current.status = current.error ? 'error' : 'organized';
            const oldArchive = current.archivePath;
            if (tagSucceeded) {
              current.tags = tags;
              const destination = this.archivePath(current);
              if ((current.kind === 'article' || current.kind === 'link') && Object.values(state.records).some(record => record.id !== current.id && record.archivePath === destination)) throw new WorkspaceError(`归档文件名冲突，未覆盖：${destination}`, 409);
              current.organizedHash = current.hash; current.archivedContent = current.content; current.archivePath = destination;
              await this.writeArchives(state);
              if (oldArchive && oldArchive !== destination && !Object.values(state.records).some(record => record.archivePath === oldArchive)) {
                const old = await this.read(oldArchive);
                if (old?.startsWith('---\nlazynote_generated: true\n')) await unlink(await this.safePath(oldArchive));
              }
            }
            await this.saveState(state);
          });
          if (errorText || collectionError) {
            report.failed++; report.errors.push({ id: input.id, title: input.title, message: [errorText, collectionError].filter(Boolean).join('；') });
          } else report.organized++;
        } catch (error) {
          report.failed++; report.errors.push({ id: input.id, title: input.title, message: message(error) });
          await this.lock('write', async () => {
            const state = await this.state(); const record = state.records[input.id];
            if (record && record.hash === hash(input.content)) { record.status = 'error'; record.error = message(error); await this.saveState(state); }
          });
        }
      }
      return report;
    });
  }
}
