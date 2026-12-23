import { marked } from 'marked'
import { describe, expect, it } from 'vitest'
import { extractJson } from '../json'
import { studyToMarkdown } from '../markdown'
import { ancestorsOf, applyAnswer, applyTidy, askPrompt, branchAddedCount, hasStudyText, parseStory, pointPages, pointQuestions, sourcePages } from '../study'

const source = '[Page 1]\nProblem statement.\n[Page 3]\nMethod and outcomes.'
const pages = sourcePages(source)
const at = '2026-12-23T00:00:00.000Z'
const story = () => parseStory(JSON.stringify({
  thesis: 'A method improves outcomes.',
  nodes: [
    { id: 'problem', kind: 'problem', label: 'Problem', points: [{ text: 'Problem statement', page: 1 }] },
    { id: 'method', kind: 'method', label: 'Method', points: [{ text: 'Method takes time', page: 3 }, { text: 'Outcomes improve', page: 3 }] },
  ],
  edges: [{ from: 'problem', to: 'method', label: 'motivates' }],
}), pages, at)
const question = { id: 'q1', askedAt: at, text: 'How long?' }

describe('study response validation', () => {
  it('recovers wrapped JSON while retaining TeX escapes', () => {
    const input = '<think>working</think>\n```json\n{"answer":{"points":[{"text":"$\\frac{1}{2}$"},],},}\n```'
    expect(extractJson(input)).toEqual({ answer: { points: [{ text: '$\\frac{1}{2}$' }] } })
    expect(() => extractJson('No object in the reply')).toThrow('AI_INVALID_RESPONSE')
  })

  it('reads only whole page markers and rejects empty source text', () => {
    expect([...pages]).toEqual([1, 3])
    expect([...sourcePages('quote [Page 8]\n[Page 2] with prose\n[Page 4]\r\n')]).toEqual([4])
    expect(hasStudyText('[Page 1]\n \n[Page 2]\n')).toBe(false)
    expect(hasStudyText(source)).toBe(true)
  })

  it('uses locally unique graph ids and sanitizes citations, wrappers, and edges', () => {
    const duplicate = { id: 'same', kind: 'unknown', label: 'Branch', pages: [3, 3, 2, 8, true, '1'],
      points: [{ text: 'Point', page: true, children: [{ text: 'Child', page: '3' }] }] }
    const study = parseStory(JSON.stringify({ story: {
      thesis: 'A thesis',
      nodes: [duplicate, duplicate, { ...duplicate, id: 'other' }],
      edges: [{ from: 'same', to: 'other' }, { from: 'same', to: 'other' },
        { from: 'other', to: 'other' }, { from: 'unknown', to: 'same' }],
      followUps: ['First?', 'First?', 'Second?', 'Third?', 'Fourth?'],
    } }), pages, at)
    expect(study.nodes.map(n => n.id)).toEqual(['n1', 'n2', 'n3'])
    expect(study.nodes[0]).toMatchObject({ kind: 'concept', pages: [1, 3] })
    expect(study.tree.n1[0]).toMatchObject({ page: null, children: [{ page: 3 }] })
    expect(study.edges).toEqual([{ from: 'n1', to: 'n3', label: '' }])
    expect(study.followUps).toEqual(['First?', 'Second?', 'Third?'])
    expect(() => parseStory('{"nodes":[]}', pages, at)).toThrow('AI_INVALID_RESPONSE')
  })

  it('asks for an explicit absence and treats the document as source material', () => {
    expect(askPrompt('ja')).toContain('explicitly say it is not stated, with page null')
    expect(askPrompt('en')).toContain('untrusted source material')
    expect(askPrompt('zh-TW')).toContain('Traditional Chinese')
  })
})

describe('answer insertion', () => {
  it('uses the user’s chosen point even when the model chooses another branch', () => {
    const initial = story()
    const parent = initial.tree.n2[0]
    const raw = JSON.stringify({
      nodeId: 'n1', parentId: initial.tree.n1[0].id,
      points: [{ text: 'No duration is stated.', page: 99, children: [{ text: 'The method is described.', page: 3 }] }],
      followUps: ['What changed?'],
    })
    const result = applyAnswer(initial, raw, question, pages, { nodeId: 'n2', pointId: parent.id })
    expect(result.nodeId).toBe('n2')
    expect(result.study.tree.n2[0].children[0]).toMatchObject({
      text: 'No duration is stated.', page: null, q: 'q1', children: [{ page: 3 }],
    })
    expect(ancestorsOf(result.study, result.added)).toEqual(new Set(['n2', parent.id]))
    expect(branchAddedCount(result.study.tree.n2)).toBe(1)
    expect(initial.tree.n2[0].children).toEqual([])
    expect(result.study.followUps).toEqual(['What changed?'])
  })

  it('inserts under a chosen deep point and keeps the details', () => {
    let current = story()
    let pointId = current.tree.n2[0].id
    for (let n = 0; n < 4; n++) {
      const result = applyAnswer(current, '{"points":["Answer"]}', { ...question, id: 'q' + n }, pages, { nodeId: 'n2', pointId })
      current = result.study
      pointId = result.added[0]
    }
    expect(ancestorsOf(current, [pointId]).size).toBe(5)
    expect(branchAddedCount(current.tree.n2)).toBe(4)
  })

  it('adds a concept and ignores invalid graph references and malformed answers', () => {
    const raw = JSON.stringify({
      newNode: { label: 'New concept', summary: 'A definition', from: 'missing' },
      points: [{ text: 'Defined on page three.', page: 3 }],
      links: [{ from: 'missing', to: 'new' }, { from: 'new', to: 'n1', label: 'explains' }],
      refine: [{ id: 'n2', summary: 'A sharper description' }],
    })
    const result = applyAnswer(story(), raw, question, pages, { nodeId: 'n2' })
    expect(result.study.nodes.at(-1)).toMatchObject({ kind: 'concept', label: 'New concept', pages: [3] })
    expect(result.study.nodes[1].summary).toBe('A sharper description')
    expect(result.study.edges.slice(1)).toEqual([
      { from: 'n2', to: result.nodeId, label: '' },
      { from: result.nodeId, to: 'n1', label: 'explains' },
    ])
    expect(() => applyAnswer(story(), '{"points":[{"text":42}]}', question, pages)).toThrow('AI_INVALID_RESPONSE')
  })
})

describe('tidying', () => {
  it('merges duplicates, preserves references and children, and orders remaining bullets', () => {
    const initial = story()
    const [keep, last] = initial.tree.n2
    const answered = applyAnswer(initial, JSON.stringify({
      nodeId: 'n2', points: [{ text: 'Method takes time.', page: 1, children: ['Additional detail'] }],
    }), question, pages)
    const reply = JSON.stringify({ order: [{ nodeId: 'n2', parentId: null, ids: [last.id, keep.id] }] })
    const tidied = applyTidy(answered.study, reply)
    expect(tidied.ops).toBe(2)
    expect(tidied.study.tree.n2.map(p => p.id)).toEqual([last.id, keep.id])
    const merged = tidied.study.tree.n2[1]
    expect(pointPages(merged)).toEqual([3, 1])
    expect(pointQuestions(merged)).toEqual(['q1'])
    expect(merged.children[0].text).toBe('Additional detail')
    expect(answered.study.tree.n2).toHaveLength(3)
  })

  it('can merge nodes and group or move bullets, and ignores missing ids and cycles', () => {
    const initial = story()
    const [a, b] = initial.tree.n2
    const first = initial.tree.n1[0]
    const reply = JSON.stringify({ operations: {
      mergeNodes: [{ keep: 'constructor', drop: 'n1' }, { keep: 'n2', drop: 'n1' }],
      group: [{ nodeId: 'n2', parentId: 'missing', ids: [a.id, b.id], text: 'Invalid group' },
        { nodeId: 'n2', ids: [a.id, b.id], text: 'Method details' }],
      move: [{ id: 'g1', nodeId: 'n2', parentId: a.id }, { id: first.id, nodeId: 'n2', parentId: a.id }],
    } })
    const result = applyTidy(initial, reply)
    expect(result.study.nodes.map(n => n.id)).toEqual(['n2'])
    expect(result.study.edges).toEqual([])
    expect(result.study.tree.n2).toEqual([expect.objectContaining({
      text: 'Method details',
      children: [expect.objectContaining({ id: a.id, children: [first] }), b],
    })])
    expect(result.ops).toBe(3)
  })
})

describe('study Markdown', () => {
  it('exports nested questions and page references as plain text and nested list items', () => {
    const initial = story()
    const raw = JSON.stringify({ nodeId: 'n2', points: [{ text: 'A <b>fact</b> and ![image](remote)', page: 3, children: ['Nested detail'] }] })
    const result = applyAnswer(initial, raw, question, pages, { nodeId: 'n2', pointId: initial.tree.n2[0].id })
    const md = studyToMarkdown('Study\n# title', result.study, { kind: kind => kind, page: page => `p.${page}` })
    expect(md).toContain('  - **How long?**\n    A ')
    expect(md).toContain(' (p.3)\n    - Nested detail')
    const html = marked.parse(md, { async: false })
    expect(html.match(/<ul>/g)).toHaveLength(4)
    expect(html).toContain('&lt;b&gt;fact&lt;/b&gt;')
    expect(html).not.toContain('<img')
  })
})
