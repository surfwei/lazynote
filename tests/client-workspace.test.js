import { createPinia, setActivePinia } from 'pinia'
import { expect, test } from 'vite-plus/test'
import { useWorkspace } from '../src/client/stores/workspace.js'

/** Build a public record with explicit task or article differences.
 * @param {string} id Stable fixture identity.
 * @param {Partial<import('../src/shared.js').NoteRecord>} values Scenario-specific source fields.
 * @returns {import('../src/shared.js').NoteRecord} Complete readonly record.
 */
function record(id, values) {
  return {
    id,
    kind: 'task',
    title: '发布应用',
    content: '- [ ] 发布应用',
    source: 'todos.md',
    revision: id,
    sourceAvailable: true,
    createdAt: '2026-11-10T08:00:00Z',
    updatedAt: '2026-11-10T08:00:00Z',
    date: '2026-11-10',
    tags: ['工作'],
    tagStatus: 'tagged',
    tagError: null,
    archiveStatus: 'pending',
    archiveError: null,
    archivePath: null,
    url: null,
    collectedTitle: null,
    collectedContent: null,
    collectionStatus: 'none',
    collectionError: null,
    done: false,
    due: '2026-11-12',
    ...values,
  }
}

/** Start each scenario with independent category-local memory and public snapshot data.
 * @returns {ReturnType<typeof useWorkspace>} User-facing workspace state.
 */
function workspace() {
  setActivePinia(createPinia())
  /** Independent Pinia state for this scenario.
   * @type {ReturnType<typeof useWorkspace>}
   */
  const store = useWorkspace()
  store.snapshot = {
    records: [
      record('open', {}),
      record('done', {
        done: true,
        completedAt: '2026-11-12T08:00:00Z',
        tags: ['工作', '完成专用'],
      }),
      record('untagged', { tags: [] }),
      record('personal', {
        tags: ['生活'],
      }),
      record('blog', {
        kind: 'article',
        tags: ['博客专用', '工作'],
      }),
      record('link', {
        kind: 'link',
        tags: ['收藏专用'],
      }),
    ],
    sources: [],
    tags: ['博客专用', '工作', '完成专用', '收藏专用', '生活'],
    timeZone: 'Asia/Shanghai',
    modelConfigured: false,
  }
  return store
}

/** Read stable identities from public results.
 * @param {import('../src/shared.js').NoteRecord} item Public result record.
 * @returns {string} Stable fixture identity.
 */
function recordId(item) {
  return item.id
}

test('task tags combine with completion, date and search and clear without hiding untagged tasks', /** Exercise user filters against real derived results.
 * @returns {void}
 */ () => {
  /** State controlled through the same filters used by the list.
   * @type {ReturnType<typeof useWorkspace>}
   */
    const store = workspace()
    store.query = '发布'
    store.dateStart = '2026-11-12'
    store.dateEnd = '2026-11-12'
    store.applyTag('工作')
    expect(store.filtered.map(recordId)).toEqual(['open'])
    store.taskFilter = 'done'
    expect(store.filtered.map(recordId)).toEqual(['done'])
    store.query = '不存在'
    expect(store.filtered).toEqual([])
    store.clearFilters()
    expect(store.tag).toBe('')
    expect(store.taskFilter).toBe('done')
    expect(store.filtered.map(recordId)).toEqual(['done'])
    store.taskFilter = 'open'
    expect(store.filtered.map(recordId)).toEqual(['open', 'untagged', 'personal'])
  })

test('tag choices stay category-local while category switches and reader selection preserve filters', /** Follow list, reader and category transitions through shared store state.
 * @returns {void}
 */ () => {
  /** State shared by the routed list and reader.
   * @type {ReturnType<typeof useWorkspace>}
   */
    const store = workspace()
    expect(store.tags).toEqual(['工作', '生活', '完成专用'])
    store.applyTag('工作')
    store.taskFilter = 'all'
    store.selectedId = 'done'
    expect(store.selected?.id).toBe('done')
    store.selectedId = ''
    expect(store.tag).toBe('工作')
    expect(store.filtered.map(recordId)).toEqual(['done', 'open'])
    store.nav = 'article'
    expect(store.tags).toEqual(['博客专用', '工作'])
    expect(store.tag).toBe('')
    store.applyTag('博客专用')
    store.nav = 'task'
    expect(store.tag).toBe('工作')
    store.nav = 'link'
    expect(store.tags).toEqual(['收藏专用'])
    store.selectedId = 'done'
    store.nav = store.selected.kind
    store.applyTag('完成专用')
    expect(store.selected).toBeUndefined()
    expect(store.nav).toBe('task')
    expect(store.filtered.map(recordId)).toEqual(['done'])
  })

test('pagination cuts across task groups without reordering or losing records', /** Exercise the semantic group boundary rather than sorting pages independently.
 * @returns {void}
 */ () => {
  /** Group ordering differs from source order and includes a split heading.
   * @type {ReturnType<typeof useWorkspace>}
   */
    const store = workspace()
    store.snapshot.records = []
    for (/** Position within the unscheduled group.
   * @type {number}
   */ let index = 0; index < 24; index++)
      store.snapshot.records.push(record(`unscheduled-${index}`, { due: null }))
    for (/** Position within the upcoming group.
   * @type {number}
   */ let index = 0; index < 3; index++)
      store.snapshot.records.push(record(`future-${index}`, { due: '9999-01-01' }))
    for (/** Position within the overdue group.
   * @type {number}
   */ let index = 0; index < 23; index++)
      store.snapshot.records.push(record(`overdue-${index}`, { due: '2000-01-01' }))
    expect(store.pageCount).toBe(3)
    expect(store.pagedGroups.map(/** Read visible headings in user-facing order.
   * @param {import('../src/client/types.js').RecordGroup} group Visible group.
   * @returns {string} Heading label.
   */ group => group.name,
    )).toEqual(['已逾期', '接下来'])
    expect(store.pagedGroups[0].records.map(recordId)).toEqual(
      Array.from({ length: 23 }, /** Enumerate the expected overdue identities.
     * @param {unknown} _ Unused array slot.
     * @param {number} index Stable fixture position.
     * @returns {string} Expected identity.
     */ (_, index) => `overdue-${index}`),
    )
    expect(store.pagedGroups[1].records.map(recordId)).toEqual(['future-0'])
    store.page = 2
    expect(store.pagedGroups[0].records.map(recordId)).toEqual(['future-1', 'future-2'])
    expect(store.pagedGroups[1].records[0].id).toBe('unscheduled-0')
    expect(store.pagedGroups[1].records.at(-1).id).toBe('unscheduled-21')
    store.page = 3
    expect(store.pagedGroups[0].records.map(recordId)).toEqual(['unscheduled-22', 'unscheduled-23'])
  })

test('category pages survive reader and category switches, reset on filters and clamp on refresh', /** Exercise retained context and shrinking results through public state.
 * @returns {void}
 */ () => {
  /** Three independent category result sets with more than two pages each.
   * @type {ReturnType<typeof useWorkspace>}
   */
    const store = workspace()
    store.snapshot.records = []
    for (/** Stable identity shared across independent categories.
   * @type {number}
   */ let index = 0; index < 50; index++) {
      for (/** Each category has enough records to retain a different page.
     * @type {import('../src/client/types.js').Navigation}
     */ const kind of ['task', 'link', 'article']) {
        store.snapshot.records.push(record(`${kind}-${index}`, {
          kind,
          title: index < 25
            ? '匹配'
            : '其他',
          content: '',
          tags: index < 25
            ? ['工作']
            : ['生活'],
        }))
      }
    }
    store.page = 3
    store.selectedId = 'task-49'
    expect(store.selected.id).toBe('task-49')
    store.selectedId = ''
    expect(store.page).toBe(3)
    store.nav = 'link'
    expect(store.page).toBe(1)
    store.page = 2
    store.nav = 'article'
    store.page = 3
    store.nav = 'task'
    expect(store.page).toBe(3)
    store.query = '匹配'
    expect(store.page).toBe(1)
    expect(store.pageCount).toBe(2)
    store.page = 2
    store.applyTag('工作')
    expect(store.page).toBe(1)
    store.nav = 'article'
    expect(store.page).toBe(3)
    store.blogFilter = 'draft'
    expect(store.page).toBe(1)
    store.nav = 'link'
    expect(store.page).toBe(2)
    store.resourceFilter = 'unknown'
    expect(store.page).toBe(1)
    store.page = 3
    store.snapshot.records = [
      record('remaining', { kind: 'link' }),
    ]
    expect(store.pageCount).toBe(1)
    expect(store.page).toBe(1)
    expect(store.pagedGroups[0].records.map(recordId)).toEqual(['remaining'])
    store.query = '没有此内容'
    expect(store.pagedGroups).toEqual([])
    expect(store.page).toBe(1)
  })
