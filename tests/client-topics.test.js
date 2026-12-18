import { expect, test } from 'vitest'
import * as topics from '../src/topics.js'

/** One workspace, newest first; a repeated record and repeated labels must not inflate ranks.
 * @type {import('../src/topics.js').TopicRecord[]} */
const records = [
  { id: 'plan', kind: 'note', tags: ['Vue', 'HTML'] },
  { id: 'guide', kind: 'link', tags: ['CSS', 'CSS', 'CSS'] },
  { id: 'guide', kind: 'link', tags: ['CSS'] },
  { id: 'example', kind: 'note', tags: ['Vue', 'HTML'] },
  { id: 'book', kind: 'link', tags: ['Vue'] },
  { id: 'meal', kind: 'note', tags: ['食谱'] },
]

test('frequent topics count distinct records across kinds and break frequency ties by name', /** A repeated label in a duplicate result still counts once.
 * @returns {void}
 */ () => {
  expect(topics.frequentTopics(records)).toEqual([
    { name: 'Vue', count: 3 },
    { name: 'HTML', count: 2 },
    { name: '食谱', count: 1 },
    { name: 'CSS', count: 1 },
  ])
})

test('a topic groups exact matches and suggests only co-occurring tags', /** Unrelated labels never become suggestions, even if repeated.
 * @returns {void}
 */ () => {
  expect(topics.topicArchive(records, 'Vue')).toEqual({
    groups: [
      { kind: 'note', records: [records[0], records[3]] },
      { kind: 'link', records: [records[4]] },
    ],
    related: ['HTML'],
  })
  expect(topics.topicArchive(records, 'Vu')).toEqual({ groups: [], related: [] })
})

test('the reader ranks distinct shared tags by kind, excluding itself and unrelated records', /** Equal scores preserve input order, not label multiplicity.
 * @returns {void}
 */ () => {
  /** Repeated tags cannot beat a stronger match that shares two topics.
   * @type {import('../src/topics.js').TopicRecord} */
  const other = { id: 'manual', kind: 'link', tags: ['Vue', 'Vue'] }
  /** The best matching bookmark appears last in the snapshot.
   * @type {import('../src/topics.js').TopicRecord} */
  const strong = { id: 'spec', kind: 'link', tags: ['HTML', 'Vue'] }
  expect(topics.relatedRecords([other, ...records, strong], { ...records[0] })).toEqual([
    { kind: 'note', records: [records[3]] },
    { kind: 'link', records: [strong, other, records[4]] },
  ])
  expect(topics.relatedRecords(records, records[5])).toEqual([])
  expect(topics.relatedRecords([records[5]], records[0])).toEqual([])
})

test('topic pagination spans all kinds in reading order and clamps after a refresh', /** No section may restart its own 24-card page.
 * @returns {void}
 */ () => {
  /** 23 notes leave room for exactly one bookmark on the first page.
   * @type {import('../src/topics.js').TopicRecord[]} */
  const notes = Array.from({ length: 23 }, (_, index) => ({ ...records[3], id: `note-${index}` }))
  /** The other bookmarks follow on the next page.
   * @type {import('../src/topics.js').TopicRecord[]} */
  const more = [{ ...records[4], id: 'next' }, { ...records[4], id: 'last' }]
  /** Full archive includes every section before the page is selected.
   * @type {ReturnType<typeof topics.topicArchive>} */
  const archive = topics.topicArchive([...notes, records[4], ...more], 'Vue')
  expect(topics.topicPage(archive.groups, 1).groups).toEqual([
    { kind: 'note', records: notes },
    { kind: 'link', records: [records[4]] },
  ])
  expect(topics.topicPage(archive.groups, 3)).toEqual({
    page: 2, pageCount: 2, total: 26,
    groups: [{ kind: 'link', records: more }],
  })
})
