// Dates for Import tasks: the ticked rows spread from today to the project's delivery date (README,
// "Import tasks"). A pure function of the rows, the phase modes, today and the capacity settings,
// so the preview works it out again after every edit, tick, split or mode change.
//
// Phases follow each other in file order, each taking a share of the window in proportion to the
// effort of its ticked rows. A phase's gate is due on the last day of its window, and the next phase
// starts on or after it. Within a phase, work is either
// - parallel (the default): every task has the whole phase, finishing the working day before the
//   gate, and Suggested decides the order; or
// - sequential: the tasks share the phase one after another in file order, each in proportion to
//   its effort.
// Days are working days (those with capacity in the settings), so nothing starts or falls due on a
// day off; a window with none falls back to calendar days. Nothing is ever dated before today or
// after the delivery date, and no task is due before it starts.
import { DEFAULT_EFFORT_MINUTES } from './priority'
import type { Dates, PlanRow } from './roadmapPlan'
import { capacityOn, daysBetween, type UserSettings } from './settings'
import { addDays } from './upcoming'

export type PhaseMode = 'parallel' | 'sequential'

export interface PhaseWindow {
  phase: number
  start: string
  end: string // the gate's due date, when the phase has a ticked gate
  minutes: number // the effort of its ticked rows
}

export type Spread =
  | { ok: false; reason: 'no_delivery_date' | 'delivery_passed'; message: string }
  | {
      ok: true
      from: string // today
      through: string // the delivery date
      dates: Record<string, Dates> // by row key, for the ticked rows that will be created
      phases: PhaseWindow[]
      totalMinutes: number
      workingDays: number // in the window
      capacityMinutes: number // available in the window, from the settings
      // Ticked effort beyond the capacity in the window; never fixed, only shown
      overCapacity: boolean
    }

// A row's effort for spreading: an unestimated one counts as the default, as Suggested counts it
export const effortOf = (row: PlanRow) => row.effortMinutes ?? DEFAULT_EFFORT_MINUTES

const created = (row: PlanRow) => row.selected && row.duplicateOf === null

// Splits `count` days among weights, in order: part i runs from day start(i) to day end(i), both
// counted from 0. Boundaries are the rounded share of the weight so far, so the parts are in order,
// add up to the whole, and a part too small for a day of its own shares its first day with the
// part before.
function shares(weights: number[], count: number): { first: number; last: number }[] {
  const total = weights.reduce((sum, w) => sum + w, 0)
  let before = 0
  return weights.map((w) => {
    const first = Math.min(count - 1, Math.round((before / total) * count))
    before += w
    const last = Math.max(first, Math.round((before / total) * count) - 1)
    return { first, last }
  })
}

export function spreadDates(input: {
  rows: PlanRow[]
  modes: Record<number, PhaseMode>
  today: string
  deliveryDate: string | null
  capacity: UserSettings['capacityMinutes']
}): Spread {
  const { rows, modes, today, deliveryDate, capacity } = input
  if (deliveryDate === null) {
    return { ok: false, reason: 'no_delivery_date', message: 'Give the project a delivery date first: tasks are spread from today to it.' }
  }
  if (deliveryDate < today) {
    return {
      ok: false,
      reason: 'delivery_passed',
      message: `The delivery date (${deliveryDate}) has passed. Change the project's dates first.`,
    }
  }

  const all = Array.from({ length: daysBetween(today, deliveryDate) + 1 }, (_, i) => addDays(today, i))
  const working = all.filter((day) => capacityOn(capacity, day) > 0)
  const days = working.length > 0 ? working : all
  const capacityMinutes = working.reduce((sum, day) => sum + capacityOn(capacity, day), 0)

  const kept = rows.filter(created)
  const order = [...new Set(kept.map((r) => r.phase))]
  const phaseMinutes = order.map((p) => kept.filter((r) => r.phase === p).reduce((sum, r) => sum + effortOf(r), 0))
  const totalMinutes = phaseMinutes.reduce((sum, m) => sum + m, 0)

  const dates: Record<string, Dates> = {}
  const phases: PhaseWindow[] = []
  shares(phaseMinutes, days.length).forEach(({ first, last }, i) => {
    const phase = order[i]!
    phases.push({ phase, start: days[first]!, end: days[last]!, minutes: phaseMinutes[i]! })
    const own = kept.filter((r) => r.phase === phase)
    const gate = own.find((r) => r.kind === 'gate')
    const work = own.filter((r) => r.kind === 'scope')
    if (gate) dates[gate.key] = { dueDate: days[last]! }
    // The work finishes the day before its gate, unless the phase has only the one day
    const workLast = gate && last > first ? last - 1 : last

    if (modes[phase] === 'sequential') {
      shares(work.map(effortOf), workLast - first + 1).forEach((part, j) => {
        dates[work[j]!.key] = { startDate: days[first + part.first]!, dueDate: days[first + part.last]! }
      })
    } else {
      for (const row of work) dates[row.key] = { startDate: days[first]!, dueDate: days[workLast]! }
    }
  })

  return {
    ok: true,
    from: today,
    through: deliveryDate,
    dates,
    phases,
    totalMinutes,
    workingDays: working.length,
    capacityMinutes,
    overCapacity: totalMinutes > capacityMinutes,
  }
}
