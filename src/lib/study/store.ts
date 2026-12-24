import { cancelAiTask, dismissAiTask, getAiTasks } from '../aiTaskQueue'
import { notifyDataEdit } from '../dataRevisions'
import { isRecord } from '../localStore'
import { createMistStore } from '../mistStore'
import { nextTimestamp, validTimestamp } from '../vault/metadata'
import { STORY_KINDS } from './study'
import type { StoryKind, Study, StudyPoint } from './types'

export interface StudyEntry {
  study: Study
  beforeTidy?: Study
  /** Missing on trees saved before it was recorded; see `studyRevision`. */
  updatedAt?: number
}

const isPage = (value: unknown): boolean => typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const isString = (value: unknown): value is string => typeof value === 'string'
const isList = (value: unknown, check: (item: unknown) => boolean): boolean => Array.isArray(value) && value.every(check)

function isPoint(value: unknown): value is StudyPoint {
  return isRecord(value) && isString(value.id) && isString(value.text)
    && (value.page === null || isPage(value.page)) && isList(value.children, isPoint)
    && (value.q === undefined || isString(value.q))
    && (value.otherQuestions === undefined || isList(value.otherQuestions, isString))
    && (value.otherPages === undefined || isList(value.otherPages, isPage))
}

function isStudy(value: unknown): value is Study {
  if (!isRecord(value) || !isString(value.createdAt) || !isString(value.thesis)
    || !isRecord(value.tree) || !Array.isArray(value.nodes) || !value.nodes.length) return false
  const tree = value.tree
  const ids = new Set<string>()
  for (const node of value.nodes) {
    if (!isRecord(node) || !isString(node.id) || !/^n[\w-]+$/.test(node.id) || ids.has(node.id)
      || !STORY_KINDS.includes(node.kind as StoryKind) || !isString(node.label) || !isString(node.summary)
      || !isList(node.pages, isPage) || !isList(tree[node.id], isPoint)) return false
    ids.add(node.id)
  }
  return Object.keys(tree).length === ids.size
    && isList(value.edges, edge => isRecord(edge) && isString(edge.from) && ids.has(edge.from)
      && isString(edge.to) && ids.has(edge.to) && isString(edge.label))
    && isList(value.questions, question => isRecord(question) && isString(question.id) && isString(question.nodeId)
      && ids.has(question.nodeId) && isString(question.text) && isString(question.askedAt)
      && (question.selection === undefined || isString(question.selection)))
    && isList(value.followUps, isString)
}

export type StudyEntries = Record<string, StudyEntry>

export function parseEntries(raw: unknown): StudyEntries {
  if (!isRecord(raw)) return {}
  return Object.fromEntries(Object.entries(raw).flatMap(([fileId, entry]) => {
    if (!isRecord(entry) || !isStudy(entry.study)) return []
    const beforeTidy = isStudy(entry.beforeTidy) && entry.beforeTidy.createdAt === entry.study.createdAt ? entry.beforeTidy : undefined
    return [[fileId, { study: entry.study, beforeTidy,
      ...(validTimestamp(entry.updatedAt, Infinity) && { updatedAt: entry.updatedAt }) }]]
  }))
}

export function studyRevision({ study, updatedAt }: StudyEntry): number {
  return updatedAt ?? (Date.parse(study.questions.at(-1)?.askedAt ?? study.createdAt) || 0)
}

// Trees cannot be combined, so keep the one that has answered more questions.
function mergeEntries(stored: StudyEntries, legacy: StudyEntries): StudyEntries {
  const next = { ...stored }
  for (const [fileId, old] of Object.entries(legacy)) {
    const current = entryOf(stored, fileId)
    if (!current || old.study.questions.length > current.study.questions.length) next[fileId] = old
  }
  return next
}

export const studyStore = createMistStore<StudyEntries>('tc-note:studies', parseEntries, mergeEntries)

function entryOf(entries: StudyEntries, fileId: string): StudyEntry | undefined {
  return Object.hasOwn(entries, fileId) ? entries[fileId] : undefined
}

export function getStudyEntry(fileId: string): StudyEntry | undefined {
  return entryOf(studyStore.get(), fileId)
}

export function useStudyEntry(fileId: string): StudyEntry | undefined {
  return entryOf(studyStore.use(), fileId)
}

export function useStudy(fileId: string): Study | undefined {
  return useStudyEntry(fileId)?.study
}

export async function updateStudyEntry(fileId: string, update: (current: StudyEntry | undefined) => StudyEntry | undefined): Promise<void> {
  let edited = false
  await studyStore.update(entries => {
    const current = entryOf(entries, fileId)
    const next = update(current)
    if (next === current) return entries
    edited = true
    if (next) return { ...entries, [fileId]: { ...next, updatedAt: nextTimestamp(current ? studyRevision(current) : 0) } }
    const updated = { ...entries }
    delete updated[fileId]
    return updated
  })
  if (edited) notifyDataEdit()
}

export function undoTidy(fileId: string): Promise<void> {
  return updateStudyEntry(fileId, current => current?.beforeTidy ? { study: current.beforeTidy } : current)
}

export const studyTaskPrefix = (fileId: string) => `study:${JSON.stringify(fileId)}:`

export function deleteStudy(fileId: string): Promise<void> {
  const prefix = studyTaskPrefix(fileId)
  for (const task of getAiTasks()) {
    if (!task.dedupeKey?.startsWith(prefix)) continue
    if (task.status === 'failed' || task.status === 'complete' || task.status === 'cancelled') dismissAiTask(task.id)
    else cancelAiTask(task.id)
  }
  return updateStudyEntry(fileId, () => undefined)
}
