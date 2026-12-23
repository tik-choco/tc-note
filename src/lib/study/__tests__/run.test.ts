import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetAiTaskQueueForTests, cancelAiTask } from '../../aiTaskQueue'
import { enqueueStudy, retryStudyTask } from '../run'
import { deleteStudy, getStudyEntry, undoTidy, updateStudyEntry } from '../store'

const source = {
  fileId: 'sample', title: 'Paper', language: 'en' as const,
  text: '[Page 1]\nThere is a problem and a method.', failure: 'Could not complete the task',
}
const outline = JSON.stringify({
  thesis: 'A method addresses a problem.',
  nodes: [{ id: 'method', kind: 'method', label: 'Method', pages: [1], points: ['First', 'Second'] }],
})
const answer = (text: string) => JSON.stringify({ nodeId: 'n1', points: [{ text, page: 1 }] })
const texts = () => getStudyEntry(source.fileId)?.study.tree.n1.map(point => point.text)

beforeEach(() => {
  vi.useFakeTimers()
  const values = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  })
})

afterEach(() => {
  deleteStudy(source.fileId)
  __resetAiTaskQueueForTests()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('study jobs', () => {
  it('serializes questions with tidy and keeps post-tidy answers on undo', async () => {
    const send = vi.fn().mockResolvedValueOnce(outline)
    enqueueStudy(send, source, { kind: 'build' })
    await vi.runAllTimersAsync()
    const [first, second] = getStudyEntry(source.fileId)!.study.tree.n1

    let completeTidy!: (reply: string) => void
    send.mockImplementationOnce(() => new Promise<string>(resolve => { completeTidy = resolve }))
      .mockResolvedValueOnce(answer('Third')).mockResolvedValueOnce(answer('Fourth'))
    enqueueStudy(send, source, { kind: 'tidy' })
    enqueueStudy(send, source, { kind: 'ask', question: 'Third?', selection: { text: 'a method', page: 1 } })
    enqueueStudy(send, source, { kind: 'ask', question: 'Fourth?' })
    await vi.advanceTimersByTimeAsync(1)
    expect(send).toHaveBeenCalledTimes(2)
    completeTidy(JSON.stringify({ order: [{ nodeId: 'n1', ids: [second.id, first.id] }] }))
    await vi.runAllTimersAsync()
    expect(send.mock.calls[2][0][1].content).toContain('selected this passage on page 1: "a method"')
    expect(send.mock.calls[3][0][1].content).toContain('Third')
    expect(texts()).toEqual(['Second', 'First', 'Third', 'Fourth'])
    undoTidy(source.fileId)
    expect(texts()).toEqual(['First', 'Second', 'Third', 'Fourth'])
    expect(getStudyEntry(source.fileId)?.study.questions).toHaveLength(2)
  })

  it('applies a reply to the latest stored tree and cannot recreate a deleted study', async () => {
    const send = vi.fn().mockResolvedValueOnce(outline)
    enqueueStudy(send, source, { kind: 'build' })
    await vi.runAllTimersAsync()
    let finish!: (reply: string) => void
    send.mockImplementation(() => new Promise<string>(resolve => { finish = resolve }))
    enqueueStudy(send, source, { kind: 'ask', question: 'Third?' })
    await vi.advanceTimersByTimeAsync(1)
    updateStudyEntry(source.fileId, current => current && {
      study: { ...current.study, tree: { n1: [...current.study.tree.n1, { id: 'external', text: 'External edit', page: null, children: [] }] } },
    })
    finish(answer('Third'))
    await vi.runAllTimersAsync()
    expect(texts()).toEqual(['First', 'Second', 'External edit', 'Third'])

    enqueueStudy(send, source, { kind: 'ask', question: 'Fourth?' })
    await vi.advanceTimersByTimeAsync(1)
    deleteStudy(source.fileId)
    finish(answer('Fourth'))
    await vi.runAllTimersAsync()
    expect(getStudyEntry(source.fileId)).toBeUndefined()
  })

  it('retains failed jobs for retry and never commits a cancelled generation', async () => {
    const fail = vi.fn().mockRejectedValue(new Error('Offline'))
    const task = enqueueStudy(fail, source, { kind: 'build' })
    await vi.runAllTimersAsync()
    const send = vi.fn().mockResolvedValue(outline)
    retryStudyTask(task.id, send, source)
    await vi.runAllTimersAsync()
    expect(texts()).toEqual(['First', 'Second'])

    let finish!: (reply: string) => void
    send.mockImplementation(() => new Promise<string>(resolve => { finish = resolve }))
    const question = enqueueStudy(send, source, { kind: 'ask', question: 'Third?' })
    await vi.advanceTimersByTimeAsync(1)
    cancelAiTask(question.id)
    finish(answer('Third'))
    await vi.runAllTimersAsync()
    expect(texts()).toEqual(['First', 'Second'])
  })
})
