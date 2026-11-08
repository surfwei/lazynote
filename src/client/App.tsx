import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import {
  ArrowLeft, ArrowUpRight, BookOpen, Check, CheckCheck, ChevronRight,
  CircleAlert, Clipboard, FileText, FolderOpen, Inbox, Leaf, Link2,
  ListTodo, LoaderCircle, Pencil, Plus, RefreshCw, Search, Terminal, X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { NoteRecord, RecordKind, WorkspaceSnapshot } from '../shared';

const kinds: Record<RecordKind, { label: string; icon: LucideIcon; description: string }> = {
  note: { label: '随手记', icon: FileText, description: '念头、日记、备忘，都可以先记下来。' },
  article: { label: '文章', icon: BookOpen, description: '自己命名，认真写下值得留下的内容。' },
  link: { label: '收藏', icon: Link2, description: '留下网址与备注，整理时尝试留存公开正文。' },
  task: { label: '待办', icon: ListTodo, description: '让要做的事有一个安静的落脚点。' },
};
const navigation: { key: 'all' | RecordKind; label: string; icon: LucideIcon }[] = [
  { key: 'all', label: '全部内容', icon: Inbox },
  { key: 'note', label: '随手记', icon: FileText },
  { key: 'article', label: '文章', icon: BookOpen },
  { key: 'link', label: '收藏', icon: Link2 },
  { key: 'task', label: '待办', icon: ListTodo },
];

type NewKind = 'note' | 'task' | 'article';
type TaskFilter = 'open' | 'done' | 'all';
class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) { super(message); this.status = status; }
}
async function request<T>(path: string, options?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { ...options, headers: { 'Content-Type': 'application/json', ...options?.headers } });
  } catch {
    throw new Error('无法连接本地服务。请确认 vp run dev 仍在运行，然后重试。');
  }
  if (!response.ok) {
    let message = `本地服务返回错误（${response.status}）`;
    try {
      const body: unknown = await response.json();
      if (body && typeof body === 'object' && 'error' in body && typeof body.error === 'string') message = body.error;
    } catch { /* An HTTP error may not include a JSON body. */ }
    throw new ApiError(message, response.status);
  }
  return response.json() as Promise<T>;
}
function errorMessage(error: unknown) { return error instanceof Error ? error.message : '操作未完成，请重试。'; }
function localDay(value: string | Date, timeZone: string): string {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  return ['year', 'month', 'day'].map((part) => parts.find((entry) => entry.type === part)?.value ?? '').join('-');
}
function displayDate(value: string, timeZone: string) {
  const day = localDay(value, timeZone);
  return day ? day.replaceAll('-', '.') : value;
}
function excerpt(record: NoteRecord) {
  return record.content.replace(/<!--[^]*?-->/g, '').replace(/https?:\/\/\S+/g, '').replace(/[#>*`~\[\]]/g, '').replace(/\s+/g, ' ').trim().slice(0, 110) || record.url || '打开阅读原文';
}
function hasRecordSeparator(content: string) {
  let fence: { character: string; length: number } | null = null;
  for (const line of content.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (marker) {
      const characters = marker[1]!;
      if (!fence) fence = { character: characters[0]!, length: characters.length };
      else if (characters[0] === fence.character && characters.length >= fence.length && !marker[2]!.trim()) fence = null;
    } else if (!fence && /^\s*---\s*$/.test(line)) return true;
  }
  return false;
}
function Markdown({ content }: { content: string }) {
  return <div className="markdown"><ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={{
    a: ({ children, href }) => <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>,
    img: ({ alt }) => <span className="image-reference">[图片{alt ? `：${alt}` : ''} · 请在源文件中查看]</span>,
  }}>{content}</ReactMarkdown></div>;
}
function Status({ record }: { record: NoteRecord }) {
  if (record.status === 'error') return <span className="chip chip-error"><CircleAlert size={11} aria-hidden="true" />整理失败</span>;
  if (record.status === 'pending') return <span className="chip chip-pending">待整理</span>;
  return <span className="chip chip-organized"><Check size={11} aria-hidden="true" />已整理</span>;
}

function Composer({ kind: initialKind, onClose, onCreated }: {
  kind: NewKind;
  onClose: () => void;
  onCreated: (record: NoteRecord) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [kind, setKind] = useState<NewKind>(initialKind);
  const [content, setContent] = useState('');
  const [filename, setFilename] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const dirty = content.length > 0 || filename.length > 0;
  const invalidSeparator = kind === 'note' && hasRecordSeparator(content);
  useEffect(() => { dialog.current?.showModal(); }, []);
  function close() {
    if (saving) return;
    if (!dirty || window.confirm('还没有保存这份内容，确定放弃吗？')) onClose();
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || invalidSeparator || !content.trim() || (kind === 'article' && !filename.trim())) return;
    setSaving(true); setError('');
    try {
      const record = await request<NoteRecord>('/api/records', {
        method: 'POST', body: JSON.stringify({ kind, content, ...(kind === 'article' ? { filename } : {}) }),
      });
      await onCreated(record);
    } catch (error) { setError(errorMessage(error)); setSaving(false); }
  }
  function shortcut(event: KeyboardEvent<HTMLFormElement>) {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') { event.preventDefault(); event.currentTarget.requestSubmit(); }
  }
  return <dialog ref={dialog} className="composer" aria-labelledby="composer-title" onCancel={(event) => { event.preventDefault(); close(); }}>
    <form onSubmit={submit} onKeyDown={shortcut}>
      <header className="composer-header"><div><span className="eyebrow">留下一点什么</span><h2 id="composer-title">新建内容</h2></div><button type="button" className="icon-button" aria-label="关闭新建内容" onClick={close} disabled={saving}><X size={20} /></button></header>
      <div className="composer-body">
        <fieldset className="kind-picker" disabled={saving}><legend>内容类型</legend>{(['note', 'task', 'article'] as const).map((item) => {
          const Icon = kinds[item].icon;
          return <label key={item} className={kind === item ? 'chosen' : ''}><input type="radio" name="new-kind" value={item} checked={kind === item} onChange={() => setKind(item)} /><Icon size={17} aria-hidden="true" />{kinds[item].label}</label>;
        })}</fieldset>
        {kind === 'article' && <label className="field">文章文件名<input autoComplete="off" value={filename} onChange={(event) => setFilename(event.target.value)} placeholder="例如：一次山间散步.md" required disabled={saving} /><span className="field-help">写入 articles/inbox/，保留你起的名字，不由 AI 重命名。</span></label>}
        <label className="field">{kind === 'task' ? '待办内容' : '正文'}<textarea autoFocus rows={10} value={content} onChange={(event) => setContent(event.target.value)} placeholder={kind === 'task' ? '- [ ] 写下接下来要做的事' : kind === 'article' ? '# 文章标题\n\n从这里开始写……' : '随手写下一个念头，或粘贴网址与备注……'} required disabled={saving} /></label>
        <p className="field-help">{kind === 'task' ? '支持 - [ ] 事项 📅 YYYY-MM-DD，也支持 due: YYYY-MM-DD。写入 tasks.md。' : kind === 'note' ? '写入 inbox.md；网址与备注也写在这里。用 ## YYYY-MM-DD 指定记录日期；不要在一条记录中使用独立的 --- 分隔线（代码块内除外）。' : '保存为独立 Markdown。可用 YAML date: YYYY-MM-DD 指定文章日期。'} 保存只写入本地文件，不会调用模型。</p>
        {invalidSeparator && <p className="notice notice-warning" role="alert">一笔内容不能包含独立的 --- 记录分隔线。请分次新建；代码块内的分隔线可以保留。</p>}
        {error && <div className="notice notice-error" role="alert"><CircleAlert size={17} /><div><strong>未能保存</strong><p>{error}</p><p>输入仍保留在这里。</p></div></div>}
      </div>
      <footer className="composer-footer"><span>⌘ / Ctrl + Enter 保存</span><div className="button-row"><button type="button" className="button button-quiet" onClick={close} disabled={saving}>取消</button><button className="button button-primary" type="submit" disabled={saving || invalidSeparator || !content.trim() || (kind === 'article' && !filename.trim())}>{saving ? <LoaderCircle className="spinning" size={16} /> : <Check size={16} />}{saving ? '正在写入…' : '保存到本地'}</button></div></footer>
    </form>
  </dialog>;
}

export default function App() {
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [apiError, setApiError] = useState('');
  const [notice, setNotice] = useState('');
  const [nav, setNav] = useState<'all' | RecordKind>('all');
  const [query, setQuery] = useState('');
  const [tag, setTag] = useState<string | null>(null);
  const [taskFilter, setTaskFilter] = useState<TaskFilter>('open');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mobileDetail, setMobileDetail] = useState(false);
  const [newKind, setNewKind] = useState<NewKind | null>(null);
  const [editing, setEditing] = useState(false);
  const [editingRecord, setEditingRecord] = useState<NoteRecord | null>(null);
  const [draft, setDraft] = useState('');
  const [originalDraft, setOriginalDraft] = useState('');
  const [editRevision, setEditRevision] = useState('');
  const [editError, setEditError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [comparison, setComparison] = useState<NoteRecord | null>(null);
  const [busy, setBusy] = useState(false);
  const [copyMessage, setCopyMessage] = useState('');
  const dirty = editing && draft !== originalDraft;
  const records = snapshot?.records ?? [];
  const timeZone = snapshot?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const today = localDay(new Date(), timeZone);
  const selected = records.find((record) => record.id === selectedId) ?? (editing ? editingRecord : null);

  async function loadSnapshot(): Promise<WorkspaceSnapshot | null> {
    setLoading(true); setApiError('');
    try {
      const data = await request<WorkspaceSnapshot>('/api/workspace');
      setSnapshot(data);
      return data;
    } catch (error) { setApiError(errorMessage(error)); return null; }
    finally { setLoading(false); }
  }
  useEffect(() => { void loadSnapshot(); }, []);
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => { if (dirty || newKind !== null) { event.preventDefault(); } };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [dirty, newKind]);
  function leaveEditor() {
    if (busy) return false;
    if (dirty && !window.confirm('有尚未保存的修改，确定放弃这份草稿吗？')) return false;
    setEditing(false); setEditError(''); setConflict(false); setComparison(null);
    return true;
  }
  function navigate(next: 'all' | RecordKind) {
    if (!leaveEditor()) return;
    setNav(next); setSelectedId(null); setMobileDetail(false); setNotice('');
  }
  function selectRecord(record: NoteRecord) {
    if (selectedId !== record.id && !leaveEditor()) return;
    setSelectedId(record.id); setMobileDetail(true); setNotice('');
  }
  async function refresh() {
    if (dirty && !window.confirm('刷新将读取最新文件；未保存的编辑草稿会被放弃。继续吗？')) return;
    if (busy) return;
    setEditing(false); setEditError(''); setConflict(false); setComparison(null); setNotice('');
    await loadSnapshot();
  }
  function startEdit() {
    if (!selected?.sourceAvailable) return;
    setEditingRecord(selected);
    setDraft(selected.content); setOriginalDraft(selected.content); setEditRevision(selected.revision);
    setEditing(true); setEditError(''); setConflict(false); setComparison(null); setNotice('');
  }
  async function saveEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected?.sourceAvailable || busy || loading || conflict || !dirty || !draft.trim()) return;
    setBusy(true); setEditError(''); setNotice('');
    try {
      await request<NoteRecord>(`/api/records/${encodeURIComponent(selected.id)}`, { method: 'PUT', body: JSON.stringify({ content: draft, revision: editRevision }) });
      setEditing(false); setConflict(false); setComparison(null);
      const latest = await loadSnapshot();
      setNotice(latest ? '已保存到源文件。新的内容会在下次整理时处理。' : '源文件已保存，但列表刷新失败。请重新读取文件；不要重复提交。');
    } catch (error) {
      setEditError(errorMessage(error));
      if (error instanceof ApiError && error.status === 409) setConflict(true);
    } finally { setBusy(false); }
  }
  async function compareLatest() {
    const latest = await loadSnapshot();
    if (latest) {
      const record = latest.records.find((item) => item.id === selectedId);
      if (record?.sourceAvailable) setComparison(record);
      else {
        setEditingRecord((previous) => previous ? { ...previous, sourceAvailable: false } : null);
        setComparison(null);
        setEditError('源记录已不再可编辑。你的草稿仍保留，请先复制保存。');
      }
    }
  }
  async function toggle(record: NoteRecord) {
    if (busy || loading || !record.sourceAvailable) return;
    if (editing && record.id === selectedId && !leaveEditor()) return;
    setBusy(true); setApiError(''); setNotice('');
    try {
      await request<NoteRecord>(`/api/records/${encodeURIComponent(record.id)}`, { method: 'PATCH', body: JSON.stringify({ done: !record.done, revision: record.revision }) });
      const latest = await loadSnapshot();
      setNotice(latest ? (record.done ? '已恢复为未完成待办。' : '待办已完成，并已写入源文件。') : '待办状态已写入，但刷新失败。请重新读取文件。');
    } catch (error) {
      setApiError(`${error instanceof ApiError && error.status === 409 ? '文件已在其他地方修改。请刷新后再勾选。' : '待办未能更新。'} ${errorMessage(error)}`);
    } finally { setBusy(false); }
  }
  async function created(record: NoteRecord) {
    setNewKind(null);
    const latest = await loadSnapshot();
    setNav('all'); setTag(null); setQuery(''); setSelectedId(record.id); setMobileDetail(true);
    setNotice(latest ? '已保存到本地。无需马上整理，继续记录就好。' : '新内容已保存，但刷新失败。请重新读取文件；不要重复新建。');
  }
  async function copyCommand() {
    try { await navigator.clipboard.writeText('vp run organize'); setCopyMessage('命令已复制，请在终端执行'); }
    catch { setCopyMessage('复制不可用，请手动选择上方命令复制'); }
  }
  const filtered = useMemo(() => {
    const keyword = query.trim().toLocaleLowerCase();
    return records.filter((record) => (nav === 'all' || record.kind === nav)
      && (!tag || record.tags.includes(tag))
      && (!keyword || [record.title, record.content, record.collectedTitle, record.collectedContent, record.url, ...record.tags].filter(Boolean).join('\n').toLocaleLowerCase().includes(keyword))
      && (nav !== 'task' || taskFilter === 'all' || (taskFilter === 'done' ? record.done : !record.done)))
      .sort((left, right) => right.date.localeCompare(left.date) || right.createdAt.localeCompare(left.createdAt));
  }, [records, nav, tag, query, taskFilter]);
  const groups = useMemo(() => {
    if (nav !== 'task') return [{ name: '', records: filtered }];
    const sections = [
      { name: '已逾期', records: [] as NoteRecord[] },
      { name: '今天', records: [] as NoteRecord[] },
      { name: '接下来', records: [] as NoteRecord[] },
      { name: '无截止日期', records: [] as NoteRecord[] },
      { name: '已完成', records: [] as NoteRecord[] },
    ];
    for (const record of filtered) {
      const due = record.due ? localDay(record.due, timeZone) : '';
      const index = record.done ? 4 : !due ? 3 : due < today ? 0 : due === today ? 1 : 2;
      sections[index]!.records.push(record);
    }
    return sections.filter((section) => section.records.length > 0);
  }, [filtered, nav, today, timeZone]);
  const activeName = navigation.find((item) => item.key === nav)?.label ?? '全部内容';
  const counts = (kind: 'all' | RecordKind) => kind === 'all' ? records.length : records.filter((record) => record.kind === kind).length;
  function applyTag(value: string) {
    setTag(value); setMobileDetail(false);
  }
  function openComposer() {
    if (!leaveEditor()) return;
    setNewKind(nav === 'article' || nav === 'task' ? nav : 'note');
  }

  return <div className="app-shell">
    <aside className="sidebar" aria-label="工作区导航">
      <a className="brand" href="#" onClick={(event) => { event.preventDefault(); navigate('all'); }}><span className="brand-symbol"><Leaf size={25} strokeWidth={1.5} /></span><span><strong>懒记<span className="brand-dot">.</span></strong><small>LazyNote</small></span></a>
      <div className="local-indicator"><span className={apiError ? 'status-dot status-offline' : 'status-dot'} />{apiError ? '连接需要注意' : snapshot ? '本地工作区' : '正在连接本地'}<span className="local-only">仅此设备</span></div>
      <button type="button" className="button button-primary new-button" onClick={openComposer} disabled={!snapshot || busy || loading}><Plus size={17} />记一笔<span className="new-hint">随时开始</span></button>
      <nav className="source-nav">{navigation.map(({ key, label, icon: Icon }) => <button type="button" key={key} className={`nav-item ${nav === key ? 'active' : ''}`} onClick={() => navigate(key)} aria-current={nav === key ? 'page' : undefined}><Icon size={18} strokeWidth={1.7} /><span>{label}</span><span className="nav-count">{counts(key)}</span></button>)}</nav>
      <section className="sidebar-tags"><h2>主题标签 <span>{snapshot?.tags.length ?? 0}</span></h2>{snapshot?.tags.length ? <div className="tag-cloud">{snapshot.tags.map((value) => <button type="button" className={`tag ${tag === value ? 'active' : ''}`} aria-pressed={tag === value} onClick={() => { setTag(tag === value ? null : value); setMobileDetail(false); }} key={value}><span>#</span>{value}</button>)}</div> : <p className="sidebar-note">先记录，再整理。<br />真实生成的中文标签会出现在这里。</p>}</section>
      <div className="sidebar-bottom"><div className="organize-card"><div className="organize-title"><Terminal size={15} />给内容理理头绪</div><p>在终端显式运行，不会自动调用 AI。</p><div className="command-line"><code>vp run organize</code><button type="button" className="icon-button" aria-label="复制整理命令" onClick={() => { void copyCommand(); }}><Clipboard size={14} /></button></div>{copyMessage && <p role="status" className="copy-message">{copyMessage}</p>}</div><span className="sidebar-footnote"><FolderOpen size={13} />Markdown 是原本，网页是窗口。</span></div>
    </aside>

    <main className="main-workspace">
      <header className="topbar"><div className="breadcrumbs"><span>我的笔记本</span><ChevronRight size={13} /><strong>{activeName}</strong></div><div className="topbar-actions"><span className="timezone-label" title="到期日期使用的工作区时区">{snapshot?.timeZone}</span><button type="button" className="button button-quiet refresh-button" onClick={() => { void refresh(); }} disabled={loading || busy}><RefreshCw size={15} className={loading ? 'spinning' : ''} />{loading ? '读取中' : '刷新文件'}</button></div></header>
      <div className="workspace-heading"><div><p className="eyebrow">给思绪一点空间</p><h1>{activeName}<span>{snapshot ? counts(nav) : '—'}</span></h1><p className="heading-description">{nav === 'all' ? '不必急着分类，先把值得留下的放在这里。' : kinds[nav].description}</p></div><span className="heading-decoration" aria-hidden="true"><Leaf size={43} strokeWidth={0.8} /></span></div>
      <div className="search-toolbar"><label className="search-field"><Search size={18} aria-hidden="true" /><span className="sr-only">搜索标题、正文、收藏正文或标签</span><input type="search" value={query} onChange={(event) => { setQuery(event.target.value); setMobileDetail(false); }} placeholder="搜索标题、正文、标签…" /><kbd aria-hidden="true">搜索</kbd></label>{nav === 'task' && <fieldset className="task-filters"><legend className="sr-only">完成状态</legend>{([{ key: 'open', label: '未完成' }, { key: 'done', label: '已完成' }, { key: 'all', label: '全部' }] as const).map((item) => <label key={item.key} className={taskFilter === item.key ? 'active' : ''}><input type="radio" name="task-filter" checked={taskFilter === item.key} onChange={() => { setTaskFilter(item.key); setMobileDetail(false); }} />{item.label}</label>)}</fieldset>}</div>
      {(tag || query) && <div className="active-filters"><span>{filtered.length} 条匹配</span>{tag && <button type="button" className="tag active" onClick={() => setTag(null)}>#{tag}<X size={12} /><span className="sr-only">清除此标签</span></button>}<button className="text-button" type="button" onClick={() => { setTag(null); setQuery(''); }}>清除筛选</button></div>}
      {apiError && <div className="notice notice-error global-notice" role="alert"><CircleAlert size={18} /><div><strong>{snapshot ? '文件读取或操作失败' : '还没有连接到本地笔记本'}</strong><p>{apiError}</p></div><button type="button" className="button button-small" onClick={() => { if (editing) void loadSnapshot(); else void refresh(); }} disabled={loading || busy}>重新读取</button></div>}
      {notice && <div className="notice notice-success global-notice" role="status"><CheckCheck size={17} /><p>{notice}</p><button type="button" className="icon-button" onClick={() => setNotice('')} aria-label="关闭操作提示"><X size={15} /></button></div>}
      {snapshot && !snapshot.modelConfigured && <div className="config-hint"><Terminal size={15} /><p>记录与编辑随时可用。要生成中文标签，请先在 <code>.env</code> 配置模型 API（<code>OPENAI_API_KEY</code>、<code>OPENAI_MODEL</code>），再运行 <code>vp run organize</code>。</p></div>}

      {!snapshot ? (
        <div className="initial-state">
          {loading ? <><LoaderCircle size={27} className="spinning" /><h2>正在打开你的笔记本</h2><p>只读取本机文件，不会调用模型。</p></> : <><FolderOpen size={34} strokeWidth={1.2} /><h2>让本地笔记本保持打开</h2><p>在项目目录运行 <code>vp run dev</code>，然后重新读取。</p><button className="button button-primary" type="button" onClick={() => { void loadSnapshot(); }}>重新连接</button></>}
        </div>
      ) : records.length === 0 && !editing ? (
        <section className="first-run">
          <div className="first-run-mark"><BookOpen size={42} strokeWidth={1.1} /><span>一页新的开始</span></div>
          <h2>把脑海里的，轻轻放下来。</h2>
          <p>一段随手记、一个想读的链接，或一件要做的事。<br />不用想好分类，也不必写得完整。</p>
          <button className="button button-primary" type="button" onClick={openComposer}><Plus size={17} />写下第一笔</button>
          <div className="first-run-files">
            <span className="eyebrow">喜欢直接编辑文件？</span>
            <div className="entry-file"><FileText size={17} /><div><strong>随手记与网址收藏</strong><code>inbox.md</code></div></div>
            <div className="entry-file"><ListTodo size={17} /><div><strong>待办清单</strong><code>tasks.md</code></div></div>
            <div className="entry-file"><BookOpen size={17} /><div><strong>自己命名的文章</strong><code>articles/inbox/你的文件名.md</code></div></div>
            <p>随手记用独立的 <code>---</code> 分隔（代码块内除外）。<br />待办可写 <code>- [ ] 事项 📅 YYYY-MM-DD</code>。<br />文章可在新建窗口中自定文件名。</p>
            <div className="first-run-command"><Terminal size={15} /><code>vp run organize</code><span>需要时，再整理</span></div>
          </div>
        </section>
      ) : <div className={`content-workspace ${mobileDetail ? 'show-detail' : ''}`}>
        <section className="record-list" aria-label="内容列表"><div className="list-heading"><span>{nav === 'task' ? '行动清单' : '记录'} <span className="muted">/ {filtered.length}</span></span><span>{loading ? '更新中…' : '按日期排列'}</span></div>{filtered.length === 0 ? <div className="list-empty"><Search size={27} strokeWidth={1.3} /><h2>{query || tag ? '没有找到匹配内容' : nav === 'task' && taskFilter === 'open' ? '暂时没有未完成待办' : '这里还很安静'}</h2><p>{query || tag ? '试试其他关键词，或清除当前筛选。' : '新建一条内容，或在源文件记录后刷新。'}</p>{query || tag ? <button type="button" className="button button-small" onClick={() => { setQuery(''); setTag(null); }}>清除筛选</button> : <button type="button" className="button button-small" onClick={openComposer}><Plus size={14} />记一笔</button>}</div> : groups.map((group) => <div key={group.name} className="record-group">{group.name && <h2 className={`group-heading ${group.name === '已逾期' ? 'overdue-text' : ''}`}>{group.name}<span>{group.records.length}</span></h2>}{group.records.map((record) => {
          const Icon = kinds[record.kind].icon;
          const due = record.due ? localDay(record.due, timeZone) : '';
          return <article className={`record-card ${selectedId === record.id ? 'selected' : ''} ${record.done && record.kind === 'task' ? 'completed' : ''}`} key={record.id}>
            {record.kind === 'task' && <label className="record-checkbox"><input type="checkbox" aria-label={`${record.done ? '恢复待办' : '完成待办'}：${record.title}`} checked={record.done} onChange={() => { void toggle(record); }} disabled={busy || loading || !record.sourceAvailable} /><span className="sr-only">完成状态</span></label>}
            <button type="button" className={`record-select ${record.kind === 'task' ? 'has-checkbox' : ''}`} aria-pressed={selectedId === record.id} onClick={() => selectRecord(record)}><div className="record-topline"><span className="record-kind"><Icon size={12} />{kinds[record.kind].label}</span><time dateTime={record.date}>{displayDate(record.date, timeZone)}</time></div><h3>{record.title || '无标题记录'}</h3><p className="record-excerpt">{excerpt(record)}</p><div className="record-bottom"><span className="record-tags">{record.tags.slice(0, 2).map((value) => <span key={value}>#{value}</span>)}</span>{record.kind === 'task' && due ? <span className={`chip ${!record.done && due < today ? 'chip-error' : 'chip-neutral'}`}>{record.done ? '已完成' : due === today ? '今天截止' : `${displayDate(due, timeZone)} 截止`}</span> : <Status record={record} />}</div>{record.collectionStatus === 'error' && <span className="collection-list-error"><CircleAlert size={11} />公开正文未留存</span>}</button>
          </article>;
        })}</div>)}</section>

        <section className="record-detail" aria-label="内容详情">{selected ? <><div className="detail-toolbar"><button type="button" className="button button-quiet mobile-back" onClick={() => { if (leaveEditor()) setMobileDetail(false); }}><ArrowLeft size={16} />返回列表</button><span className="detail-kind">{kinds[selected.kind].label}<span> / </span>{editing ? '编辑源内容' : '原文'}</span>{!editing && <button type="button" className="button button-small" onClick={startEdit} disabled={!selected.sourceAvailable || busy || loading} title={!selected.sourceAvailable ? '源文件已不可用，不能修改归档副本' : '编辑真实源文件'}><Pencil size={14} />编辑原文</button>}</div>
          <div className="detail-body"><div className="detail-status"><Status record={selected} />{selected.kind === 'task' && <span className={`chip ${selected.done ? 'chip-organized' : 'chip-neutral'}`}>{selected.done ? '已完成' : '未完成'}</span>}</div><h2 className="detail-title">{selected.title || '无标题记录'}</h2><div className="detail-meta"><time dateTime={selected.date}>{displayDate(selected.date, timeZone)}</time>{selected.kind === 'task' && selected.due && <span className={!selected.done && localDay(selected.due, timeZone) < today ? 'overdue-text' : ''}>截止 {displayDate(selected.due, timeZone)}</span>}<span>{timeZone}</span></div>
          {!!selected.tags.length && <div className="detail-tags">{selected.tags.map((value) => <button type="button" className={`tag ${tag === value ? 'active' : ''}`} onClick={() => applyTag(value)} key={value}>#{value}</button>)}</div>}
          {!selected.sourceAvailable && <div className="notice notice-warning"><FolderOpen size={17} /><p>源文件已不可用。当前保留的是收录内容，不能在这里编辑或勾选待办；请恢复源文件后刷新。</p></div>}
          {selected.status === 'pending' && <div className="detail-hint"><Terminal size={15} /><p>内容已记录，等待显式整理。运行 <code>vp run organize</code> 后更新标签与归档。</p></div>}
          {selected.status === 'error' && <div className="notice notice-error"><CircleAlert size={17} /><div><strong>AI / 归档整理失败</strong><p>{selected.error || '整理未完成，请查看整理命令输出。'}</p><p>原文仍在。检查 .env 中的模型 API 配置后，重新运行整理命令。</p></div></div>}
          {selected.kind === 'task' && !editing && <label className="detail-task-toggle"><input type="checkbox" checked={selected.done} onChange={() => { void toggle(selected); }} disabled={busy || loading || !selected.sourceAvailable} />{selected.done ? '已完成 · 点击恢复为待办' : '标记为已完成'}{busy && <LoaderCircle size={14} className="spinning" />}</label>}
          {editing ? <form className="editor" onSubmit={saveEdit} onKeyDown={(event) => { if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); event.currentTarget.requestSubmit(); } }}><label className="field">源内容 <span className="muted">Markdown</span><textarea value={draft} onChange={(event) => setDraft(event.target.value)} rows={16} autoFocus disabled={busy} required /></label><p className="field-help">保存直接修改 <code>{selected.source}</code>，不会调用模型。⌘ / Ctrl + Enter 保存。</p>{editError && <div className="notice notice-error" role="alert"><CircleAlert size={17} /><div><strong>{conflict ? '文件发生冲突，草稿未丢失' : '保存未完成'}</strong><p>{editError}</p>{conflict && <><p>先读取最新文件作对照，再决定如何合并。系统不会覆盖外部修改。</p><button className="button button-small" type="button" onClick={() => { void compareLatest(); }} disabled={loading || busy}>{loading ? '读取中…' : '读取最新文件，保留草稿'}</button></>}</div></div>}{comparison && <div className="conflict-comparison"><h3>最新源内容 · 只读对照</h3><pre>{comparison.content}</pre><p>请将需要保留的内容合并到上方草稿；继续表示你已核对最新文件。</p><button type="button" className="button button-small" onClick={() => { setEditRevision(comparison.revision); setOriginalDraft(comparison.content); setConflict(false); setEditError(''); setComparison(null); }}>已核对，以最新修订继续编辑</button></div>}<div className="editor-actions"><span className="field-help">{dirty ? '尚未保存' : '内容未修改'}</span><div className="button-row"><button type="button" className="button button-quiet" onClick={leaveEditor} disabled={busy}>取消</button><button className="button button-primary" type="submit" disabled={busy || loading || !dirty || !draft.trim() || conflict || !selected.sourceAvailable}>{busy ? <LoaderCircle size={15} className="spinning" /> : <Check size={15} />}{busy ? '保存中…' : '保存修改'}</button></div></div></form> : <div className="source-content"><Markdown content={selected.content} /></div>}
          {selected.url && <section className="collected-section"><div className="section-label"><Link2 size={15} /><h3>链接与公开正文</h3></div><a className="original-link" href={selected.url} target="_blank" rel="noopener noreferrer">{selected.url}<ArrowUpRight size={14} /></a>{selected.collectionStatus === 'error' && <div className="notice notice-warning"><CircleAlert size={17} /><div><strong>正文获取失败 · 链接与备注已保留</strong><p>{selected.collectionError || '未能取得公开正文。'}</p><p>可在下次运行整理命令时重试；不会绕过登录或付费限制。</p></div></div>}{selected.collectionStatus === 'pending' && <p className="detail-hint">公开正文等待整理命令获取，目前不代表已留存。</p>}{selected.collectionStatus === 'none' && !selected.collectedContent && <p className="detail-hint">尚无留存正文。请显式运行整理命令。</p>}{selected.collectedContent && <><div className="collected-heading"><h3>{selected.collectedTitle || '留存的公开正文'}</h3><span className="chip chip-organized">已留存正文</span></div><Markdown content={selected.collectedContent} /></>}{selected.collectionStatus === 'saved' && !selected.collectedContent && <p className="detail-hint">服务标记已获取，但没有可显示的正文。请检查整理输出。</p>}</section>}
          <footer className="source-footer"><div><span>源文件</span><code>{selected.source}</code></div><div><span>归档位置</span>{selected.archivePath ? <code>{selected.archivePath}</code> : <span>尚未归档</span>}</div><div><span>最近修改</span><span>{displayDate(selected.updatedAt, timeZone)}</span></div><p>原文属于你，整理只增添标签与归档。</p></footer></div></> : <div className="detail-placeholder"><BookOpen size={37} strokeWidth={1} /><h2>翻开一条记录</h2><p>从左侧选择，慢慢阅读。<br />每一个念头，都有原来的样子。</p><span>本地保存 · Markdown 原文</span></div>}</section>
      </div>}
      {snapshot && snapshot.sources.length > 0 && <details className="source-documents"><summary><FolderOpen size={14} />查看入口文件 <span>{snapshot.sources.length}</span></summary><div>{snapshot.sources.map((source) => <details key={source.path}><summary><span>{source.label}</span><code>{source.path}</code></summary><pre>{source.content || '文件当前为空，可以从这里开始记录。'}</pre><p>此处为只读源文件预览；编辑单条记录请使用详情中的「编辑原文」。</p></details>)}</div></details>}
    </main>
    {newKind && <Composer kind={newKind} onClose={() => setNewKind(null)} onCreated={created} />}
  </div>;
}
