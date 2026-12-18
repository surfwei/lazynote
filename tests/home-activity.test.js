import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { recentActivity } from '../src/client/stores/home.js'
import { Workspace } from '../src/workspace.js'

test('reading and syncing do not advance the modification date of a new or edited document', /** The operator imports files from different days before opening the workspace.
 * @returns {Promise<void>} Checks original modification dates and independent first-seen time.
 */ async () => {
  /** Temporary authoring tree independent of personal files.
   * @type {string} */
  const root = await mkdtemp(join(tmpdir(), 'lazynote-home-'))
  try {
    /** Discovery time intentionally differs from all source timestamps.
     * @type {Workspace} */
    const store = new Workspace(root, { now: /** Use a later clock than all source files.
     * @returns {Date} Fixed import time.
     */ () => new Date('2026-04-01T00:00:00.000Z') })
    /** Set an explicit editor time, independent of directory scan order and the fixture host clock.
     * @param {string} path Local Markdown path.
     * @param {string} text Original or revised text.
     * @param {string} day Known modification date.
     * @returns {Promise<void>} Saved local revision.
     */
    async function edit(path, text, day) {
      /** Unambiguous instant on the selected day.
       * @type {Date} */
      const time = new Date(`${day}T08:00:00.000Z`)
      await writeFile(join(root, path), text)
      await utimes(join(root, path), time, time)
    }
    /** The home page must keep the import day separate from the editor's timestamp.
     * @param {string} editTime Last modification of the second note.
     * @returns {Promise<void>} Checks both live notes, independent of tied import order.
     */
    async function checkActivity(editTime) {
      /** Both files were first seen in the same snapshot.
       * @type {ReturnType<typeof recentActivity>} */
      const activity = recentActivity((await store.snapshot()).records)
      expect(activity).toHaveLength(2)
      expect(activity).toEqual(expect.arrayContaining([
        expect.objectContaining({
          day: '2026-04-01T00:00:00.000Z',
          record: expect.objectContaining({ kind: 'note', updatedAt: '2026-03-05T08:00:00.000Z', createdAt: '2026-04-01T00:00:00.000Z' }),
        }),
        expect.objectContaining({
          day: '2026-04-01T00:00:00.000Z',
          record: expect.objectContaining({ kind: 'note', source: 'notes/b.md', updatedAt: editTime, createdAt: '2026-04-01T00:00:00.000Z' }),
        }),
      ]))
    }
    await mkdir(join(root, 'notes'))
    await mkdir(join(root, 'drafts'))
    await edit('notes/a.md', '原文', '2026-03-05')
    await edit('drafts/ignored.md', '不收录', '2026-03-11')
    await edit('notes/b.md', '原文 B', '2026-03-02')
    await checkActivity('2026-03-02T08:00:00.000Z')
    await store.syncDocuments()
    await edit('notes/b.md', '修改正文 B', '2026-03-10')
    await checkActivity('2026-03-10T08:00:00.000Z')
    await store.syncDocuments()
    await checkActivity('2026-03-10T08:00:00.000Z')
  }
  finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('manual edits to monthly notes surface immediately and survive archive without changing their date or path', /** The reader should not require a sync to show an edit.
 * @returns {Promise<void>} Checks live and indexed modification dates.
 */ async () => {
  /** Isolated authoring tree, unrelated to any real workspace.
   * @type {string} */
  const root = await mkdtemp(join(tmpdir(), 'lazynote-home-note-'))
  try {
    /** Move a root note to its monthly directory before editing externally.
     * @type {Workspace} */
    const store = new Workspace(root)
    await store.initialize()
    await writeFile(join(root, 'notes/entry.md'), '初稿正文')
    await store.archive()
    /** The first archive date must remain independent of the later edit.
     * @type {import('../src/shared.js').NoteRecord} */
    const [original] = (await store.snapshot()).records
    expect(original.source).toMatch(/^notes\/\d{4}\/\d{2}\/entry\.md$/)
    /** Edit only the original prose, retaining ownership and metadata.
     * @type {string} */
    const path = join(root, original.source)
    await writeFile(path, (await readFile(path, 'utf8')).replace('初稿正文', '修改正文'))
    /** Set a fixed filesystem instant independently of the scan clock.
     * @type {Date} */
    const modified = new Date('2027-05-02T09:00:00.000Z')
    await utimes(path, modified, modified)
    /** Archive location and time are immutable, unlike the latest edit.
     * @type {Partial<import('../src/shared.js').NoteRecord>} */
    const expected = { id: original.id, source: original.source, archivePath: null, date: original.date, updatedAt: '2027-05-02T09:00:00.000Z', content: expect.stringContaining('修改正文') }
    expect((await store.snapshot()).records).toMatchObject([expected])
    await store.archive()
    expect((await store.snapshot()).records).toMatchObject([expected])
  }
  finally {
    await rm(root, { recursive: true, force: true })
  }
})
