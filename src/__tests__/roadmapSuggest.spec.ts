import { describe, it, expect } from 'vitest'
import { parseRoadmap } from '../types/roadmap'
import { planRows, planTasks, setSelected, type PlanRow } from '../types/roadmapPlan'
import {
  acceptEffort,
  acceptSplit,
  applySuggestions,
  parseSuggestions,
  rejectSplit,
  setEffort,
  suggestItems,
} from '../types/roadmapSuggest'
import { createEmptyTask, type Task } from '../types/task'

const ROADMAP = `## v1
**Scope**
- Small
- Big one
  - with a note
**Done when**
- checked
## v2
**Scope**
- Next
`
const phases = parseRoadmap(ROADMAP)
const split = [
  { title: 'First half', effort_hours: 2 },
  { title: 'Second half', effort_hours: 2.5 },
]

describe('parseSuggestions', () => {
  it('reads estimates in hours as minutes, rounded to a quarter hour, and splits for those over 3 hours', () => {
    const raw = { items: [{ index: 0, effort_hours: 1.1 }, { index: 1, effort_hours: 5, split }] }
    expect(parseSuggestions(raw, 2)).toEqual([
      { index: 0, effortMinutes: 60, split: null },
      { index: 1, effortMinutes: 300, split: [{ title: 'First half', effortMinutes: 120 }, { title: 'Second half', effortMinutes: 150 }] },
    ])
  })

  it('reads the answer as text, with or without a code block, or as a bare list', () => {
    const items = [{ index: 0, effort_hours: 2 }]
    const expected = [{ index: 0, effortMinutes: 120, split: null }]
    expect(parseSuggestions(JSON.stringify({ items }), 1)).toEqual(expected)
    expect(parseSuggestions('```json\n' + JSON.stringify({ items }) + '\n```', 1)).toEqual(expected)
    expect(parseSuggestions(items, 1)).toEqual(expected)
    expect(parseSuggestions({ items: [{ index: 0, effort_hours: '2' }] }, 1)).toEqual(expected)
  })

  it.each([
    ['text that is not JSON', 'Sure! Here are the estimates: ...'],
    ['JSON without items', { estimates: [] }],
    ['nothing', undefined],
    ['null', null],
  ])('gives nothing for %s', (_, raw) => {
    expect(parseSuggestions(raw, 3)).toEqual([])
  })

  it('drops each malformed item and keeps the rest', () => {
    const raw = {
      items: [
        'not an object',
        { index: 0, effort_hours: 0 },
        { index: 1, effort_hours: -2 },
        { index: 2, effort_hours: 'lots' },
        { index: 3 },
        { index: 1.5, effort_hours: 1 },
        { index: 9, effort_hours: 1 }, // past the items sent
        { index: -1, effort_hours: 1 },
        { index: 4, effort_hours: Infinity },
        { index: 5, effort_hours: 2 },
        { index: 5, effort_hours: 8 }, // answered already
      ],
    }
    expect(parseSuggestions(raw, 6)).toEqual([{ index: 5, effortMinutes: 120, split: null }])
  })

  it('keeps an estimate between 15 minutes and the most a task can take', () => {
    expect(parseSuggestions({ items: [{ index: 0, effort_hours: 0.01 }, { index: 1, effort_hours: 5000 }] }, 2)).toEqual([
      { index: 0, effortMinutes: 15, split: null },
      { index: 1, effortMinutes: 60_000, split: null },
    ])
  })

  it('drops a split for an estimate of 3 hours or less, or one that is malformed, keeping the estimate', () => {
    const items = [
      { index: 0, effort_hours: 3, split },
      { index: 1, effort_hours: 6, split: [split[0]] }, // one piece is no split
      { index: 2, effort_hours: 6, split: [...split, { title: '', effort_hours: 1 }] },
      { index: 3, effort_hours: 6, split: [...split, { title: 'No estimate' }] },
      { index: 4, effort_hours: 6, split: Array.from({ length: 9 }, (_, i) => ({ title: `p${i}`, effort_hours: 1 })) },
      { index: 5, effort_hours: 6, split: 'two parts' },
      { index: 6, effort_hours: 6, split: [...split, { title: 'x'.repeat(201), effort_hours: 1 }] },
    ]
    expect(parseSuggestions({ items }, 7).map((s) => [s.effortMinutes, s.split])).toEqual([
      [180, null],
      [360, null],
      [360, null],
      [360, null],
      [360, null],
      [360, null],
      [360, null],
    ])
  })

  it('never adds rows: an answer can only fill in the items sent', () => {
    const rows = planRows(phases, [])
    const { keys } = suggestItems(rows)
    const answer = parseSuggestions({ items: [{ index: 0, effort_hours: 1 }, { index: 3, effort_hours: 1 }, { index: 7, effort_hours: 1 }] }, keys.length)
    const after = applySuggestions(rows, keys, answer)
    expect(after.map((r) => r.key)).toEqual(rows.map((r) => r.key))
  })
})

describe('suggestItems', () => {
  it('sends only the titles and descriptions of scope rows that would be created', () => {
    const existing: Task = { ...createEmptyTask(), id: 'old', name: 'Next' }
    const rows = planRows(phases, [existing])
    expect(suggestItems(rows)).toEqual({
      keys: ['0.0', '0.1'],
      items: [
        { title: 'Small', description: '' },
        { title: 'Big one', description: '- with a note' },
      ],
    })
  })

  it('cuts a long description', () => {
    const [phase] = parseRoadmap(`## v1\n**Scope**\n- Item\n${Array.from({ length: 300 }, (_, i) => `  - note ${i}`).join('\n')}`)
    const { items } = suggestItems(planRows([phase!], []))
    expect(items[0]!.description.length).toBe(1000)
  })
})

describe('the preview rows', () => {
  const rows = planRows(phases, [])
  const { keys } = suggestItems(rows)
  const answer = parseSuggestions({ items: [{ index: 0, effort_hours: 1 }, { index: 1, effort_hours: 5, split }] }, keys.length)
  const suggested = applySuggestions(rows, keys, answer)
  const row = (all: PlanRow[], key: string) => all.find((r) => r.key === key)!

  it('marks suggested estimates and offers splits', () => {
    expect(row(suggested, '0.0')).toMatchObject({ effortMinutes: 60, effortSuggested: true, split: null })
    expect(row(suggested, '0.1')).toMatchObject({ effortMinutes: 300, effortSuggested: true })
    expect(row(suggested, '0.1').split).toHaveLength(2)
    // The gate keeps its own estimate, and the unanswered row stays unestimated
    expect(row(suggested, '0.gate')).toMatchObject({ effortMinutes: 30, effortSuggested: false })
    expect(row(suggested, '1.0')).toMatchObject({ effortMinutes: null, effortSuggested: false })
  })

  it("doesn't replace an estimate the user gave while waiting", () => {
    const typed = setEffort(rows, '0.0', 45)
    expect(row(applySuggestions(typed, keys, answer), '0.0')).toMatchObject({ effortMinutes: 45, effortSuggested: false })
  })

  it('makes an estimate the user’s once accepted or changed', () => {
    expect(row(acceptEffort(suggested, '0.0'), '0.0')).toMatchObject({ effortMinutes: 60, effortSuggested: false })
    expect(row(setEffort(suggested, '0.0', 90), '0.0')).toMatchObject({ effortMinutes: 90, effortSuggested: false })
    expect(row(setEffort(suggested, '0.0', null), '0.0')).toMatchObject({ effortMinutes: null, effortSuggested: false })
  })

  it('drops a rejected split, keeping the row', () => {
    const rejected = rejectSplit(suggested, '0.1')
    expect(row(rejected, '0.1')).toMatchObject({ title: 'Big one', effortMinutes: 300, split: null })
  })

  it('puts an accepted split in place of its row, in the same phase, saying what it is part of', () => {
    const accepted = acceptSplit(suggested, '0.1')
    expect(accepted.map((r) => r.key)).toEqual(['0.0', '0.1/0', '0.1/1', '0.gate', '1.0'])
    expect(row(accepted, '0.1/0')).toEqual({
      key: '0.1/0',
      phase: 0,
      kind: 'scope',
      title: 'First half',
      description: 'Part of: Big one\n\n- with a note',
      effortMinutes: 120,
      effortSuggested: true,
      split: null,
      selected: true,
      duplicateOf: null,
    })
  })

  it('gives the pieces the relations the row had', () => {
    let n = 0
    const tasks = planTasks(phases, acceptSplit(suggested, '0.1'), {}, () => `id${++n}`)
    const gate = tasks.find((t) => t.name === 'v1: done when')!
    const ids = (names: string[]) => names.map((name) => tasks.find((t) => t.name === name)!.id)
    expect(gate.relations).toEqual(ids(['v1 · Small', 'v1 · First half', 'v1 · Second half']).map((taskId) => ({ taskId, type: 'blocked_by' })))
    expect(tasks.find((t) => t.name === 'v2 · Next')!.relations).toEqual([{ taskId: gate.id, type: 'blocked_by' }])
  })

  it('keeps an unticked row’s pieces unticked', () => {
    const accepted = acceptSplit(setSelected(suggested, ['0.1'], false), '0.1')
    expect(accepted.filter((r) => r.key.startsWith('0.1/')).map((r) => r.selected)).toEqual([false, false])
  })

  it("marks a piece named like one of the project's tasks as a duplicate", () => {
    const accepted = acceptSplit(suggested, '0.1', [{ ...createEmptyTask(), id: 'old', name: 'v1 · first HALF' }])
    expect(row(accepted, '0.1/0')).toMatchObject({ duplicateOf: 'old', selected: false })
    expect(row(accepted, '0.1/1')).toMatchObject({ duplicateOf: null, selected: true })
  })

  it('leaves rows without a split alone', () => {
    expect(acceptSplit(suggested, '0.0')).toEqual(suggested)
  })
})
