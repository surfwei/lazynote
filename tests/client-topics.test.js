import { expect, test } from 'vitest'
import * as topics from '../src/topics.js'

/** One workspace, newest first; a repeated record and repeated labels must not inflate ranks.
 * @type {import('../src/topics.js').TopicRecord[]} */
const records = [
  { id: 'plan', kind: 'note', category: '开发', tags: ['Vue', 'HTML'] },
  { id: 'guide', kind: 'link', category: '开发', tags: ['CSS', 'CSS', 'CSS'] },
  { id: 'guide', kind: 'link', category: '开发', tags: ['CSS'] },
  { id: 'draft', kind: 'article', category: null, tags: ['Vue', 'HTML'] },
  { id: 'book', kind: 'link', category: '开发', tags: ['Vue'] },
  { id: 'meal', kind: 'note', category: null, tags: ['食谱'] },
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

test('a topic groups exact matches and favors co-occurrence over a shared category', /** The missing category on a draft must not pull in unrelated unclassified material.
 * @returns {void}
 */ () => {
  expect(topics.topicArchive(records, 'Vue')).toEqual({
    groups: [
      { kind: 'article', records: [records[3]] },
      { kind: 'note', records: [records[0]] },
      { kind: 'link', records: [records[4]] },
    ],
    related: ['HTML', 'CSS'],
  })
  expect(topics.topicArchive(records, 'Vu')).toEqual({ groups: [], related: [] })
})

test('the reader ranks shared tags and category by kind without repeating itself or introducing unrelated records', /** The strongest link appears later than a category-only link.
 * @returns {void}
 */ () => {
  /** Repeated tags cannot beat a stronger match that also shares a category.
   * @type {import('../src/topics.js').TopicRecord} */
  const other = { id: 'manual', kind: 'link', category: null, tags: ['Vue', 'Vue'] }
  expect(topics.relatedRecords([other, ...records], { ...records[0] })).toEqual([
    { kind: 'article', records: [records[3]] },
    { kind: 'link', records: [records[4], other, records[1]] },
  ])
  expect(topics.relatedRecords(records, records[5])).toEqual([])
  expect(topics.relatedRecords([records[5]], records[0])).toEqual([])
})

test('topic pagination spans all kinds in reading order and clamps after a refresh', /** No section may restart its own 24-card page.
 * @returns {void}
 */ () => {
  /** 23 blogs leave room for exactly the first note, with another note and a link on the next page.
   * @type {import('../src/topics.js').TopicRecord[]} */
  const blogs = Array.from({ length: 23 }, (_, index) => ({ ...records[3], id: `blog-${index}` }))
  /** Two different notes share the topic.
   * @type {import('../src/topics.js').TopicRecord} */
  const next = { ...records[0], id: 'next' }
  /** Full archive includes every section before the page is selected.
   * @type {ReturnType<typeof topics.topicArchive>} */
  const archive = topics.topicArchive([...blogs, records[0], next, records[4]], 'Vue')
  expect(topics.topicPage(archive.groups, 1).groups).toEqual([
    { kind: 'article', records: blogs },
    { kind: 'note', records: [records[0]] },
  ])
  expect(topics.topicPage(archive.groups, 3)).toEqual({
    page: 2, pageCount: 2, total: 26,
    groups: [{ kind: 'note', records: [next] }, { kind: 'link', records: [records[4]] }],
  })
})
