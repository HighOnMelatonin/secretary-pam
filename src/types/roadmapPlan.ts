// From a parsed roadmap (roadmap.ts) to the tasks Import tasks creates: one row per task for the
// preview, which the user ticks and edits, then the tasks and their relations for the rows kept.
// Pure functions: nothing here saves anything, and ids come from `newId` so tests can pin them.
//
// Each phase's scope items become tasks, and its done-when items one gate task, "v1: done when",
// which every scope task of the phase blocks and which blocks every scope task of the next phase.
// So a phase's work can't start until the previous phase's criteria are checked. Scope tasks
// within a phase don't block each other. There are no parent tasks for phases: a parent's effort
// and its subtasks' would both count in the forecast.
//
// Tasks already in the project with the same title are duplicates. They're never created or
// changed, but a relation that would have gone to the task they stand for goes to them instead.
// Relations are stored on a new task only, pointing at a task created before it in the same batch
// or one that already exists: D1 checks foreign keys row by row, and an existing task's stored
// relations are left as they are.
import { MAX_DESCRIPTION_LENGTH, MAX_NAME_LENGTH } from './limits'
import type { RoadmapPhase } from './roadmap'
import { createEmptyTask, type Task, type TaskRelation } from './task'

// Gates are a quick check of the done-when list, so they start with half an hour
export const GATE_EFFORT_MINUTES = 30

// Between the phase label and the title, e.g. "v1 · Log every expense". Tags would be tidier, but
// a tag is saved on its own, before the import, and would be left behind if the import failed.
export const PHASE_SEPARATOR = ' · '

export type RowKind = 'scope' | 'gate'

export interface PlanRow {
  key: string // stable for the preview, e.g. "1.2" (phase 1, item 2) or "1.gate"
  phase: number // index into the phases
  kind: RowKind
  title: string // without the phase label
  description: string
  effortMinutes: number | null // null when unestimated
  // The estimate is the LLM's and the user hasn't accepted or changed it (roadmapSuggest.ts)
  effortSuggested: boolean
  split: SplitPiece[] | null // smaller tasks the LLM suggests in place of this one, until accepted or rejected
  selected: boolean // always false for a duplicate
  duplicateOf: string | null // the id of the project's task with the same title
}

export interface SplitPiece {
  title: string
  effortMinutes: number
}

// The title as a task is named, e.g. "v1 · Log every expense". Cut at a word if the label makes it
// too long for a name; the description then starts with the whole title, so nothing is lost.
export function taskName(phase: RoadmapPhase, row: Pick<PlanRow, 'kind' | 'title'>): string {
  if (row.kind === 'gate') return row.title
  const name = `${phase.label}${PHASE_SEPARATOR}${row.title}`
  if (name.length <= MAX_NAME_LENGTH) return name
  const cut = name.slice(0, MAX_NAME_LENGTH - 1)
  const space = cut.lastIndexOf(' ')
  return `${(space > phase.label.length + PHASE_SEPARATOR.length ? cut.slice(0, space) : cut).trimEnd()}…`
}

const gateTitle = (phase: RoadmapPhase) => `${phase.label}: done when`
const gateDescription = (phase: RoadmapPhase) =>
  phase.doneWhen.map((item) => `- ${item.replace(/\n/g, '\n  ')}`).join('\n')

// For finding duplicates: case, punctuation and spacing ignored, and the phase label in front of
// a title too, so "v2 · Export to CSV" matches a task called "Export to CSV" and the other way round
export function comparableName(name: string): string {
  const separator = name.indexOf(PHASE_SEPARATOR.trim())
  const title = separator >= 0 && separator <= 40 ? name.slice(separator + 1) : name
  return title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

// The project's tasks by comparable name, the first of each name
export function existingNames(projectTasks: Task[]): Map<string, string> {
  const existing = new Map<string, string>()
  for (const task of projectTasks) {
    const name = comparableName(task.name)
    if (name !== '' && !existing.has(name)) existing.set(name, task.id)
  }
  return existing
}

// One row per scope item, then the phase's gate if it has done-when items, phase by phase.
// Everything starts ticked except duplicates, which start unticked and stay so.
export function planRows(phases: RoadmapPhase[], projectTasks: Task[]): PlanRow[] {
  const existing = existingNames(projectTasks)
  const rows: PlanRow[] = []
  const add = (row: Omit<PlanRow, 'selected' | 'duplicateOf' | 'effortSuggested' | 'split'>, name: string) => {
    const duplicateOf = existing.get(comparableName(name)) ?? null
    rows.push({ ...row, effortSuggested: false, split: null, selected: duplicateOf === null, duplicateOf })
  }
  phases.forEach((phase, p) => {
    phase.scope.forEach((item, i) => {
      const row = { key: `${p}.${i}`, phase: p, kind: 'scope' as const, ...item, effortMinutes: null }
      add(row, taskName(phase, row))
    })
    if (phase.doneWhen.length) {
      const title = gateTitle(phase)
      add(
        { key: `${p}.gate`, phase: p, kind: 'gate', title, description: gateDescription(phase), effortMinutes: GATE_EFFORT_MINUTES },
        title,
      )
    }
  })
  return rows
}

// Selection. A duplicate can't be ticked: it's never created.

export const canSelect = (row: PlanRow) => row.duplicateOf === null

export function setSelected(rows: PlanRow[], keys: Iterable<string>, selected: boolean): PlanRow[] {
  const chosen = new Set(keys)
  return rows.map((r) => (chosen.has(r.key) && canSelect(r) && r.selected !== selected ? { ...r, selected } : r))
}

export const setPhaseSelected = (rows: PlanRow[], phase: number, selected: boolean) =>
  setSelected(rows, rows.filter((r) => r.phase === phase).map((r) => r.key), selected)

export const setAllSelected = (rows: PlanRow[], selected: boolean) =>
  setSelected(rows, rows.map((r) => r.key), selected)

// Whether a row takes part in the chain of relations: a ticked row is created, and a duplicate
// stands in for the task it matched
const inChain = (row: PlanRow) => row.selected || row.duplicateOf !== null

// A gate that's there but unticked: the next phase is no longer held up by this one, which the
// preview says on its row
export const removesBoundary = (row: PlanRow) => row.kind === 'gate' && !inChain(row)

// The rows to create, then each one's relations, and the tasks they become

interface Link {
  from: PlanRow // blocks
  to: PlanRow // is blocked by `from`
}

// Who blocks whom, phase by phase. `carry` is the gate the next phase's work waits for:
// - a phase with ticked or duplicate rows waits for it, and passes on its own gate (or none, when
//   its gate is unticked, which removes the boundary; or the same one, when it has no gate);
// - a phase with nothing ticked and no duplicates is skipped, so the carry goes on past it.
export function planLinks(rows: PlanRow[]): Link[] {
  const links: Link[] = []
  let carry: PlanRow | null = null
  const phases = [...new Set(rows.map((r) => r.phase))]
  for (const phase of phases) {
    const own = rows.filter((r) => r.phase === phase)
    if (!own.some(inChain)) continue
    const scope = own.filter((r) => r.kind === 'scope' && inChain(r))
    const gate = own.find((r) => r.kind === 'gate')
    if (carry) for (const task of scope) links.push({ from: carry, to: task })
    if (gate && inChain(gate)) {
      for (const task of scope) links.push({ from: task, to: gate })
      // With no work of its own left, the gate still comes after the previous one
      if (scope.length === 0 && carry) links.push({ from: carry, to: gate })
      carry = gate
    } else if (gate) {
      carry = null
    }
  }
  // A link between two duplicates would change an existing task, so it's left out
  return links.filter((l) => l.from.duplicateOf === null || l.to.duplicateOf === null)
}

export interface Dates {
  startDate?: string
  dueDate: string | null
}

// The tasks to create, in row order, each with its relations. A relation is stored on the task
// created later (a gate after its phase's work, the next phase's work after the gate), or on the
// new task when the other is a duplicate. `dates` are by row key, from the date spreading.
export function planTasks(
  phases: RoadmapPhase[],
  rows: PlanRow[],
  dates: Record<string, Dates> = {},
  newId: () => string = () => crypto.randomUUID(),
): Task[] {
  const kept = rows.filter((r) => r.selected && r.duplicateOf === null)
  const ids = new Map(kept.map((r) => [r.key, newId()]))
  const order = new Map(rows.map((r, i) => [r.key, i]))
  const idOf = (row: PlanRow) => row.duplicateOf ?? ids.get(row.key)!
  const relations = new Map<string, TaskRelation[]>(kept.map((r) => [r.key, []]))

  for (const { from, to } of planLinks(rows)) {
    // On the new one of the two, or the later one when both are new
    const onTo = from.duplicateOf !== null || (to.duplicateOf === null && order.get(to.key)! > order.get(from.key)!)
    const [key, relation] = onTo
      ? [to.key, { taskId: idOf(from), type: 'blocked_by' as const }]
      : [from.key, { taskId: idOf(to), type: 'blocks' as const }]
    // Two rows can match the same existing task, and a task can't list another twice
    const list = relations.get(key)!
    if (!list.some((r) => r.taskId === relation.taskId)) list.push(relation)
  }

  return kept.map((row) => {
    const phase = phases[row.phase]!
    const name = taskName(phase, row)
    // A name cut short keeps its whole title at the top of the description
    const full = row.kind === 'scope' && name.endsWith('…') ? row.title : ''
    const description = [full, row.description].filter((d) => d !== '').join('\n\n').slice(0, MAX_DESCRIPTION_LENGTH)
    const date = dates[row.key]
    return {
      ...createEmptyTask(),
      id: ids.get(row.key)!,
      name,
      description,
      dueDate: date?.dueDate ?? null,
      relations: relations.get(row.key)!,
      ...(row.effortMinutes !== null ? { effortMinutes: row.effortMinutes } : {}),
      ...(date?.startDate !== undefined ? { startDate: date.startDate } : {}),
    }
  })
}

// The summary line: ticked work and gates, duplicates skipped
export function planSummary(rows: PlanRow[]) {
  return {
    tasks: rows.filter((r) => r.kind === 'scope' && r.selected).length,
    gates: rows.filter((r) => r.kind === 'gate' && r.selected).length,
    duplicates: rows.filter((r) => r.duplicateOf !== null).length,
  }
}
