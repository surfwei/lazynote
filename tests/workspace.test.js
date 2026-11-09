import { createHash } from 'node:crypto'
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
    /** Model-request count distinguishes collection retries from genuinely changed classification inputs.
     * @type {number} */
    let classifications = 0
    /** Workspace injected with collection and classification fixtures that expose stale-tag reuse.
 * @type {import('../src/workspace.js').Workspace} */
    const store = new Workspace(root, {
      collector: /** Simulate an unavailable article followed by successful public-body collection.
 * @param {string} url Public article URL passed by explicit tagging.
 * @returns {Promise<{ url: string; title: string; content: string; }>} Collected astronomy article once the fixture becomes available.
 * @throws {Error} Rejects while the collection fixture is marked unavailable.
 */
async (url) => {
  if (!available)
    throw new Error('公开正文暂不可用')
  return { url, title: '恒星的演化', content: '这篇文章介绍恒星从形成到超新星的演化过程。' }
},
      tagger: /** Choose fixture tags from collected article text rather than the URL alone.
 * @param {import('../src/shared.js').TagInput} input Classification input assembled by explicit tagging.
 * @returns {Promise<string[]>} Astronomy tags for the fetched body, otherwise the initial reading tag.
 */
async (input) => {
  classifications++
  return input.content.includes('超新星')
    ? ['天文学']
    : ['待阅读']
},
    })
    await writeFile(join(root, 'inbox.md'), '以后读：https://example.org/stars')
    /** Initial link identity retained across the failed collection and later retry.
 * @type {import('../src/shared.js').NoteRecord[]} */
    const [link] = (await store.snapshot()).records
    expect((await store.tag()).failed).toBe(1)
    expect((await store.tag()).failed).toBe(1)
    expect(classifications).toBe(1)
    expect((await store.archive()).processed).toBe(1)
    /** Collection failure and successful URL-only tags remain independently usable by local archival.
     * @type {import('../src/shared.js').NoteRecord[]} */
    const [partiallySaved] = (await store.snapshot()).records
    expect(partiallySaved.tags).toEqual(['待阅读'])
    expect(partiallySaved.tagStatus).toBe('error')
    expect(partiallySaved.archiveStatus).toBe('archived')
    /** Failure notice is frozen until a later explicit archive refresh.
     * @type {string} */
    const partialArchive = await readFile(join(root, partiallySaved.archivePath), 'utf8')
    expect(partialArchive).toContain('正文尚未获取：公开正文暂不可用')
    available = true
    expect((await store.tag()).processed).toBe(1)
    expect(classifications).toBe(2)
    expect(await readFile(join(root, partiallySaved.archivePath), 'utf8')).toBe(partialArchive)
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
    expect(result.archiveStatus).toBe('pending')
    expect((await store.archive()).processed).toBe(1)
    expect(await readFile(join(root, result.archivePath), 'utf8')).toContain('超新星')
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
    await store.archive()
    clock = dayjs('2026-11-08T16:01:00Z').toDate()
    /** Edited pre-midnight Markdown retaining its identity marker before a next-day note is appended.
 * @type {string} */
    const updated = (await readFile(path, 'utf8')).replace('午夜之前的记录', '午夜之前的记录，之后补充')
    await writeFile(path, `${updated}\n---\n次日新记录`)
    await store.archive()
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
 * @param {import('../src/shared.js').NoteRecord} record Public record after both records have been archived.
 * @returns {boolean} Whether its source content is the next-day fixture.
 */
      record => record.content === '次日新记录',
    )?.date).toBe('2026-11-09')
  })

test('模型请求期间的源修改不会被过时标签结果覆盖', /** Verify source edits made during model requests cannot be overwritten by stale classification results.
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
    /** Tagging outcome rejects the stale classification without preventing later local archival.
 * @type {import('../src/shared.js').OperationReport} */
    const report = await store.tag()
    expect(report.failed).toBe(1)
    expect(report.processed).toBe(0)
    /** Latest source revision checked for untouched tags and no stale archive after the conflict.
 * @type {import('../src/shared.js').NoteRecord[]} */
    const [latest] = (await store.snapshot()).records
    expect(latest.content).toBe('整理期间的新正文')
    expect(latest.archivePath).toBeNull()
    expect(latest.tags).toEqual([])
    expect(latest.tagStatus).toBe('pending')
    expect((await store.archive()).processed).toBe(1)
    /** Archived latest revision remains independent of the rejected stale model result.
     * @type {import('../src/shared.js').NoteRecord[]} */
    const [archived] = (await store.snapshot()).records
    expect(archived.tagStatus).toBe('pending')
    expect(archived.archiveStatus).toBe('archived')
    expect(await readFile(join(root, archived.archivePath), 'utf8')).toContain('整理期间的新正文')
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
    expect((await store.tag()).processed).toBe(2)
    /** Archival alone reports the filename conflict after both independent classifications succeed.
 * @type {import('../src/shared.js').OperationReport} */
    const report = await store.archive()
    expect(report.processed).toBe(1)
    expect(report.failed).toBe(1)
    /** Both public article records inspected to identify the archived owner and rejected contender.
 * @type {import('../src/shared.js').NoteRecord[]} */
    const records = (await store.snapshot()).records
    /** Successful article whose generated archive must not be overwritten by a same-named source.
 * @type {import('../src/shared.js').NoteRecord} */
    const archived = records.find(/** Locate the article whose standalone archive was written successfully.
 * @param {import('../src/shared.js').NoteRecord} record Public article record from the collision fixture.
 * @returns {boolean} Whether local archival completed successfully.
 */
      record => record.archiveStatus === 'archived',
    )
    /** Conflicting article whose source must remain intact despite archive rejection.
 * @type {import('../src/shared.js').NoteRecord} */
    const conflict = records.find(/** Locate the article rejected because its standalone archive filename collided.
 * @param {import('../src/shared.js').NoteRecord} record Public article record from the collision fixture.
 * @returns {boolean} Whether local archival recorded an error.
 */
      record => record.archiveStatus === 'error',
    )
    /** Generated archive text checked to include only its owning article’s source content.
 * @type {string} */
    const output = await readFile(join(root, archived.archivePath), 'utf8')
    expect(output).toContain(archived.content)
    expect(output).not.toContain(conflict.content)
    expect(conflict.tagStatus).toBe('tagged')
    expect(conflict.tagError).toBeNull()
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
    await store.tag()
    await store.archive()
    await rename(join(root, 'articles/inbox/原文件名.md'), join(root, 'articles/inbox/新文件名.md'))
    expect((await store.tag()).skipped).toBe(1)
    expect((await store.archive()).processed).toBe(1)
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

test('打标签只更新标签索引，不创建任何归档文件', /** Verify the classification command cannot create archive files even on its first successful pass.
 * @returns {Promise<void>} Resolves after inspecting the public stage states and real archive directory.
 */
  async () => {
    /** Isolated workspace root with no existing generated archive.
     * @type {{root: string; store: Workspace}} */
    const { root } = await workspace()
    /** Explicit classifier used to exercise successful tagging without local archival.
     * @type {Workspace} */
    const store = new Workspace(root, {
      tagger: /** Classify the fixture note without writing any Markdown.
       * @returns {Promise<string[]>} Fixture Chinese topics.
       */
        async () => ['个人记录'],
    })
    await writeFile(join(root, 'inbox.md'), '只给这段文字打标签')
    expect(await store.tag()).toMatchObject({ processed: 1, failed: 0 })
    /** Public record exposes successful classification and still-pending archival independently.
     * @type {import('../src/shared.js').NoteRecord[]} */
    const [record] = (await store.snapshot()).records
    expect(record.tags).toEqual(['个人记录'])
    expect(record.tagStatus).toBe('tagged')
    expect(record.archiveStatus).toBe('pending')
    expect(record.archivePath).toBeNull()
    await expect(readdir(join(root, 'archive'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

test('先归档再打标签不会隐式刷新旧文件，显式归档才写入标签和收藏正文', /** Verify local-first archival never calls external services and later tagging leaves old archive bytes unchanged.
 * @returns {Promise<void>} Resolves after checking archive-first, tag-only, explicit refresh, and independent source freshness.
 */
  async () => {
    vi.stubEnv('OPENAI_API_KEY', '')
    vi.stubEnv('OPENAI_BASE_URL', 'invalid-model-address')
    /** Workspace root isolated from credentials and the real filesystem.
     * @type {{root: string; store: Workspace}} */
    const { root } = await workspace()
    /** Model-call count proves archival does not invoke classification.
     * @type {number} */
    let tagCalls = 0
    /** Collection-call count proves archival does not fetch link bodies.
     * @type {number} */
    let collectionCalls = 0
    /** Workspace integrations are deliberately present so accidental archive service calls are observable.
     * @type {Workspace} */
    const store = new Workspace(root, {
      now: /** Fix the local-first archive month for deterministic path assertions.
       * @returns {Date} Fixture instant away from a calendar boundary.
       */
        () => dayjs('2026-11-08T08:00:00Z').toDate(),
      tagger: /** Count classification requests across local-only and explicit-tag stages.
       * @returns {Promise<string[]>} Stable topics retained across later source edits.
       */
        async () => {
          tagCalls++
          return ['阅读记录']
        },
      collector: /** Count public-body requests only when explicit tagging asks for a link.
       * @param {string} url Fixture public URL.
       * @returns {Promise<import('../src/shared.js').CollectedArticle>} Complete public fixture article.
       */
        async (url) => {
          collectionCalls++
          return { url, title: '公开文章', content: '公开正文已完整保存。' }
        },
    })
    await writeFile(join(root, 'inbox.md'), '## 2026-11-08 普通笔记\n\n第一版。\n---\n收藏：https://example.org/public')
    expect(await store.archive()).toMatchObject({ processed: 2, failed: 0 })
    expect(tagCalls).toBe(0)
    expect(collectionCalls).toBe(0)
    /** First local archive contains no fabricated classification.
     * @type {import('../src/shared.js').NoteRecord[]} */
    const before = (await store.snapshot()).records
    /** Daily note archive compared byte-for-byte before the explicit refresh.
     * @type {import('../src/shared.js').NoteRecord} */
    const note = before.find(/** Select the ordinary note from the note-and-link fixture.
     * @param {import('../src/shared.js').NoteRecord} record Public record after local-only archival.
     * @returns {boolean} Whether this is the non-link note.
     */
      record => record.kind === 'note',
    )
    /** Generated link archive must also remain untouched while public text is collected.
     * @type {import('../src/shared.js').NoteRecord} */
    const link = before.find(/** Select the fixture link whose public body has not yet been collected.
     * @param {import('../src/shared.js').NoteRecord} record Public record after local-only archival.
     * @returns {boolean} Whether this is the link record.
     */
      record => record.kind === 'link',
    )
    /** Exact original note bytes include the explicitly empty YAML tag list.
     * @type {string} */
    const originalNote = await readFile(join(root, note.archivePath), 'utf8')
    /** Exact original link bytes contain only locally available source material.
     * @type {string} */
    const originalLink = await readFile(join(root, link.archivePath), 'utf8')
    expect(originalNote).toContain('tags: []')
    expect(note.tagStatus).toBe('pending')
    expect(note.archiveStatus).toBe('archived')
    expect(await store.tag()).toMatchObject({ processed: 2, failed: 0 })
    expect(tagCalls).toBe(2)
    expect(collectionCalls).toBe(1)
    expect(await readFile(join(root, note.archivePath), 'utf8')).toBe(originalNote)
    expect(await readFile(join(root, link.archivePath), 'utf8')).toBe(originalLink)
    expect((await store.snapshot()).records.every(/** Every changed tag or collection projection needs an explicit local refresh.
     * @param {import('../src/shared.js').NoteRecord} record Public record after tagging only.
     * @returns {boolean} Whether classification is fresh while archival is stale.
     */
      record => record.tagStatus === 'tagged' && record.archiveStatus === 'pending',
    )).toBe(true)
    expect((await store.archive()).processed).toBe(2)
    expect(await readFile(join(root, link.archivePath), 'utf8')).toContain('公开正文已完整保存。')
    expect(await readFile(join(root, note.archivePath), 'utf8')).toContain('阅读记录')
    await writeFile(join(root, 'inbox.md'), (await readFile(join(root, 'inbox.md'), 'utf8')).replace('第一版。', '第二版。'))
    /** Source edits retain successful tags but independently invalidate both stages.
     * @type {import('../src/shared.js').NoteRecord} */
    const edited = (await store.snapshot()).records.find(/** Locate the unchanged identity after a direct source edit.
     * @param {import('../src/shared.js').NoteRecord} record Public record after source synchronization.
     * @returns {boolean} Whether the identity belongs to the note.
     */
      record => record.id === note.id,
    )
    expect(edited.tags).toEqual(['阅读记录'])
    expect(edited.tagStatus).toBe('pending')
    expect(edited.archiveStatus).toBe('pending')
    expect((await store.archive()).processed).toBe(1)
    expect((await store.snapshot()).records.find(/** Inspect the note after archival without reclassification.
     * @param {import('../src/shared.js').NoteRecord} record Public record after the second local archive.
     * @returns {boolean} Whether the identity belongs to the edited note.
     */
      record => record.id === note.id,
    )?.tagStatus).toBe('pending')
    expect(tagCalls).toBe(2)
    expect(collectionCalls).toBe(1)
  })

test('模型失败保留旧标签和旧归档，但不阻止随后归档最新原文', /** Verify a failed tag pass neither overwrites archives nor blocks an independent local archive refresh.
 * @returns {Promise<void>} Resolves after comparing retained bytes, stage errors, and the later successful local archive.
 */
  async () => {
    /** Temporary content root for an outage after a previously successful classification.
     * @type {{root: string; store: Workspace}} */
    const { root } = await workspace()
    /** Fixture switch activates the model outage after initial successful tagging.
     * @type {boolean} */
    let unavailable = false
    /** Workspace retains prior successful tags while exposing the current model failure.
     * @type {Workspace} */
    const store = new Workspace(root, {
      tagger: /** Return stable old tags before rejecting later classification requests.
       * @returns {Promise<string[]>} Last successful Chinese tags.
       */
        async () => {
          if (unavailable)
            throw new Error('模型暂不可用')
          return ['已保存标签']
        },
    })
    await writeFile(join(root, 'inbox.md'), '第一版归档正文')
    await store.tag()
    await store.archive()
    /** Initial archived identity remains stable throughout the simulated outage.
     * @type {import('../src/shared.js').NoteRecord[]} */
    const [original] = (await store.snapshot()).records
    /** Previously generated bytes must survive a failed tag-only command unchanged.
     * @type {string} */
    const archived = await readFile(join(root, original.archivePath), 'utf8')
    await writeFile(join(root, 'inbox.md'), (await readFile(join(root, 'inbox.md'), 'utf8')).replace('第一版', '第二版'))
    unavailable = true
    expect((await store.tag()).failed).toBe(1)
    expect(await readFile(join(root, original.archivePath), 'utf8')).toBe(archived)
    expect((await store.archive()).processed).toBe(1)
    /** Archival succeeded independently while classification still reports its own outage.
     * @type {import('../src/shared.js').NoteRecord[]} */
    const [record] = (await store.snapshot()).records
    expect(record.tagStatus).toBe('error')
    expect(record.tagError).toBe('模型暂不可用')
    expect(record.archiveStatus).toBe('archived')
    expect(record.archiveError).toBeNull()
    expect(record.tags).toEqual(['已保存标签'])
    expect(await readFile(join(root, record.archivePath), 'utf8')).toContain('第二版归档正文')
  })

test('模型请求期间可先归档，随后返回的标签不会偷偷更新刚写入的归档', /** Verify external classification runs outside the write lock and its later commit does not rewrite concurrent local archives.
 * @returns {Promise<void>} Resolves after archival completes inside the classifier and the tag commit preserves those bytes.
 */
  async () => {
    /** Isolated root shared by the tag request and the independent archive operation.
     * @type {{root: string; store: Workspace}} */
    const { root } = await workspace()
    /** Archive bytes captured while classification is still in flight.
     * @type {string} */
    let duringRequest = ''
    /** Workspace classifier crosses the public archive interface while the model request is active.
     * @type {Workspace} */
    const store = new Workspace(root, {
      tagger: /** Archive the source before returning its newly generated tags.
       * @returns {Promise<string[]>} Classification delivered after local archive completion.
       */
        async () => {
          expect((await store.archive()).processed).toBe(1)
          /** Current locally archived record selected while classification remains unresolved.
           * @type {import('../src/shared.js').NoteRecord[]} */
          const [record] = (await store.snapshot()).records
          duringRequest = await readFile(join(root, record.archivePath), 'utf8')
          return ['稍后生成标签']
        },
    })
    await writeFile(join(root, 'inbox.md'), '请求期间允许本地归档')
    expect((await store.tag()).processed).toBe(1)
    /** Final record exposes the later tag result separately from its earlier frozen archive.
     * @type {import('../src/shared.js').NoteRecord[]} */
    const [record] = (await store.snapshot()).records
    expect(record.tagStatus).toBe('tagged')
    expect(record.archiveStatus).toBe('pending')
    expect(await readFile(join(root, record.archivePath), 'utf8')).toBe(duringRequest)
    expect(duringRequest).not.toContain('稍后生成标签')
  })

test('共享日归档刷新其他记录时，不泄漏归档失败记录的新标题、正文和标签', /** Verify shared files render frozen sibling snapshots instead of leaking newer material after a sibling archive failure.
 * @returns {Promise<void>} Resolves after one destination collision and one successful shared-file refresh.
 */
  async () => {
    /** Temporary root with two records initially sharing one explicit archive date.
     * @type {{root: string; store: Workspace}} */
    const { root } = await workspace()
    /** Classifier topics make old-versus-new sibling material observable in YAML.
     * @type {Workspace} */
    const store = new Workspace(root, {
      tagger: /** Assign distinct topics for changed A, original A, and the independent B record.
       * @param {import('../src/shared.js').TagInput} input Current source classification input.
       * @returns {Promise<string[]>} Fixture topics distinguishing frozen and current material.
       */
        async input => input.content.includes('A新正文')
          ? ['不能泄漏的新标签']
          : input.content.includes('A旧正文')
            ? ['冻结旧标签']
            : ['乙记录'],
    })
    await writeFile(join(root, 'inbox.md'), '## 2026-11-08 A旧标题\n\nA旧正文\n---\n## 2026-11-08 B标题\n\nB旧正文')
    await store.tag()
    await store.archive()
    await writeFile(join(root, 'inbox.md'), (await readFile(join(root, 'inbox.md'), 'utf8'))
      .replace('2026-11-08 A旧标题', '2026-11-09 A新标题')
      .replace('A旧正文', 'A新正文')
      .replace('B旧正文', 'B新正文'))
    await store.tag()
    await writeFile(join(root, 'archive/notes/2026/11/09.md'), '用户自己的文件，不得覆盖')
    expect(await store.archive()).toMatchObject({ processed: 1, failed: 1 })
    /** Shared old-date file must keep A's frozen material while incorporating B's explicit refresh.
     * @type {string} */
    const output = await readFile(join(root, 'archive/notes/2026/11/08.md'), 'utf8')
    expect(output).toContain('A旧标题')
    expect(output).toContain('A旧正文')
    expect(output).toContain('冻结旧标签')
    expect(output).toContain('B新正文')
    expect(output).not.toContain('A新标题')
    expect(output).not.toContain('A新正文')
    expect(output).not.toContain('不能泄漏的新标签')
    expect(await readFile(join(root, 'archive/notes/2026/11/09.md'), 'utf8')).toBe('用户自己的文件，不得覆盖')
  })

test('旧版非空索引迁移保留身份、历史和文件字节，并从真实旧归档恢复冻结元数据', /** Verify one-way legacy migration preserves existing bytes and recovers actual archived metadata rather than newer live record values.
 * @returns {Promise<void>} Resolves after migration and a later shared-file refresh retain the legacy snapshot.
 */
  async () => {
    /** Isolated filesystem for a literal version-one index and its existing generated archive.
     * @type {{root: string; store: Workspace}} */
    const { root, store } = await workspace()
    /** Stable historical identity carried into the new index without a destructive reset.
     * @type {string} */
    const id = '11111111-1111-4111-8111-111111111111'
    /** Exact old generated file deliberately differs from the legacy record's newer metadata.
     * @type {string} */
    const oldArchive = `---\nlazynote_generated: true\ndate: 2026-10-30\ntags:\n  - 真实旧标签\n---\n\n## 真实旧标题\n\n<!-- lazynote:${id} -->\n\n归档时的旧正文\n\n<!-- source: 真实旧来源.md -->\n`
    await mkdir(join(root, 'archive/notes/2026/10'), { recursive: true })
    await writeFile(join(root, 'archive/notes/2026/10/30.md'), oldArchive)
    await mkdir(join(root, '.lazynote/history', id), { recursive: true })
    await writeFile(join(root, '.lazynote/history', id, 'retained.md'), '不可丢失的原文历史')
    /** Version-one fixture includes newer unarchived values that must not leak into regenerated old files.
     * @type {import('../src/shared.js').LegacyState} */
    const legacy = {
      version: 1,
      timeZone: 'Asia/Shanghai',
      records: {
        [id]: {
          id,
          kind: 'note',
          title: '未归档新标题',
          content: '未归档新正文',
          source: '未归档新来源.md',
          revision: 'retained-source-revision',
          sourceAvailable: false,
          createdAt: '2026-10-30T02:00:00.000Z',
          updatedAt: '2026-10-31T02:00:00.000Z',
          date: '2026-10-30',
          tags: ['未归档新标签'],
          status: 'pending',
          error: null,
          archivePath: 'archive/notes/2026/10/30.md',
          url: null,
          collectedTitle: null,
          collectedContent: null,
          collectionStatus: 'none',
          collectionError: null,
          done: false,
          due: null,
          hash: 'new-source-digest',
          organizedHash: 'old-source-digest',
          archivedContent: '归档时的旧正文',
        },
      },
    }
    await writeFile(join(root, '.lazynote/state.json'), JSON.stringify(legacy))
    /** First snapshot performs migration but never regenerates the existing archive.
     * @type {import('../src/shared.js').NoteRecord[]} */
    const [migrated] = (await store.snapshot()).records
    expect(migrated.id).toBe(id)
    expect(migrated.createdAt).toBe('2026-10-30T02:00:00.000Z')
    expect(migrated.updatedAt).toBe('2026-10-31T02:00:00.000Z')
    expect(migrated.tags).toEqual(['未归档新标签'])
    expect(migrated.archivePath).toBe('archive/notes/2026/10/30.md')
    expect(migrated).not.toHaveProperty('status')
    expect(migrated).not.toHaveProperty('error')
    expect(await readFile(join(root, 'archive/notes/2026/10/30.md'), 'utf8')).toBe(oldArchive)
    expect(await readFile(join(root, '.lazynote/history', id, 'retained.md'), 'utf8')).toBe('不可丢失的原文历史')
    await writeFile(join(root, 'inbox.md'), '## 2026-10-30 新加入记录\n\n只更新这一条')
    expect(await store.archive()).toMatchObject({ processed: 1, skipped: 1, failed: 0 })
    /** Later shared-file regeneration must still render actual old metadata and source references.
     * @type {string} */
    const refreshed = await readFile(join(root, 'archive/notes/2026/10/30.md'), 'utf8')
    expect(refreshed).toContain('真实旧标题')
    expect(refreshed).toContain('真实旧来源.md')
    expect(refreshed).toContain('真实旧标签')
    expect(refreshed).toContain('归档时的旧正文')
    expect(refreshed).toContain('只更新这一条')
    expect(refreshed).not.toContain('未归档新标题')
    expect(refreshed).not.toContain('未归档新来源')
    expect(refreshed).not.toContain('未归档新标签')
  })

test('归档只检查受影响的目标，不因无关归档被用户改写而失败', /** Verify local archive refreshes neither validate nor rewrite unrelated destinations.
 * @returns {Promise<void>} Resolves after a changed note archives successfully beside an intentionally replaced article archive.
 */
  async () => {
    /** Isolated workspace with one daily note and one standalone article.
     * @type {{root: string; store: Workspace}} */
    const { root, store } = await workspace()
    await writeFile(join(root, 'inbox.md'), '## 2026-11-08 日记录\n\n第一版')
    await writeFile(join(root, 'articles/inbox/无关文章.md'), '---\ndate: 2026-11-08\n---\n\n文章内容')
    expect((await store.archive()).processed).toBe(2)
    await writeFile(join(root, 'archive/articles/2026/11/无关文章.md'), '用户后来写入的独立内容')
    await writeFile(join(root, 'inbox.md'), (await readFile(join(root, 'inbox.md'), 'utf8')).replace('第一版', '第二版'))
    expect(await store.archive()).toMatchObject({ processed: 1, skipped: 1, failed: 0 })
    expect(await readFile(join(root, 'archive/notes/2026/11/08.md'), 'utf8')).toContain('第二版')
    expect(await readFile(join(root, 'archive/articles/2026/11/无关文章.md'), 'utf8')).toBe('用户后来写入的独立内容')
  })

test('旧版共享归档迁移恢复每条记录自己的标签，刷新一条不会遗留已替换的旧标签', /** Verify normal legacy daily files recover per-record topic attribution instead of freezing the whole shared tag union into every sibling.
 * @returns {Promise<void>} Resolves after byte-preserving migration and replacement of one sibling's unique topic.
 */
  async () => {
    /** Isolated filesystem containing a complete two-record legacy daily archive.
     * @type {{root: string; store: Workspace}} */
    const { root } = await workspace()
    /** Counted classifier should run only for a later real source edit, not for migration.
     * @type {number} */
    let classifications = 0
    /** Workspace classifier changes only the edited record's legacy topic.
     * @type {Workspace} */
    const store = new Workspace(root, {
      tagger: /** Classify the edited first record after the unchanged legacy results are reused.
       * @returns {Promise<string[]>} Replacement topic absent from the original archive.
       */
        async () => {
          classifications++
          return ['甲新标签']
        },
    })
    /** Build a literal successful version-one record retaining its exact archived source digest.
     * @param {string} id Stable UUID stored in both source and archive markers.
     * @param {string} content Original dated source Markdown.
     * @param {string[]} tags Topics assigned by the original successful classification.
     * @returns {import('../src/shared.js').LegacyRecord} Complete legacy record whose source and archived revision match.
     */
    function legacyRecord(id, content, tags) {
      /** Actual legacy source digest identifies the successfully classified archived body.
       * @type {string} */
      const digest = createHash('sha256').update(content).digest('hex')
      return {
        id,
        kind: 'note',
        title: content.split('\n')[0].replace(/^## /, ''),
        content,
        source: 'inbox.md',
        revision: 'legacy-file-revision',
        sourceAvailable: true,
        createdAt: '2026-11-08T08:00:00.000Z',
        updatedAt: '2026-11-08T08:00:00.000Z',
        date: '2026-11-08',
        tags,
        status: 'organized',
        error: null,
        archivePath: 'archive/notes/2026/11/08.md',
        url: null,
        collectedTitle: null,
        collectedContent: null,
        collectionStatus: 'none',
        collectionError: null,
        done: false,
        due: null,
        hash: digest,
        organizedHash: digest,
        archivedContent: content,
      }
    }
    /** First legacy record owns only the old first topic, not its sibling's topic.
     * @type {import('../src/shared.js').LegacyRecord} */
    const first = legacyRecord('22222222-2222-4222-8222-222222222222', '## 2026-11-08 甲标题\n\n甲旧正文', ['甲旧标签'])
    /** Unchanged legacy sibling must keep its own original topic after the first record is refreshed.
     * @type {import('../src/shared.js').LegacyRecord} */
    const second = legacyRecord('33333333-3333-4333-8333-333333333333', '## 2026-11-08 乙标题\n\n乙旧正文', ['乙旧标签'])
    /** Original generated daily file stores one combined tag list but individually identifiable bodies.
     * @type {string} */
    const original = `---\nlazynote_generated: true\ndate: 2026-11-08\ntags:\n  - 甲旧标签\n  - 乙旧标签\n---\n\n## ${first.title}\n\n<!-- lazynote:${first.id} -->\n\n${first.content}\n\n<!-- source: inbox.md -->\n\n---\n\n## ${second.title}\n\n<!-- lazynote:${second.id} -->\n\n${second.content}\n\n<!-- source: inbox.md -->\n`
    await mkdir(join(root, 'archive/notes/2026/11'), { recursive: true })
    await writeFile(join(root, 'archive/notes/2026/11/08.md'), original)
    await writeFile(join(root, 'inbox.md'), `${first.content}\n<!-- lazynote:${first.id} -->\n---\n${second.content}\n<!-- lazynote:${second.id} -->`)
    /** Version-one fixture exercises loader migration without accessing private workspace methods.
     * @type {import('../src/shared.js').LegacyState} */
    const legacy = {
      version: 1,
      timeZone: 'Asia/Shanghai',
      records: { [first.id]: first, [second.id]: second },
    }
    await writeFile(join(root, '.lazynote/state.json'), JSON.stringify(legacy))
    expect((await store.snapshot()).records).toHaveLength(2)
    expect(await readFile(join(root, 'archive/notes/2026/11/08.md'), 'utf8')).toBe(original)
    expect(await store.tag()).toMatchObject({ processed: 0, skipped: 2, failed: 0 })
    expect(classifications).toBe(0)
    await writeFile(join(root, 'inbox.md'), (await readFile(join(root, 'inbox.md'), 'utf8')).replace('甲旧正文', '甲新正文'))
    expect((await store.tag()).processed).toBe(1)
    expect(classifications).toBe(1)
    expect(await readFile(join(root, 'archive/notes/2026/11/08.md'), 'utf8')).toBe(original)
    expect(await store.archive()).toMatchObject({ processed: 1, skipped: 1, failed: 0 })
    /** Updated generated metadata must contain only the replacement first topic and the retained sibling topic.
     * @type {string} */
    const refreshed = await readFile(join(root, 'archive/notes/2026/11/08.md'), 'utf8')
    expect(refreshed).toContain('甲新标签')
    expect(refreshed).toContain('乙旧标签')
    expect(refreshed).not.toContain('甲旧标签')
    expect(refreshed).toContain('甲新正文')
    expect(refreshed).toContain('乙旧正文')
  })

test.each(['后条旧正文', '前条旧正文'])('归档写入之间修改%s时逐条检查修订并保留更新', /** Distinguish a stale target from an unrelated edit in the same source file during real archive writes.
 * @param {string} changedBody Source record edited immediately after the first generated archive is written.
 * @returns {Promise<void>} Resolves after verifying conflicts, frozen sibling content, and unchanged current source text.
 */
  async (changedBody) => {
    /** Isolated source and real workspace used for deterministic filesystem interleaving.
     * @type {{ root: string; store: import('../src/workspace.js').Workspace; }} */
    const { root, store } = await workspace()
    await writeFile(join(root, 'inbox.md'), '## 2026-11-08 前条\n\n前条旧正文\n\n---\n\n## 2026-11-08 后条\n\n后条旧正文')
    await store.snapshot()
    /** Actual disk writer retained so the interleaving does not replace archival behavior.
     * @type {import('../src/workspace.js').Workspace['atomic']} */
    const atomic = store.atomic.bind(store)
    /** One edit is scheduled after the first generated file exists, before the next record is processed.
     * @type {boolean} */
    let edited = false
    vi.spyOn(store, 'atomic').mockImplementation(/** Write normally, then simulate a user saving one source record between archive operations.
     * @param {string} path Workspace-relative destination of the actual atomic write.
     * @param {string} text Unmodified bytes supplied by the workspace writer.
     * @returns {Promise<void>} Resolves after the real write and the single deterministic source edit.
     */
      async (path, text) => {
        await atomic(path, text)
        if (path === 'archive/notes/2026/11/08.md' && !edited) {
          edited = true
          await writeFile(join(root, 'inbox.md'), (await readFile(join(root, 'inbox.md'), 'utf8')).replace(changedBody, changedBody.replace('旧', '新')))
        }
      },
    )
    /** Editing the next target must conflict; editing an already archived sibling must not block an unchanged target.
     * @type {boolean} */
    const conflicts = changedBody === '后条旧正文'
    expect(await store.archive()).toMatchObject({
      processed: conflicts ? 1 : 2,
      failed: conflicts ? 1 : 0,
      skipped: 0,
    })
    /** Only explicitly committed record projections may appear in the shared generated file.
     * @type {string} */
    const archived = await readFile(join(root, 'archive/notes/2026/11/08.md'), 'utf8')
    expect(archived).toContain('前条旧正文')
    expect(archived).not.toContain('前条新正文')
    expect(archived).not.toContain('后条新正文')
    if (conflicts)
      expect(archived).not.toContain('后条旧正文')
    else
      expect(archived).toContain('后条旧正文')
    expect(await readFile(join(root, 'inbox.md'), 'utf8')).toContain(changedBody.replace('旧', '新'))
  })
