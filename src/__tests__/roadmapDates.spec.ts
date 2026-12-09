import { describe, it, expect } from 'vitest'
import { parseRoadmap } from '../types/roadmap'
import { spreadDates, type PhaseMode } from '../types/roadmapDates'
import { planRows, planTasks, setPhaseSelected, setSelected, type PlanRow } from '../types/roadmapPlan'
import { setEffort } from '../types/roadmapSuggest'
import { DEFAULT_SETTINGS } from '../types/settings'

const capacity = DEFAULT_SETTINGS.capacityMinutes // 8 h Monday to Friday, none at the weekend
const MONDAY = '2026-12-07'
const FRIDAY_WEEK_2 = '2026-12-18' // ten working days from MONDAY, both included

const phases = parseRoadmap(`## v1
**Scope**
- A
- B
**Done when**
- checked
## v2
**Scope**
- C
**Done when**
- checked
## v3
**Scope**
- D
`)

// v1 has 600 minutes (A 450, B unestimated so 120, its gate 30) and v2 400 (C 370, its gate 30):
// six working days and four. v3 is unticked unless a test ticks it.
function rows(): PlanRow[] {
  let all = planRows(phases, [])
  all = setEffort(all, '0.0', 450)
  all = setEffort(all, '1.0', 370)
  return setPhaseSelected(all, 2, false)
}

const spread = (
  all: PlanRow[] = rows(),
  modes: Record<number, PhaseMode> = {},
  today = MONDAY,
  deliveryDate: string | null = FRIDAY_WEEK_2,
  days = capacity,
) => spreadDates({ rows: all, modes, today, deliveryDate, capacity: days })

const ok = (result: ReturnType<typeof spread>) => {
  if (!result.ok) throw new Error(result.message)
  return result
}

describe('spreadDates', () => {
  it('gives each phase a share of the working days in proportion to its effort, in order', () => {
    const result = ok(spread())
    expect(result.phases).toEqual([
      { phase: 0, start: '2026-12-07', end: '2026-12-14', minutes: 600 },
      { phase: 1, start: '2026-12-15', end: '2026-12-18', minutes: 400 },
    ])
    expect(result.dates['0.gate']).toEqual({ dueDate: '2026-12-14' })
    expect(result.dates['1.gate']).toEqual({ dueDate: '2026-12-18' })
  })

  it('in parallel, gives every task its phase, finishing the working day before the gate', () => {
    const { dates } = ok(spread())
    // Friday the 11th is the working day before Monday the 14th
    expect(dates['0.0']).toEqual({ startDate: '2026-12-07', dueDate: '2026-12-11' })
    expect(dates['0.1']).toEqual({ startDate: '2026-12-07', dueDate: '2026-12-11' })
    expect(dates['1.0']).toEqual({ startDate: '2026-12-15', dueDate: '2026-12-17' })
  })

  it('in sequence, splits the phase among its tasks in order, in proportion to their effort', () => {
    const { dates } = ok(spread(rows(), { 0: 'sequential' }))
    // A's 450 minutes and B's 120 share the five days before the gate: four and one
    expect(dates['0.0']).toEqual({ startDate: '2026-12-07', dueDate: '2026-12-10' })
    expect(dates['0.1']).toEqual({ startDate: '2026-12-11', dueDate: '2026-12-11' })
    expect(dates['0.gate']).toEqual({ dueDate: '2026-12-14' })
    // The other phase stays parallel
    expect(dates['1.0']).toEqual({ startDate: '2026-12-15', dueDate: '2026-12-17' })
  })

  it('works out again after an edit, a tick or a mode change', () => {
    const before = ok(spread())
    // Equal effort: five days each
    const edited = ok(spread(setEffort(rows(), '1.0', 570)))
    expect(edited.phases.map((p) => [p.start, p.end])).toEqual([
      ['2026-12-07', '2026-12-11'],
      ['2026-12-14', '2026-12-18'],
    ])
    expect(ok(spread(setSelected(rows(), ['0.0'], false))).phases).not.toEqual(before.phases)
    expect(ok(spread(rows(), { 0: 'sequential' })).dates).not.toEqual(before.dates)
  })

  it('leaves unticked rows and duplicates out of the dates and the effort', () => {
    const unticked = ok(spread(setSelected(rows(), ['0.0'], false)))
    expect(unticked.dates).not.toHaveProperty('0.0')
    expect(unticked.totalMinutes).toBe(550)
    expect(unticked.dates).not.toHaveProperty('2.0') // v3 is unticked
    const duplicate = planRows(phases, [{ id: 'old', name: 'A', description: '', dueDate: null, relations: [], priority: 'medium', completed: false }])
    expect(ok(spread(duplicate)).dates).not.toHaveProperty('0.0')
  })

  it('skips a phase with nothing ticked', () => {
    const result = ok(spread(setPhaseSelected(rows(), 0, false)))
    expect(result.phases).toEqual([{ phase: 1, start: '2026-12-07', end: '2026-12-18', minutes: 400 }])
  })

  it('runs work in a phase without a gate, or with its gate unticked, to the end of its window', () => {
    const withV3 = setPhaseSelected(rows(), 2, true)
    expect(ok(spread(withV3)).dates['2.0']!.dueDate).toBe('2026-12-18')
    const noGate = ok(spread(setSelected(rows(), ['1.gate'], false)))
    expect(noGate.dates['1.0']!.dueDate).toBe('2026-12-18')
  })

  it('starts on the next working day when today is a day off', () => {
    const result = ok(spread(rows(), {}, '2026-12-12')) // a Saturday
    expect(result.phases[0]!.start).toBe('2026-12-14')
    expect(result.workingDays).toBe(5)
  })

  it('puts everything on the one day when the delivery date is today', () => {
    const { dates } = ok(spread(rows(), {}, MONDAY, MONDAY))
    expect(new Set(Object.values(dates).flatMap((d) => [d.startDate, d.dueDate]).filter(Boolean))).toEqual(new Set([MONDAY]))
  })

  it('uses calendar days when the window has no working day', () => {
    const none = { mon: 0, tue: 0, wed: 0, thu: 0, fri: 0, sat: 0, sun: 0 }
    const result = ok(spread(rows(), {}, MONDAY, '2026-12-08', none))
    expect(result.phases.map((p) => [p.start, p.end])).toEqual([
      ['2026-12-07', '2026-12-07'],
      ['2026-12-08', '2026-12-08'],
    ])
    expect(result).toMatchObject({ workingDays: 0, capacityMinutes: 0, overCapacity: true })
  })

  it('refuses without a delivery date, or with one that has passed', () => {
    expect(spread(rows(), {}, MONDAY, null)).toMatchObject({ ok: false, reason: 'no_delivery_date' })
    expect(spread(rows(), {}, MONDAY, '2026-12-06')).toEqual({
      ok: false,
      reason: 'delivery_passed',
      message: "The delivery date (2026-12-06) has passed. Change the project's dates first.",
    })
  })

  it('compares the ticked effort with the capacity in the window, without changing anything', () => {
    // 1,000 minutes against ten 8-hour days
    expect(ok(spread())).toMatchObject({ totalMinutes: 1000, workingDays: 10, capacityMinutes: 4800, overCapacity: false })
    const tight = ok(spread(rows(), {}, MONDAY, '2026-12-08'))
    expect(tight).toMatchObject({ totalMinutes: 1000, workingDays: 2, capacityMinutes: 960, overCapacity: true })
    expect(tight.phases.map((p) => [p.start, p.end])).toEqual([
      ['2026-12-07', '2026-12-07'],
      ['2026-12-08', '2026-12-08'],
    ])
  })

  it('keeps every date in order and inside the window, however tight', () => {
    const many = parseRoadmap(
      Array.from({ length: 6 }, (_, p) => `## v${p + 1}\n**Scope**\n- a${p}\n- b${p}\n- c${p}\n**Done when**\n- ok`).join('\n'),
    )
    for (const delivery of ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-15', '2027-03-01']) {
      for (const mode of ['parallel', 'sequential'] as const) {
        const all = planRows(many, [])
        const modes = Object.fromEntries(many.map((_, p) => [p, mode]))
        const result = ok(spreadDates({ rows: all, modes, today: MONDAY, deliveryDate: delivery, capacity }))
        let n = 0
        const tasks = planTasks(many, all, result.dates, () => `t${++n}`)
        for (const task of tasks) {
          expect(task.dueDate! >= MONDAY && task.dueDate! <= delivery).toBe(true)
          if (task.startDate) expect(task.startDate <= task.dueDate!).toBe(true)
        }
        // Each phase starts on or after the previous gate is due
        result.phases.slice(1).forEach((p, i) => expect(p.start >= result.phases[i]!.end).toBe(true))
        // Each phase's work is due no later than its gate
        many.forEach((_, p) => {
          const gate = result.dates[`${p}.gate`]!.dueDate!
          for (const key of [`${p}.0`, `${p}.1`, `${p}.2`]) expect(result.dates[key]!.dueDate! <= gate).toBe(true)
        })
      }
    }
  })
})
