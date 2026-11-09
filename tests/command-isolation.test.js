import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, test } from 'vite-plus/test'
import { Workspace } from '../src/workspace.js'

/** Run the real command in an isolated process rather than mocking CLI routing.
 * @type {typeof execFile.__promisify__}
 */
const execute = promisify(execFile)

test('归档不依赖模型配置，也不需要先生成标签或抓取收藏正文', /** Exercise local archival with deliberately invalid model settings.
 * @returns {Promise<void>} Completes independent archive and source-preservation checks.
 */ async () => {
  /** Private content root never shared with the user's real notes.
   * @type {string}
   */
    const root = await mkdtemp(join(tmpdir(), 'lazynote-archive-only-'))
    try {
    /** Initialize source directories without providing a classifier or collector.
     * @type {Workspace}
     */
      const workspace = new Workspace(root)
      await workspace.initialize()
      await writeFile(join(root, 'inbox.md'), '## 2026-11-08 本地记录\n\n没有模型也要归档。\n\n---\n\n收藏：https://example.org/article\n\n仅保留链接与备注。')
      await execute(process.execPath, ['src/cli.js', 'archive'], {
        cwd: fileURLToPath(new URL('..', import.meta.url)),
        env: {
          ...process.env,
          LAZYNOTE_ROOT: root,
          OPENAI_API_KEY: 'fixture-not-a-secret',
          OPENAI_MODEL: 'fixture',
          OPENAI_BASE_URL: 'not-a-url',
        },
      })
      expect(await readFile(join(root, 'archive/notes/2026/11/08.md'), 'utf8')).toContain('没有模型也要归档。')
      /** Inspect actual persisted user-facing outcomes, not internal dispatch details.
     * @type {import('../src/shared.js').WorkspaceSnapshot}
     */
      const snapshot = await workspace.snapshot()
      expect(snapshot.records).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: 'link', url: 'https://example.org/article', collectionStatus: 'pending' }),
      ]))
      for (/** Every source must be archived while tagging remains independent and pending.
     * @type {import('../src/shared.js').NoteRecord}
     */ const record of snapshot.records) {
        expect(record.archiveStatus).toBe('archived')
        expect(record.tagStatus).toBe('pending')
        expect(record.tags).toEqual([])
        expect(await readFile(join(root, record.archivePath), 'utf8')).toContain(record.content)
      }
      expect(await readFile(join(root, 'inbox.md'), 'utf8')).toContain('仅保留链接与备注。')
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })
