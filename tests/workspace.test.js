import { mkdir, mkdtemp, readdir, readFile, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import dayjs from 'dayjs'
import { afterEach, describe, expect, test, vi } from 'vite-plus/test'
import { localDate, Workspace } from '../src/workspace.js'

/** Temporary workspace roots retained for unconditional fixture cleanup after each case.
 * @type {string[]} */
const roots = []
afterEach(/** Restore stubbed environment settings and remove every isolated workspace after a test.
 * @returns {Promise<void>} Resolves after all temporary fixture directories have been removed.
 */
  async () => {
    vi.unstubAllEnvs()
    await Promise.all(roots.splice(0).map(/** Remove one tracked temporary workspace recursively.
 * @param {string} root Absolute temporary workspace directory created by the fixture.
 * @returns {Promise<void>} Resolves when the fixture directory has been removed.
 */
      root => rm(root, { recursive: true, force: true }),
    ))
  },
)
/** Create an isolated initialized workspace fixture.
 * @returns {Promise<{ root: string; store: import('../src/workspace.js').Workspace; }>} Temporary workspace path and initialized Workspace instance tracked for cleanup.
 */
async function workspace() {
  /** Fresh temporary directory isolated from real user Markdown and index state.
 * @type {string} */
  const root = await mkdtemp(join(tmpdir(), 'lazynote-test-'))
  roots.push(root)
  /** Initialized workspace fixture whose filesystem is tracked for cleanup.
 * @type {import('../src/workspace.js').Workspace} */
  const store = new Workspace(root)
  await store.initialize()
  return { root, store }
}

describe('源文件修改与只读快照', /** Group regression cases for direct Markdown edits and readonly workspace snapshots.
 * @returns {void} Registers source-edit snapshot tests.
 */
  () => {
    test('直接修改固定入口文件后保留记录标识并刷新正文', /** Verify inbox edits preserve record identities while refreshing public content and source documents.
 * @returns {Promise<void>} Resolves after checking the original and revised snapshots.
 */
      async () => {
        /** Isolated filesystem and workspace pair used for the direct inbox-edit regression.
 * @type {{ root: string; store: import('../src/workspace.js').Workspace; }} */
        const { root, store } = await workspace()
        /** Fixed inbox entry edited directly to exercise readonly snapshot synchronization.
 * @type {string} */
        const path = join(root, 'inbox.md')
        await writeFile(path, '## 周末想法\n\n把阳台改成阅读角。\n')
        /** Initial snapshot establishing the note identity before its source text changes.
 * @type {import('../src/shared.js').WorkspaceSnapshot} */
        const before = await store.snapshot()
        /** Original note whose UUID must survive the subsequent direct Markdown edit.
 * @type {import('../src/shared.js').NoteRecord} */
        const note = before.records.find(/** Locate the inbox note created by the source-edit fixture.
 * @param {import('../src/shared.js').NoteRecord} record Public snapshot record being inspected.
 * @returns {boolean} Whether the record is a note.
 */
          record => record.kind === 'note',
        )
        expect(note.content).toContain('把阳台改成阅读角。')
        await writeFile(path, (await readFile(path, 'utf8')).replace('把阳台改成阅读角。', '把阳台改成阅读角，先量尺寸。'))
        /** Revised snapshot checked for refreshed text without duplicated note identities.
 * @type {import('../src/shared.js').WorkspaceSnapshot} */
        const after = await store.snapshot()
        expect(after.records.map(/** Extract record identities to detect accidental duplication after a note edit.
 * @param {import('../src/shared.js').NoteRecord} record Public record from the revised snapshot.
 * @returns {string} Stable record UUID.
 */
          record => record.id,
        )).toEqual([note.id])
        expect(after.records[0].content).toContain('先量尺寸。')
        expect(after.sources.find(/** Locate the fixed inbox source document in the revised snapshot.
 * @param {import('../src/shared.js').SourceDocument} source Public source document being inspected.
 * @returns {boolean} Whether this is the inbox.md entry.
 */
          source => source.path === 'inbox.md',
        )?.content).toContain('先量尺寸。')
      })

    test('直接修改待办完成状态和截止日期后反映在同一条记录中', /** Verify task completion and due-date edits update the same task identity.
 * @returns {Promise<void>} Resolves after checking task state before and after the file edit.
 */
      async () => {
        /** Isolated filesystem and workspace pair used for task checkbox and deadline edits.
 * @type {{ root: string; store: import('../src/workspace.js').Workspace; }} */
        const { root, store } = await workspace()
        /** Fixed tasks entry edited directly rather than through browser mutations.
 * @type {string} */
        const path = join(root, 'tasks.md')
        await writeFile(path, '- [ ] 周五交材料 📅 2026-11-13')
        /** Initial task capturing the identity, unchecked status, and explicit deadline.
 * @type {import('../src/shared.js').NoteRecord[]} */
        const [task] = (await store.snapshot()).records
        expect(task.done).toBe(false)
        expect(task.due).toBe('2026-11-13')
        await writeFile(path, (await readFile(path, 'utf8')).replace('- [ ]', '- [x]').replace('2026-11-13', '2026-11-14'))
        /** Revised task snapshot checked for the same identity with changed completion and deadline.
 * @type {import('../src/shared.js').WorkspaceSnapshot} */
        const after = await store.snapshot()
        expect(after.records.map(/** Extract task identities to detect accidental duplication after a checkbox edit.
 * @param {import('../src/shared.js').NoteRecord} record Public record from the revised task snapshot.
 * @returns {string} Stable task UUID.
 */
          record => record.id,
        )).toEqual([task.id])
        expect(after.records[0].done).toBe(true)
        expect(after.records[0].due).toBe('2026-11-14')
      })
  })

test('补抓成功后根据新正文重新生成标签，不沿用仅根据网址生成的标签', /** Verify a successful article retry regenerates tags from newly collected content.
 * @returns {Promise<void>} Resolves after checking the failed collection and successful retry.
 */
  async () => {
  /** Isolated content root used to simulate failed collection followed by a successful retry.
 * @type {{ root: string; store: import('../src/workspace.js').Workspace; }} */
    const { root } = await workspace()
    /** Fixture availability switch that controls whether the public article collector rejects.
 * @type {boolean} */
    let available = false
    /** Workspace injected with collection and classification fixtures that expose stale-tag reuse.
 * @type {import('../src/workspace.js').Workspace} */
    const store = new Workspace(root, {
      collector: /** Simulate an unavailable article followed by successful public-body collection.
 * @param {string} url Public article URL passed by the organizer.
 * @returns {Promise<{ url: string; title: string; content: string; }>} Collected astronomy article once the fixture becomes available.
 * @throws {Error} Rejects while the collection fixture is marked unavailable.
 */
async (url) => {
  if (!available)
    throw new Error('公开正文暂不可用')
  return { url, title: '恒星的演化', content: '这篇文章介绍恒星从形成到超新星的演化过程。' }
},
      tagger: /** Choose fixture tags from collected article text rather than the URL alone.
 * @param {import('../src/shared.js').TagInput} input Classification input assembled by the organizer.
 * @returns {Promise<string[]>} Astronomy tags for the fetched body, otherwise the initial reading tag.
 */
async input => input.content.includes('超新星')
  ? ['天文学']
  : ['待阅读'],
    })
    await writeFile(join(root, 'inbox.md'), '以后读：https://example.org/stars')
    /** Initial link identity retained across the failed collection and later retry.
 * @type {import('../src/shared.js').NoteRecord[]} */
    const [link] = (await store.snapshot()).records
    expect((await store.organize()).failed).toBe(1)
    available = true
    expect((await store.organize()).organized).toBe(1)
    /** Retried link record checked for regenerated astronomy tags and retained public text.
 * @type {import('../src/shared.js').NoteRecord} */
    const result = (await store.snapshot()).records.find(/** Find the same link identity after the collection retry.
 * @param {import('../src/shared.js').NoteRecord} record Public record from the retry snapshot.
 * @returns {boolean} Whether this record matches the original link UUID.
 */
      record => record.id === link.id,
    )
    expect(result.tags).toEqual(['天文学'])
    expect(result.collectionStatus).toBe('saved')
    expect(result.collectedContent).toBe('这篇文章介绍恒星从形成到超新星的演化过程。')
  })

test('跨本地午夜修订不改变首次收录日期，次日新增记录归入新的一天', /** Verify revisions across local midnight retain the original date while new records use the next date.
 * @returns {Promise<void>} Resolves after checking both archive dates and the retained creation timestamp.
 */
  async () => {
    vi.stubEnv('TZ', 'Asia/Shanghai')
    /** Isolated content root used to exercise first-seen dates across local midnight.
 * @type {{ root: string; store: import('../src/workspace.js').Workspace; }} */
    const { root } = await workspace()
    /** Deterministic clock advanced across Shanghai midnight without changing the original record creation time.
 * @type {Date} */
    let clock = dayjs('2026-11-08T15:59:00Z').toDate()
    /** Workspace using the mutable fixture clock and stable topic tags for date placement.
 * @type {import('../src/workspace.js').Workspace} */
    const store = new Workspace(root, {
      now: /** Expose the fixture clock that advances across Shanghai midnight.
 * @returns {Date} Current deterministic test instant.
 */
() => clock,
      tagger: /** Return stable topic tags while testing midnight archive placement.
 * @returns {Promise<string[]>} Fixed Chinese topic tag independent of source revision.
 */
async () => ['生活记录'],
    })
    /** Inbox entry containing a pre-midnight record revised after midnight.
 * @type {string} */
    const path = join(root, 'inbox.md')
    await writeFile(path, '午夜之前的记录')
    /** Pre-midnight record whose creation timestamp and archive date must remain unchanged.
 * @type {import('../src/shared.js').NoteRecord[]} */
    const [old] = (await store.snapshot()).records
    await store.organize()
    clock = dayjs('2026-11-08T16:01:00Z').toDate()
    /** Edited pre-midnight Markdown retaining its identity marker before a next-day note is appended.
 * @type {string} */
    const updated = (await readFile(path, 'utf8')).replace('午夜之前的记录', '午夜之前的记录，之后补充')
    await writeFile(path, `${updated}\n---\n次日新记录`)
    await store.organize()
    expect(await readFile(join(root, 'archive/notes/2026/11/08.md'), 'utf8')).toContain('午夜之前的记录，之后补充')
    expect(await readFile(join(root, 'archive/notes/2026/11/09.md'), 'utf8')).toContain('次日新记录')
    /** Final snapshot compared against the retained first-seen timestamp and both calendar dates.
 * @type {import('../src/shared.js').WorkspaceSnapshot} */
    const snapshot = await store.snapshot()
    expect(snapshot.records.find(/** Locate the pre-midnight record when checking its retained calendar date.
 * @param {import('../src/shared.js').NoteRecord} record Public record after the midnight edit.
 * @returns {boolean} Whether the record has the original UUID.
 */
      record => record.id === old.id,
    )?.date).toBe('2026-11-08')
    expect(snapshot.records.find(/** Locate the pre-midnight record when checking its retained creation timestamp.
 * @param {import('../src/shared.js').NoteRecord} record Public record after the midnight edit.
 * @returns {boolean} Whether the record has the original UUID.
 */
      record => record.id === old.id,
    )?.createdAt).toBe(old.createdAt)
    expect(snapshot.records.find(/** Locate the newly added post-midnight source record.
 * @param {import('../src/shared.js').NoteRecord} record Public record after both records have been organized.
 * @returns {boolean} Whether its source content is the next-day fixture.
 */
      record => record.content === '次日新记录',
    )?.date).toBe('2026-11-09')
  })

test('模型请求期间的源修改不会被过时整理结果覆盖', /** Verify source edits made during model requests cannot be overwritten by stale organize results.
 * @returns {Promise<void>} Resolves after confirming the newer source has no stale tags or archive.
 */
  async () => {
  /** Isolated content root for the source-change-during-classification regression.
 * @type {{ root: string; store: import('../src/workspace.js').Workspace; }} */
    const { root } = await workspace()
    /** Workspace whose classifier edits the source before returning an obsolete classification result.
 * @type {import('../src/workspace.js').Workspace} */
    const store = new Workspace(root, {
      tagger: /** Modify the source while classification is in flight, then return an obsolete fixture result.
 * @returns {Promise<string[]>} Tags belonging to the revision that was replaced during the request.
 */
async () => {
  /** Inbox path rewritten while the model request is still in flight.
 * @type {string} */
  const path = join(root, 'inbox.md')
  await writeFile(path, (await readFile(path, 'utf8')).replace('整理前正文', '整理期间的新正文'))
  return ['生活记录']
},
    })
    await writeFile(join(root, 'inbox.md'), '整理前正文')
    /** Organize outcome expected to reject the stale classification rather than archive newer text.
 * @type {import('../src/shared.js').OrganizeReport} */
    const report = await store.organize()
    expect(report.failed).toBe(1)
    expect(report.organized).toBe(0)
    /** Latest source revision checked for untouched tags and no stale archive after the conflict.
 * @type {import('../src/shared.js').NoteRecord[]} */
    const [latest] = (await store.snapshot()).records
    expect(latest.content).toBe('整理期间的新正文')
    expect(latest.archivePath).toBeNull()
    expect(latest.tags).toEqual([])
  })

test('不同来源的同名文章归档冲突时保留来源，不覆盖已归档文章', /** Verify same-named standalone articles cannot overwrite each other’s archives.
 * @returns {Promise<void>} Resolves after confirming one archive survives and both sources remain intact.
 */
  async () => {
  /** Isolated content root containing same-named articles in different source folders.
 * @type {{ root: string; store: import('../src/workspace.js').Workspace; }} */
    const { root } = await workspace()
    /** Workspace fixture that supplies valid topics so archive-filename ownership is the deciding constraint.
 * @type {import('../src/workspace.js').Workspace} */
    const store = new Workspace(root, {
      tagger: /** Supply classification tags for the archive-filename collision fixture.
 * @returns {Promise<string[]>} Fixed article tags allowing the test to reach archive collision detection.
 */
async () => ['独立文章'],
    })
    await writeFile(join(root, 'articles/inbox/同名.md'), '第一篇独立正文')
    await mkdir(join(root, 'articles/other'), { recursive: true })
    await writeFile(join(root, 'articles/other/同名.md'), '第二篇独立正文')
    /** Organize outcome expected to contain one successful article and one filename conflict.
 * @type {import('../src/shared.js').OrganizeReport} */
    const report = await store.organize()
    expect(report.organized).toBe(1)
    expect(report.failed).toBe(1)
    /** Both public article records inspected to identify the archived owner and rejected contender.
 * @type {import('../src/shared.js').NoteRecord[]} */
    const records = (await store.snapshot()).records
    /** Successful article whose generated archive must not be overwritten by a same-named source.
 * @type {import('../src/shared.js').NoteRecord} */
    const archived = records.find(/** Locate the article whose standalone archive was written successfully.
 * @param {import('../src/shared.js').NoteRecord} record Public article record from the collision fixture.
 * @returns {boolean} Whether organization completed successfully.
 */
      record => record.status === 'organized',
    )
    /** Conflicting article whose source must remain intact despite archive rejection.
 * @type {import('../src/shared.js').NoteRecord} */
    const conflict = records.find(/** Locate the article rejected because its standalone archive filename collided.
 * @param {import('../src/shared.js').NoteRecord} record Public article record from the collision fixture.
 * @returns {boolean} Whether organization recorded an error.
 */
      record => record.status === 'error',
    )
    /** Generated archive text checked to include only its owning article’s source content.
 * @type {string} */
    const output = await readFile(join(root, archived.archivePath), 'utf8')
    expect(output).toContain(archived.content)
    expect(output).not.toContain(conflict.content)
    expect(await readFile(join(root, conflict.source), 'utf8')).toContain(conflict.content)
  })

test('文章改名后保留新文件名更新归档，不为未变化正文重新调用模型', /** Verify article renames migrate generated archives without another model request for unchanged text.
 * @returns {Promise<void>} Resolves after checking the new archive, obsolete-path removal, and model request count.
 */
  async () => {
  /** Isolated content root used to rename a standalone article after its first successful organization.
 * @type {{ root: string; store: import('../src/workspace.js').Workspace; }} */
    const { root } = await workspace()
    /** Classification-call counter proving unchanged renamed article content is not charged twice.
 * @type {number} */
    let requests = 0
    /** Workspace with a fixed archive month and a counted article classifier.
 * @type {import('../src/workspace.js').Workspace} */
    const store = new Workspace(root, {
      now: /** Fix the first-seen date for deterministic article archive paths.
 * @returns {Date} Deterministic instant corresponding to the expected archive month.
 */
() => dayjs('2026-11-08T08:00:00Z').toDate(),
      tagger: /** Count classification requests while returning stable article topics.
 * @returns {Promise<string[]>} Fixed article tags; the counter exposes unnecessary reclassification.
 */
async () => {
  requests++
  return ['文章记录']
},
    })
    await writeFile(join(root, 'articles/inbox/原文件名.md'), '正文保持不变')
    await store.organize()
    await rename(join(root, 'articles/inbox/原文件名.md'), join(root, 'articles/inbox/新文件名.md'))
    expect((await store.organize()).organized).toBe(1)
    expect(await readFile(join(root, 'archive/articles/2026/11/新文件名.md'), 'utf8')).toContain('正文保持不变')
    await expect(readFile(join(root, 'archive/articles/2026/11/原文件名.md'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    expect(requests).toBe(1)
  })

test('中断留下的过期无主锁不会永久阻塞工作区', /** Verify an abandoned stale lock is recovered instead of permanently blocking snapshots.
 * @returns {Promise<void>} Resolves after reading source content through the recovered write lock.
 */
  async () => {
  /** Isolated filesystem and workspace pair used to recover an abandoned write lock.
 * @type {{ root: string; store: import('../src/workspace.js').Workspace; }} */
    const { root, store } = await workspace()
    /** Stale write-lock directory left behind as if a previous process had been interrupted.
 * @type {string} */
    const abandoned = join(root, '.lazynote/write.lock')
    await mkdir(abandoned)
    /** Old filesystem timestamp making the abandoned lock eligible for normal stale-lock recovery.
 * @type {Date} */
    const past = dayjs().subtract(30, 'second').toDate()
    await utimes(abandoned, past, past)
    await writeFile(join(root, 'inbox.md'), '恢复后能正常读取')
    expect((await store.snapshot()).records.map(/** Read public source content to confirm stale-lock recovery succeeded.
 * @param {import('../src/shared.js').NoteRecord} record Public record returned after recovery.
 * @returns {string} Marker-free source Markdown.
 */
      record => record.content,
    )).toEqual(['恢复后能正常读取'])
  })

test('首次收录与源文件修订保留 Markdown 缩进、首尾空白和原文历史', /** Verify source indentation, trailing whitespace, and both immutable revision files survive edits.
 * @returns {Promise<void>} Resolves after comparing original and revised Markdown with retained history.
 */
  async () => {
  /** Isolated filesystem and workspace pair preserving exact article Markdown and revision history.
 * @type {{ root: string; store: import('../src/workspace.js').Workspace; }} */
    const { root, store } = await workspace()
    /** Original indented Markdown including trailing spaces and blank lines that must survive indexing.
 * @type {"    const x = 1;\n\n末行保留两个空格  \n\n"} */
    const original = '    const x = 1;\n\n末行保留两个空格  \n\n'
    /** Article source path whose exact formatting and marker-preserving edits are inspected.
 * @type {string} */
    const path = join(root, 'articles/inbox/缩进代码.md')
    await writeFile(path, original)
    /** Indexed standalone article linking source text to its immutable history directory.
 * @type {import('../src/shared.js').NoteRecord} */
    const article = (await store.snapshot()).records.find(/** Locate the standalone article whose exact Markdown formatting is under test.
 * @param {import('../src/shared.js').NoteRecord} record Public record in the initial snapshot.
 * @returns {boolean} Whether the source is classified as an article.
 */
      record => record.kind === 'article',
    )
    expect(article.content).toBe(original)
    expect(await readFile(path, 'utf8')).toContain(original)
    /** History filenames after first indexing, used to verify the exact retained original bytes.
 * @type {string[]} */
    const versions = await readdir(join(root, '.lazynote/history', article.id))
    expect(await readFile(join(root, '.lazynote/history', article.id, versions[0]), 'utf8')).toBe(original)
    /** Revised Markdown with different code and trailing whitespace preserved as a second immutable revision.
 * @type {"    const x = 2;\n\n新末行也保留两个空格  \n"} */
    const edited = '    const x = 2;\n\n新末行也保留两个空格  \n'
    await writeFile(path, (await readFile(path, 'utf8')).replace(original, edited))
    /** Updated public record checked for its retained identity and exact revised source text.
 * @type {import('../src/shared.js').NoteRecord[]} */
    const [updated] = (await store.snapshot()).records
    expect(updated.id).toBe(article.id)
    expect(updated.content).toBe(edited)
    /** Both immutable history contents compared against the untrimmed original and revised Markdown.
 * @type {string[]} */
    const history = await Promise.all((await readdir(join(root, '.lazynote/history', article.id)))
      .map(/** Read one content-addressed Markdown revision from the article’s history directory.
 * @param {string} version History filename returned by the filesystem.
 * @returns {Promise<string>} Exact UTF-8 Markdown stored for that revision.
 */
        version => readFile(join(root, '.lazynote/history', article.id, version), 'utf8'),
      ))
    expect(history).toEqual(expect.arrayContaining([original, edited]))
  })

test('日期按指定时区格式化，非法显式日期不进入归档日期', /**
 * Preserve calendar validation and timezone behavior during the date-library migration.
 * @returns {Promise<void>} Completes the isolated date checks.
 */ async () => {
    expect(localDate(dayjs('2026-11-08T16:01:00Z').toDate(), 'Asia/Shanghai')).toBe('2026-11-09')
    /** Isolated filesystem and workspace pair used to reject an impossible task deadline.
 * @type {{root: string; store: Workspace}} */
    const { root, store } = await workspace()
    await writeFile(join(root, 'tasks.md'), '- [ ] 无效截止日期 due: 2026-02-30')
    /** Public task records checked to ensure impossible explicit dates produce no due date.
 * @type {import('../src/shared.js').NoteRecord[]} */
    const records = (await store.snapshot()).records
    expect(records[0].due).toBeNull()
  })
