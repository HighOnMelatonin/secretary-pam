import { describe, it, expect } from 'vitest'
import { parseRoadmap } from '../types/roadmap'
import {
  comparableName,
  GATE_EFFORT_MINUTES,
  planRows,
  planSummary,
  planTasks,
  removesBoundary,
  setAllSelected,
  setPhaseSelected,
  setSelected,
  type PlanRow,
} from '../types/roadmapPlan'
import { createEmptyTask, type Task } from '../types/task'

// v1 and v2 have gates, v3 has none, v4 has one again
const ROADMAP = `## v1 — Start
**Scope**
- A1
- A2
**Done when**
- first check
- second check
  - with detail

## v2 — Middle
**Scope**
- B1
**Done when:** third check

## v3 — No gate
**Scope**
- C1

## v4 — End
**Scope**
- D1
**Done when**
- fourth check
`

const phases = parseRoadmap(ROADMAP)
const existing = (id: string, name: string): Task => ({ ...createEmptyTask(), id, name })

const counter = () => {
  let n = 0
  return () => `id${++n}`
}

// Every "A is blocked by B" the tasks record, from either side, by name, as "A < B"
function blockedBy(tasks: Task[], others: Task[] = []): string[] {
  const names = new Map([...tasks, ...others].map((t) => [t.id, t.name]))
  const pairs = tasks.flatMap((t) =>
    t.relations.map((r) =>
      r.type === 'blocked_by' ? `${t.name} < ${names.get(r.taskId)}` : `${names.get(r.taskId)} < ${t.name}`,
    ),
  )
  return pairs.sort()
}

const plan = (rows: PlanRow[], others: Task[] = []) => blockedBy(planTasks(phases, rows, {}, counter()), others)

describe('planRows', () => {
  const rows = planRows(phases, [])

  it('gives each phase its scope rows, then its gate if it has done-when items', () => {
    expect(rows.map((r) => r.key)).toEqual(['0.0', '0.1', '0.gate', '1.0', '1.gate', '2.0', '3.0', '3.gate'])
    expect(rows.every((r) => r.selected && r.duplicateOf === null)).toBe(true)
  })

  it('titles the gate by its phase and lists its done-when items as markdown', () => {
    const gate = rows.find((r) => r.key === '0.gate')!
    expect(gate).toMatchObject({ kind: 'gate', title: 'v1: done when', effortMinutes: GATE_EFFORT_MINUTES })
    expect(gate.description).toBe('- first check\n- second check\n  - with detail')
    expect(rows.find((r) => r.key === '1.gate')!.description).toBe('- third check')
  })

  it('leaves scope rows unestimated', () => {
    expect(rows.filter((r) => r.kind === 'scope').map((r) => r.effortMinutes)).toEqual([null, null, null, null, null])
  })
})

describe('planTasks', () => {
  it('names work after its phase, and creates every ticked row in order', () => {
    const tasks = planTasks(phases, planRows(phases, []), {}, counter())
    expect(tasks.map((t) => t.name)).toEqual([
      'v1 · A1',
      'v1 · A2',
      'v1: done when',
      'v2 · B1',
      'v2: done when',
      'v3 · C1',
      'v4 · D1',
      'v4: done when',
    ])
    expect(tasks.map((t) => t.id)).toEqual(['id1', 'id2', 'id3', 'id4', 'id5', 'id6', 'id7', 'id8'])
    expect(tasks[2]).toMatchObject({ effortMinutes: 30, dueDate: null, completed: false, priority: 'medium' })
    expect(tasks[0]).not.toHaveProperty('effortMinutes')
  })

  it('blocks each gate by its phase, and the next phase by the gate; a phase without a gate waits for the last one', () => {
    expect(plan(planRows(phases, []))).toEqual([
      'v1: done when < v1 · A1',
      'v1: done when < v1 · A2',
      'v2 · B1 < v1: done when',
      'v2: done when < v2 · B1',
      // v3 has no gate, so it and v4 both wait for v2's
      'v3 · C1 < v2: done when',
      'v4 · D1 < v2: done when',
      'v4: done when < v4 · D1',
    ])
  })

  it('never relates scope tasks of the same phase to each other', () => {
    const [a1, a2] = planTasks(phases, planRows(phases, []), {}, counter())
    expect(a1!.relations).toEqual([])
    expect(a2!.relations).toEqual([])
  })

  it('only points a relation at a task created before it', () => {
    const tasks = planTasks(phases, planRows(phases, []), {}, counter())
    tasks.forEach((task, i) => {
      for (const r of task.relations) expect(tasks.findIndex((t) => t.id === r.taskId)).toBeLessThan(i)
    })
  })

  it('takes dates by row key', () => {
    const tasks = planTasks(
      phases,
      planRows(phases, []),
      { '0.0': { startDate: '2026-12-10', dueDate: '2026-12-12' }, '0.gate': { dueDate: '2026-12-13' } },
      counter(),
    )
    expect(tasks[0]).toMatchObject({ startDate: '2026-12-10', dueDate: '2026-12-12' })
    expect(tasks[2]!.dueDate).toBe('2026-12-13')
    expect(tasks[2]).not.toHaveProperty('startDate')
  })

  it('cuts a name made too long by its label, keeping the whole title in the description', () => {
    const long = Array.from({ length: 40 }, (_, i) => `word${i}`).join(' ').slice(0, 199)
    const [phase] = parseRoadmap(`## v1\n**Scope**\n- ${long}`)
    const rows = planRows([phase!], [])
    expect(rows[0]!.title).toBe(long)
    const [task] = planTasks([phase!], rows)
    expect(task!.name.length).toBeLessThanOrEqual(200)
    expect(task!.name.startsWith('v1 · word0')).toBe(true)
    expect(task!.name.endsWith('…')).toBe(true)
    expect(task!.description).toBe(long)
  })
})

describe('selection', () => {
  const rows = planRows(phases, [])

  it('leaves unticked rows out, and an unticked task drops its relations', () => {
    const tasks = planTasks(phases, setSelected(rows, ['0.1'], false), {}, counter())
    expect(tasks.map((t) => t.name)).not.toContain('v1 · A2')
    expect(blockedBy(tasks)).toEqual([
      'v1: done when < v1 · A1',
      'v2 · B1 < v1: done when',
      'v2: done when < v2 · B1',
      'v3 · C1 < v2: done when',
      'v4 · D1 < v2: done when',
      'v4: done when < v4 · D1',
    ])
  })

  it('removes the boundary when a gate is unticked: the next phase waits for nothing from it', () => {
    const unticked = setSelected(rows, ['0.gate'], false)
    expect(removesBoundary(unticked.find((r) => r.key === '0.gate')!)).toBe(true)
    expect(removesBoundary(rows.find((r) => r.key === '0.gate')!)).toBe(false)
    expect(plan(unticked)).toEqual([
      'v2: done when < v2 · B1',
      'v3 · C1 < v2: done when',
      'v4 · D1 < v2: done when',
      'v4: done when < v4 · D1',
    ])
  })

  it('skips a phase with nothing ticked, linking the chain across it', () => {
    const skipped = setPhaseSelected(rows, 1, false)
    expect(plan(skipped)).toEqual([
      'v1: done when < v1 · A1',
      'v1: done when < v1 · A2',
      'v3 · C1 < v1: done when',
      'v4 · D1 < v1: done when',
      'v4: done when < v4 · D1',
    ])
  })

  it('keeps a gate after the previous one when its phase has no work ticked', () => {
    const noWork = setSelected(rows, ['1.0'], false)
    expect(plan(noWork)).toContain('v2: done when < v1: done when')
  })

  it('ticks and unticks whole phases or everything', () => {
    expect(setPhaseSelected(rows, 0, false).filter((r) => !r.selected).map((r) => r.key)).toEqual(['0.0', '0.1', '0.gate'])
    const none = setAllSelected(rows, false)
    expect(none.every((r) => !r.selected)).toBe(true)
    expect(planTasks(phases, none)).toEqual([])
    expect(setAllSelected(none, true)).toEqual(rows)
  })

  it('counts only ticked rows in the summary', () => {
    expect(planSummary(rows)).toEqual({ tasks: 5, gates: 3, duplicates: 0 })
    expect(planSummary(setSelected(rows, ['0.0', '3.gate'], false))).toEqual({ tasks: 4, gates: 2, duplicates: 0 })
  })
})

describe('duplicates', () => {
  const b1 = existing('old-b1', '  b1!! ')
  const gate1 = existing('old-gate', 'V1: Done when')
  const rows = planRows(phases, [b1, gate1, existing('other', 'Something else')])

  it("matches the project's tasks ignoring case, punctuation, spacing and the phase label", () => {
    expect(comparableName('v2 · B1')).toBe('b1')
    expect(comparableName('  b1!! ')).toBe('b1')
    expect(comparableName('Release · Write the  NOTES.')).toBe('write the notes')
    expect(comparableName('v1: done when')).toBe('v1 done when')
    expect(rows.filter((r) => r.duplicateOf).map((r) => [r.key, r.duplicateOf])).toEqual([
      ['0.gate', 'old-gate'],
      ['1.0', 'old-b1'],
    ])
  })

  it('starts duplicates unticked and keeps them so', () => {
    const dupes = rows.filter((r) => r.duplicateOf)
    expect(dupes.every((r) => !r.selected)).toBe(true)
    expect(setAllSelected(rows, true).filter((r) => r.duplicateOf).every((r) => !r.selected)).toBe(true)
    expect(setSelected(rows, ['1.0'], true).find((r) => r.key === '1.0')!.selected).toBe(false)
    expect(planSummary(rows)).toEqual({ tasks: 4, gates: 2, duplicates: 2 })
  })

  it('never creates or changes them, and relates the new tasks to them instead', () => {
    const tasks = planTasks(phases, rows, {}, counter())
    expect(tasks.map((t) => t.name)).toEqual(['v1 · A1', 'v1 · A2', 'v2: done when', 'v3 · C1', 'v4 · D1', 'v4: done when'])
    expect(tasks.some((t) => t.id === 'old-b1' || t.id === 'old-gate')).toBe(false)
    // The duplicate gate stands for v1's gate, and the duplicate B1 for v2's work; the link between
    // the two duplicates would change an existing task, so it's left out
    expect(blockedBy(tasks, [b1, gate1])).toEqual([
      'V1: Done when < v1 · A1',
      'V1: Done when < v1 · A2',
      'v2: done when <   b1!! ',
      'v3 · C1 < v2: done when',
      'v4 · D1 < v2: done when',
      'v4: done when < v4 · D1',
    ])
  })

  it('stores each relation on the new task, pointing at the existing one', () => {
    const tasks = planTasks(phases, rows, {}, counter())
    const a1 = tasks.find((t) => t.name === 'v1 · A1')!
    expect(a1.relations).toEqual([{ taskId: 'old-gate', type: 'blocks' }])
    const gate2 = tasks.find((t) => t.name === 'v2: done when')!
    expect(gate2.relations).toEqual([{ taskId: 'old-b1', type: 'blocked_by' }])
  })

  it('relates a task to an existing one once, even when two rows match it', () => {
    const [phase] = parseRoadmap('## v1\n**Scope**\n- Same\n- same.\n**Done when**\n- ok')
    const tasks = planTasks([phase!], planRows([phase!], [existing('old', 'Same')]), {}, counter())
    expect(tasks.map((t) => [t.name, t.relations])).toEqual([['v1: done when', [{ taskId: 'old', type: 'blocked_by' }]]])
  })
})

// The example in README.md ("Import tasks"), so the docs say what really happens
describe('the README example', () => {
  const example = `## v1 — Core tracking
**Scope**
- Log every expense from the bot
- Monthly summary page
  - totals per category
**Done when**
- A month logged without the spreadsheet
**Out of scope:** shared accounts

## v2 — Budgets
**Scope — limits**
- Monthly budget per category
**Done when:** Two months with no false alarms

## Decisions
- SGD only
`

  it('gives the tasks the README lists', () => {
    const read = parseRoadmap(example)
    const tasks = planTasks(read, planRows(read, []))
    expect(tasks.map((t) => [t.name, t.description])).toEqual([
      ['v1 · Log every expense from the bot', ''],
      ['v1 · Monthly summary page', '- totals per category'],
      ['v1: done when', '- A month logged without the spreadsheet'],
      ['v2 · Monthly budget per category', ''],
      ['v2: done when', '- Two months with no false alarms'],
    ])
  })
})
