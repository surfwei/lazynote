import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight, BookOpen, Check, ChevronRight, Circle, CircleAlert,
  Clipboard, FileText, FolderOpen, Inbox, Leaf, Link2, ListTodo,
  LoaderCircle, LockKeyhole, RefreshCw, Search, Terminal, X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { NoteRecord, RecordKind, WorkspaceSnapshot } from '../shared';

const kinds: Record<RecordKind, { label: string; icon: LucideIcon; description: string }> = {
  note: { label: '随手记', icon: FileText, description: '念头、日记与备忘，保留每一笔原来的样子。' },
  article: { label: '文章', icon: BookOpen, description: '自己命名的文章，在这里安静地读。' },
  link: { label: '收藏', icon: Link2, description: '网址、收藏理由与已经留存的公开正文。' },
  task: { label: '待办', icon: ListTodo, description: '看清接下来要做的事；完成状态请在 tasks.md 中修改。' },
};
const navigation: { key: 'all' | RecordKind; label: string; icon: LucideIcon }[] = [
  { key: 'all', label: '全部内容', icon: Inbox },
  { key: 'note', label: '随手记', icon: FileText },
  { key: 'article', label: '文章', icon: BookOpen },
  { key: 'link', label: '收藏', icon: Link2 },
  { key: 'task', label: '待办', icon: ListTodo },
];
const emptyRecords: NoteRecord[] = [];
type TaskFilter = 'open' | 'done' | 'all';

async function readWorkspace(signal?: AbortSignal): Promise<WorkspaceSnapshot> {
  let response: Response;
  try {
    response = await fetch('/api/workspace', { method: 'GET', cache: 'no-store', signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error('无法连接本地服务。请确认 vp run dev 仍在运行，然后重试。');
  }
  if (!response.ok) {
    let message = `本地服务返回错误（${response.status}）`;
    try {
      const body: unknown = await response.json();
      if (body && typeof body === 'object' && 'error' in body && typeof body.error === 'string') message = body.error;
    } catch { /* An HTTP error may not include a JSON body. */ }
    throw new Error(message);
  }
  return response.json() as Promise<WorkspaceSnapshot>;
}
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
function plainText(content: string) {
  return content.replace(/<!--[^]*?-->/g, '').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*[-*+]\s+\[[ xX]\]\s*/gm, '').replace(/[#>*`~]/g, '').replace(/\s+/g, ' ').trim();
}
function titleOf(record: NoteRecord) {
  return record.title.trim() || record.collectedTitle?.trim() || plainText(record.content).slice(0, 60) || record.url || '无标题记录';
}
function excerpt(record: NoteRecord) {
  const content = plainText(record.content);
  const body = content === titleOf(record) && record.collectedContent ? plainText(record.collectedContent) : content;
  return body.slice(0, 240) || plainText(record.collectedContent ?? '').slice(0, 240) || record.url || '打开阅读原文与来源信息';
}
function Markdown({ content }: { content: string }) {
  return <div className="markdown"><ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={{
    a: ({ children, href }) => <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>,
    img: ({ alt }) => <span className="image-reference">[图片{alt ? `：${alt}` : ''} · 请在源文件中查看]</span>,
    input: ({ type, checked }) => type === 'checkbox' ? <span className="markdown-task-state" role="img" aria-label={checked ? '已完成' : '未完成'}>{checked ? <Check size={15} aria-hidden="true" /> : <Circle size={15} aria-hidden="true" />}</span> : null,
  }}>{content}</ReactMarkdown></div>;
}
function Status({ record }: { record: NoteRecord }) {
  if (record.status === 'error') return <span className="chip chip-error"><CircleAlert size={12} aria-hidden="true" />整理失败</span>;
  if (record.status === 'pending') return <span className="chip chip-pending">待整理</span>;
  return <span className="chip chip-organized"><Check size={12} aria-hidden="true" />已整理</span>;
}
function TaskStatus({ done }: { done: boolean }) {
  return <span className={`task-state ${done ? 'task-done' : ''}`}>{done ? <Check size={15} aria-hidden="true" /> : <Circle size={15} aria-hidden="true" />}{done ? '已完成' : '未完成'}</span>;
}

function Reader({ record, timeZone, today, loading, apiError, onClose, onTag, onRefresh }: {
  record: NoteRecord;
  timeZone: string;
  today: string;
  loading: boolean;
  apiError: string;
  onClose: () => void;
  onTag: (tag: string) => void;
  onRefresh: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    const previousOverflow = document.body.style.overflow;
    element?.showModal();
    document.body.style.overflow = 'hidden';
    return () => { element?.close(); document.body.style.overflow = previousOverflow; };
  }, []);
  function chooseTag(value: string) {
    dialog.current?.close();
    onTag(value);
  }
  return <dialog ref={dialog} className="reader" aria-labelledby="reader-title" onClose={(event) => { if (!event.currentTarget.open) onClose(); }}>
    <header className="reader-toolbar"><span>{kinds[record.kind].label}<span className="reader-toolbar-divider">/</span>只读原文</span><div className="reader-actions"><button type="button" className="icon-button" disabled={loading} onClick={onRefresh} aria-label={loading ? '正在读取最新文件' : '刷新当前阅读内容'}><RefreshCw size={16} className={loading ? 'spinning' : ''} aria-hidden="true" /></button><button type="button" className="button button-quiet" autoFocus onClick={() => dialog.current?.close()} aria-label="关闭阅读，返回卡片"><X size={18} aria-hidden="true" />关闭<span className="escape-hint">Esc</span></button></div></header>
    <div className="reader-body">
      {apiError && <div className="notice notice-error" role="alert"><CircleAlert size={17} aria-hidden="true" /><div><strong>刷新失败 · 仍显示上次读取的内容</strong><p>{apiError}</p><button type="button" className="button button-small" onClick={onRefresh} disabled={loading}>重新读取</button></div></div>}
      <div className="reader-status"><Status record={record} />{record.kind === 'task' && <TaskStatus done={record.done} />}</div>
      <h2 id="reader-title" className="reader-title">{titleOf(record)}</h2>
      <div className="reader-meta"><time dateTime={record.date}>{displayDate(record.date, timeZone)}</time>{record.kind === 'task' && record.due && <span className={!record.done && localDay(record.due, timeZone) < today ? 'overdue-text' : ''}>截止 {displayDate(record.due, timeZone)}</span>}<span>{timeZone}</span></div>
      {!!record.tags.length && <div className="reader-tags" aria-label="按主题筛选">{record.tags.map((value) => <button type="button" className="tag" onClick={() => chooseTag(value)} key={value} aria-label={`关闭阅读并筛选标签：${value}`}>#{value}</button>)}</div>}
      {!record.sourceAvailable && <div className="notice notice-warning"><FolderOpen size={17} aria-hidden="true" /><p>源文件已不可用，当前显示保留的收录内容。请在文件编辑器中恢复源文件，再刷新网页。</p></div>}
      {record.status === 'pending' && <div className="reader-hint"><Terminal size={15} aria-hidden="true" /><p>等待显式整理。在终端运行 <code>vp run organize</code> 后刷新，可查看更新的标签与归档。</p></div>}
      {record.status === 'error' && <div className="notice notice-error"><CircleAlert size={17} aria-hidden="true" /><div><strong>标签 / 归档整理失败</strong><p>{record.error || '整理未完成，请查看整理命令输出。'}</p><p>原文仍保留。请检查模型 API 配置与命令输出，再在终端重新整理。</p></div></div>}
      <section className="source-content" aria-labelledby="original-content-title"><div className="section-label"><FileText size={15} aria-hidden="true" /><h3 id="original-content-title">原文</h3></div>{record.content.trim() ? <Markdown content={record.content} /> : <p className="reader-hint">这条记录没有可显示的原文。</p>}</section>
      {record.url && <section className="collected-section" aria-labelledby="collected-content-title"><div className="section-label"><Link2 size={15} aria-hidden="true" /><h3 id="collected-content-title">链接与公开正文</h3></div><a className="original-link" href={/^https?:\/\//i.test(record.url) ? record.url : undefined} target="_blank" rel="noopener noreferrer">{record.url}<ArrowUpRight size={14} aria-hidden="true" /></a>
        {record.collectionStatus === 'error' && <div className="notice notice-warning"><CircleAlert size={17} aria-hidden="true" /><div><strong>正文获取失败 · 链接与备注已保留</strong><p>{record.collectionError || '未能取得公开正文。'}</p><p>可在下次运行整理命令时重试；不会绕过登录或付费限制。</p></div></div>}
        {record.collectionStatus === 'pending' && <p className="reader-hint">公开正文等待整理命令获取，目前不代表已留存。</p>}
        {record.collectionStatus === 'none' && !record.collectedContent && <p className="reader-hint">尚无留存正文。需要时请在终端运行整理命令。</p>}
        {record.collectedContent && <><div className="collected-heading"><h3>{record.collectedTitle || '留存的公开正文'}</h3><span className="chip chip-organized">已留存正文</span></div><Markdown content={record.collectedContent} /></>}
        {record.collectionStatus === 'saved' && !record.collectedContent && <p className="reader-hint">服务标记已获取，但没有可显示的正文。请检查整理输出。</p>}
      </section>}
      <footer className="source-footer"><dl><div><dt>源文件</dt><dd><code>{record.source}</code>{!record.sourceAvailable && <span>（当前不可用）</span>}</dd></div><div><dt>归档位置</dt><dd>{record.archivePath ? <code>{record.archivePath}</code> : '尚未归档'}</dd></div><div><dt>首次收录</dt><dd><time dateTime={record.createdAt}>{displayDate(record.createdAt, timeZone)}</time></dd></div><div><dt>最近修改</dt><dd><time dateTime={record.updatedAt}>{displayDate(record.updatedAt, timeZone)}</time></dd></div></dl><p>网页只读。请在源文件中修改内容或待办状态；整理仅由终端命令触发。</p></footer>
    </div>
  </dialog>;
}

function SourceInstructions() {
  return <section className="first-run" aria-labelledby="first-run-title">
    <div className="section-heading"><div><span className="eyebrow">入口指南 · 不是示例记录</span><h2 id="first-run-title">从源文件写下第一笔</h2><p>工作区还没有记录。用你习惯的文件编辑器写 Markdown，再回到这里刷新阅读。</p></div><FolderOpen size={30} strokeWidth={1.2} aria-hidden="true" /></div>
    <div className="instruction-grid">
      <article className="instruction-card"><FileText size={23} strokeWidth={1.5} aria-hidden="true" /><span className="eyebrow">01 / 随手记与收藏</span><h3><code>inbox.md</code></h3><p>写下念头、日记，或粘贴网址与收藏理由。多条记录用独立一行 <code>---</code> 分隔，代码围栏内除外。</p></article>
      <article className="instruction-card"><ListTodo size={23} strokeWidth={1.5} aria-hidden="true" /><span className="eyebrow">02 / 待办清单</span><h3><code>tasks.md</code></h3><p>使用 <code>- [ ] 事项</code> 记录待办，完成后在文件中改为 <code>- [x]</code>。可添加 <code>📅 YYYY-MM-DD</code> 指定截止日期。</p></article>
      <article className="instruction-card"><BookOpen size={23} strokeWidth={1.5} aria-hidden="true" /><span className="eyebrow">03 / 自己命名的文章</span><h3><code>articles/inbox/你的文件名.md</code></h3><p>每篇文章一个 Markdown 文件，文件名由你决定。可用 YAML <code>date: YYYY-MM-DD</code> 指定文章日期。</p></article>
    </div>
    <p className="first-run-note"><Terminal size={16} aria-hidden="true" /><span>需要标签与归档时，在终端执行 <code>vp run organize</code>。打开网页或刷新只读取文件，不调用模型，也不能修改内容。</span></p>
  </section>;
}

export default function App() {
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [apiError, setApiError] = useState('');
  const [notice, setNotice] = useState('');
  const [nav, setNav] = useState<'all' | RecordKind>('all');
  const [query, setQuery] = useState('');
  const [tag, setTag] = useState<string | null>(null);
  const [source, setSource] = useState('');
  const [taskFilter, setTaskFilter] = useState<TaskFilter>('open');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [copyMessage, setCopyMessage] = useState('');
  const records = snapshot?.records ?? emptyRecords;
  const timeZone = snapshot?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const today = localDay(new Date(), timeZone);
  const selected = records.find((record) => record.id === selectedId);
  const loadSnapshot = useCallback(async (signal?: AbortSignal) => {
    setLoading(true); setApiError('');
    try {
      const data = await readWorkspace(signal);
      if (!signal?.aborted) setSnapshot(data);
    } catch (error) {
      if (!signal?.aborted) setApiError(error instanceof Error ? error.message : '读取未完成，请重试。');
    } finally { if (!signal?.aborted) setLoading(false); }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void loadSnapshot(controller.signal);
    return () => controller.abort();
  }, [loadSnapshot]);
  useEffect(() => {
    if (selectedId && snapshot && !selected) {
      setSelectedId(null);
      setNotice('这条记录已不在最新工作区中，已返回卡片。现有筛选保持不变。');
    }
  }, [snapshot, selectedId, selected]);
  async function copyCommand() {
    try { await navigator.clipboard.writeText('vp run organize'); setCopyMessage('命令已复制，请在终端执行'); }
    catch { setCopyMessage('复制不可用，请手动选择命令复制'); }
  }
  const filtered = useMemo(() => {
    const keyword = query.trim().toLocaleLowerCase();
    return records.filter((record) => (nav === 'all' || record.kind === nav)
      && (!tag || record.tags.includes(tag)) && (!source || record.source === source)
      && (!keyword || [record.title, record.content, record.collectedTitle, record.collectedContent, record.url, ...record.tags].filter(Boolean).join('\n').toLocaleLowerCase().includes(keyword))
      && (nav !== 'task' || taskFilter === 'all' || (taskFilter === 'done' ? record.done : !record.done)))
      .sort((left, right) => right.date.localeCompare(left.date) || right.createdAt.localeCompare(left.createdAt));
  }, [records, nav, tag, source, query, taskFilter]);
  const groups = useMemo(() => {
    if (nav !== 'task') return [{ name: '', records: filtered }];
    const sections = ['已逾期', '今天', '接下来', '无截止日期', '已完成'].map((name) => ({ name, records: [] as NoteRecord[] }));
    for (const record of filtered) {
      const due = record.due ? localDay(record.due, timeZone) : '';
      const index = record.done ? 4 : !due ? 3 : due < today ? 0 : due === today ? 1 : 2;
      sections[index]!.records.push(record);
    }
    return sections.filter((section) => section.records.length > 0);
  }, [filtered, nav, today, timeZone]);
  const sources = useMemo(() => [...new Set(records.map((record) => record.source))].sort((left, right) => left.localeCompare(right, 'zh-CN')), [records]);
  const activeName = navigation.find((item) => item.key === nav)?.label ?? '全部内容';
  const counts = (kind: 'all' | RecordKind) => kind === 'all' ? records.length : records.filter((record) => record.kind === kind).length;
  function clearFilters() { setTag(null); setQuery(''); setSource(''); }
  function applyTag(value: string) { setTag(value); setSelectedId(null); }

  return <div className="app-shell">
    <aside className="sidebar" aria-label="工作区导航">
      <a className="brand" href="#workspace" onClick={() => setNav('all')}><span className="brand-symbol"><Leaf size={25} strokeWidth={1.5} aria-hidden="true" /></span><span><strong>懒记<span className="brand-dot">.</span></strong><small>LazyNote</small></span></a>
      <div className="local-indicator"><span className={apiError ? 'status-dot status-offline' : 'status-dot'} aria-hidden="true" />{apiError ? '连接需要注意' : snapshot ? '本地工作区' : '正在连接本地'}<span className="local-only">仅此设备</span></div>
      <div className="read-only-badge"><LockKeyhole size={16} aria-hidden="true" /><strong>只读浏览</strong><span>在源文件中记录</span></div>
      <nav className="source-nav" aria-label="内容类型">{navigation.map(({ key, label, icon: Icon }) => <button type="button" key={key} className={`nav-item ${nav === key ? 'active' : ''}`} onClick={() => setNav(key)} aria-current={nav === key ? 'page' : undefined}><Icon size={18} strokeWidth={1.7} aria-hidden="true" /><span>{label}</span><span className="nav-count">{snapshot ? counts(key) : '—'}</span></button>)}</nav>
      <section className="sidebar-tags"><h2>主题标签 <span>{snapshot?.tags.length ?? 0}</span></h2>{snapshot?.tags.length ? <div className="tag-cloud">{snapshot.tags.map((value) => <button type="button" className={`tag ${tag === value ? 'active' : ''}`} aria-pressed={tag === value} onClick={() => setTag(tag === value ? null : value)} key={value}>#{value}</button>)}</div> : <p className="sidebar-note">先在源文件记录。<br />整理后的中文标签会出现在这里。</p>}</section>
      <div className="sidebar-bottom"><div className="organize-card"><div className="organize-title"><Terminal size={15} aria-hidden="true" />需要时，再整理</div><p>只在终端显式运行。网页不会调用模型。</p><div className="command-line"><code>vp run organize</code><button type="button" className="icon-button" aria-label="复制整理命令" onClick={() => { void copyCommand(); }}><Clipboard size={15} aria-hidden="true" /></button></div>{copyMessage && <p role="status" className="copy-message">{copyMessage}</p>}</div><span className="sidebar-footnote"><FolderOpen size={13} aria-hidden="true" />Markdown 是原本，网页是窗口。</span></div>
    </aside>
    <main className="main-workspace" id="workspace">
      <header className="topbar"><div className="breadcrumbs"><span>我的笔记本</span><ChevronRight size={13} aria-hidden="true" /><strong>{activeName}</strong></div><div className="topbar-actions"><span className="timezone-label" title="到期日期使用的工作区时区">{snapshot?.timeZone}</span><button type="button" className="button button-quiet refresh-button" onClick={() => { void loadSnapshot(); }} disabled={loading}><RefreshCw size={15} className={loading ? 'spinning' : ''} aria-hidden="true" />{loading ? '读取中' : '刷新文件'}</button></div></header>
      <div className="workspace-heading"><div><p className="eyebrow">本地记录，静静翻阅</p><h1>{activeName}<span>{snapshot ? counts(nav) : '—'}</span></h1><p className="heading-description">{nav === 'all' ? '每一笔原文，每一篇收藏。把值得留下的，慢慢读。' : kinds[nav].description}</p></div><span className="heading-decoration" aria-hidden="true"><Leaf size={43} strokeWidth={0.8} /></span></div>
      <div className="search-toolbar"><label className="search-field"><Search size={18} aria-hidden="true" /><span className="sr-only">搜索标题、正文、收藏正文或标签</span><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索标题、正文、标签…" /></label><label className="source-filter"><span>来源</span><select value={source} onChange={(event) => setSource(event.target.value)}><option value="">全部源文件</option>{source && !sources.includes(source) && <option value={source}>{source}（已移除）</option>}{sources.map((path) => <option key={path} value={path}>{path}</option>)}</select></label></div>
      {nav === 'task' && <fieldset className="task-filters"><legend className="sr-only">待办完成状态筛选</legend>{([{ key: 'open', label: '未完成' }, { key: 'done', label: '已完成' }, { key: 'all', label: '全部状态' }] as const).map((item) => <label key={item.key} className={taskFilter === item.key ? 'active' : ''}><input type="radio" name="task-filter" value={item.key} checked={taskFilter === item.key} onChange={() => setTaskFilter(item.key)} />{item.label}</label>)}</fieldset>}
      {(tag || query || source) && <div className="active-filters">{tag && <button type="button" className="tag active" onClick={() => setTag(null)}>#{tag}<X size={12} aria-hidden="true" /><span className="sr-only">清除此标签筛选</span></button>}<button className="text-button" type="button" onClick={clearFilters}>清除搜索、标签与来源筛选</button></div>}
      {apiError && <div className="notice notice-error global-notice" role="alert"><CircleAlert size={18} aria-hidden="true" /><div><strong>{snapshot ? '刷新失败 · 仍显示上次读取的内容' : '还没有连接到本地笔记本'}</strong><p>{apiError}</p></div><button type="button" className="button button-small" onClick={() => { void loadSnapshot(); }} disabled={loading}>重新读取</button></div>}
      {notice && <div className="notice global-notice" role="status"><p>{notice}</p><button type="button" className="icon-button" onClick={() => setNotice('')} aria-label="关闭阅读提示"><X size={15} aria-hidden="true" /></button></div>}
      {snapshot && !snapshot.modelConfigured && <div className="config-hint"><Terminal size={15} aria-hidden="true" /><p>浏览与搜索无需模型。需要中文标签时，请在 <code>.env</code> 配置模型 API，再在终端运行 <code>vp run organize</code>。</p></div>}
      {!snapshot ? <div className="initial-state" role="status">{loading ? <><LoaderCircle size={27} className="spinning" aria-hidden="true" /><h2>正在打开你的笔记本</h2><p>只读取本机文件，不会调用模型。</p></> : <><FolderOpen size={34} strokeWidth={1.2} aria-hidden="true" /><h2>让本地笔记本保持打开</h2><p>在项目目录运行 <code>vp run dev</code>，然后重新读取。</p><button className="button" type="button" onClick={() => { void loadSnapshot(); }}>重新连接</button></>}</div>
        : records.length === 0 ? <SourceInstructions /> : <section className="card-browser" aria-label="内容卡片" aria-busy={loading}>
          <div className="collection-heading"><span role="status">显示 {filtered.length} / {counts(nav)} 条{nav === 'task' ? '待办' : '记录'}</span><span>{loading ? '正在读取最新文件…' : '按记录日期 · 从新到旧'}</span></div>
          {filtered.length === 0 ? <div className="results-empty"><Search size={27} strokeWidth={1.3} aria-hidden="true" /><h2>{query || tag || source ? '没有找到匹配内容' : nav === 'task' && taskFilter === 'open' ? '暂时没有未完成待办' : '这里还没有内容'}</h2><p>{query || tag || source ? '试试其他关键词，或清除当前搜索、标签与来源筛选。' : '请在源文件中记录，修改后点击「刷新文件」。'}</p><div className="empty-actions">{(query || tag || source) && <button type="button" className="button button-small" onClick={clearFilters}>清除筛选</button>}{nav === 'task' && taskFilter !== 'all' && <button type="button" className="button button-small" onClick={() => setTaskFilter('all')}>查看全部待办状态</button>}</div></div> : groups.map((group) => <section className="record-group" key={group.name} aria-label={group.name || '全部匹配记录'}>{group.name && <h2 className={`group-heading ${group.name === '已逾期' ? 'overdue-text' : ''}`}>{group.name}<span>{group.records.length}</span></h2>}<div className="card-grid">{group.records.map((record) => {
            const Icon = kinds[record.kind].icon;
            const due = record.due ? localDay(record.due, timeZone) : '';
            return <article className={`record-card ${record.kind === 'task' && record.done ? 'completed' : ''}`} key={record.id}>
              <div className="record-topline"><span className="record-kind"><Icon size={14} aria-hidden="true" />{kinds[record.kind].label}</span><time dateTime={record.date}>{displayDate(record.date, timeZone)}</time></div>
              <h3><button type="button" className="record-open" aria-haspopup="dialog" onClick={() => setSelectedId(record.id)}><span className="record-title">{titleOf(record)}</span><span className="sr-only">，打开全文阅读</span></button></h3>
              <p className="record-excerpt">{excerpt(record)}</p>
              {record.kind === 'task' && <div className="record-task-meta"><TaskStatus done={record.done} />{due && <span className={!record.done && due < today ? 'overdue-text' : ''}>{due === today ? '今天截止' : `截止 ${displayDate(record.due!, timeZone)}`}</span>}</div>}
              <div className="record-tags" aria-label="主题标签">{record.tags.slice(0, 3).map((value) => <button type="button" key={value} className="tag" aria-label={`筛选标签：${value}`} onClick={() => applyTag(value)}>#{value}</button>)}{record.tags.length > 3 && <span className="more-tags">+{record.tags.length - 3}</span>}</div>
              <div className="record-bottom"><Status record={record} /><span className="card-reading-hint">阅读全文<ArrowUpRight size={14} aria-hidden="true" /></span></div>
              <div className="record-source"><FolderOpen size={12} aria-hidden="true" /><span title={record.source}>{record.sourceAvailable ? record.source : '源文件不可用 · 收录副本'}</span></div>
              {record.collectionStatus === 'error' && <p className="collection-card-message"><CircleAlert size={12} aria-hidden="true" />正文获取失败，链接与备注仍保留</p>}
              {record.collectedContent && record.collectionStatus !== 'error' && <p className="collection-card-message"><BookOpen size={12} aria-hidden="true" />已留存公开正文</p>}
            </article>;
          })}</div></section>)}
        </section>}
      {snapshot && snapshot.sources.length > 0 && <details className="source-documents"><summary><FolderOpen size={14} aria-hidden="true" />只读入口文件预览 <span>{snapshot.sources.length}</span></summary><div>{snapshot.sources.map((document) => <details key={document.path}><summary><span>{document.label}</span><code>{document.path}</code></summary><pre>{document.content || '文件当前为空。请在文件编辑器中记录内容。'}</pre><p>此处仅预览原文。请在源文件中修改，保存后刷新网页。</p></details>)}</div></details>}
    </main>
    {selected && <Reader key={selected.id} record={selected} timeZone={timeZone} today={today} loading={loading} apiError={apiError} onClose={() => setSelectedId(null)} onTag={applyTag} onRefresh={() => { void loadSnapshot(); }} />}
  </div>;
}
