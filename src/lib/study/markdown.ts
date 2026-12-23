import { pointPages, pointQuestions } from './study'
import type { StoryKind, Study, StudyPoint } from './types'

type MarkdownLabels = {
  kind: (kind: StoryKind) => string
  page: (page: number) => string
}

const escape = (text: string): string =>
  text.replace(/\s+/g, ' ').trim().replace(/[\\`*_{}\[\]()<>#+\-.!|&~$]/g, '\\$&')

export function studyToMarkdown(title: string, study: Study, labels: MarkdownLabels): string {
  const lines = [`# ${escape(title)}`, '', `> ${escape(study.thesis)}`, '']
  const questions = new Map(study.questions.map(question => [question.id, question.text]))
  const citations = (pages: number[]) => pages.length ? ` (${pages.map(page => labels.page(page)).join(', ')})` : ''

  function writePoints(points: StudyPoint[], indent: string): void {
    let previous: string[] = []
    for (const point of points) {
      const ids = pointQuestions(point)
      const prompts = ids.filter(id => !previous.includes(id)).map(id => questions.get(id)).filter((text): text is string => Boolean(text))
      const content = escape(point.text) + citations(pointPages(point))
      if (prompts.length) {
        lines.push(`${indent}- ${prompts.map(prompt => `**${escape(prompt)}**`).join(' / ')}`, `${indent}  ${content}`)
      } else {
        lines.push(`${indent}- ${content}`)
      }
      writePoints(point.children, indent + '  ')
      previous = ids
    }
  }
  for (const node of study.nodes) {
    lines.push(`## ${escape(node.label)} (${escape(labels.kind(node.kind))})`, '')
    if (node.summary || node.pages.length) lines.push(escape(node.summary) + citations(node.pages), '')
    writePoints(study.tree[node.id] || [], '')
    lines.push('')
  }
  return lines.join('\n')
}
