// The LLM's part in Import tasks: an effort estimate for each scope item, and for one over 3 hours
// smaller tasks to split it into. Shared by the Worker, which asks the model and checks what comes
// back (worker/roadmapSuggest.ts), and the preview, which shows each as a suggestion until the user
// accepts or changes it. The LLM never adds, removes or reorders phases or gates: it only sees the
// scope items, and its answer can only fill in an estimate or offer a split for one of them.
import { MAX_EFFORT_MINUTES, MAX_LIST_LENGTH, MAX_NAME_LENGTH, SPLIT_NUDGE_MINUTES } from './limits'
import { comparableName, existingNames, type PlanRow, type SplitPiece } from './roadmapPlan'
import type { Task } from './task'

// What's sent: a scope item's title and description, nothing else from the file
export interface SuggestItem {
  title: string
  description: string
}

export interface Suggestion {
  index: number // into the items sent
  effortMinutes: number
  split: SplitPiece[] | null // only for an estimate over SPLIT_NUDGE_MINUTES
}

// POST /api/roadmap/suggest answers { suggestions, complete }; complete is false when some items
// got no answer (part of the work failed or timed out)
export interface SuggestResponse {
  suggestions: Suggestion[]
  complete: boolean
}

export const MAX_SPLIT_PIECES = 8
// A description longer than this is cut before it's sent: the start says what the item is, and
// the rest would only cost time
export const MAX_SENT_DESCRIPTION = 1_000

// The items as sent, from the scope rows that would be created: duplicates are never created, so
// they need no estimate
export function suggestItems(rows: PlanRow[]): { keys: string[]; items: SuggestItem[] } {
  const sent = rows.filter((r) => r.kind === 'scope' && r.duplicateOf === null).slice(0, MAX_LIST_LENGTH)
  return {
    keys: sent.map((r) => r.key),
    items: sent.map((r) => ({ title: r.title, description: r.description.slice(0, MAX_SENT_DESCRIPTION) })),
  }
}

// Checking the model's answer. Anything malformed is dropped, item by item: a bad split leaves
// the estimate, a bad estimate leaves the item unestimated, and an answer that isn't JSON leaves
// them all. Numbers are rounded to a quarter of an hour.

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function minutesOf(hours: unknown): number | null {
  if (typeof hours === 'string' && hours.trim() !== '') hours = Number(hours)
  if (typeof hours !== 'number' || !Number.isFinite(hours) || hours <= 0) return null
  const minutes = Math.round((hours * 60) / 15) * 15
  return Math.min(MAX_EFFORT_MINUTES, Math.max(15, minutes))
}

// The model's text as JSON: it may come as an object already, or as text wrapped in a code block
function asJson(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw
  const text = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function parseSplit(value: unknown): SplitPiece[] | null {
  if (!Array.isArray(value) || value.length < 2 || value.length > MAX_SPLIT_PIECES) return null
  const pieces: SplitPiece[] = []
  for (const piece of value) {
    if (!isObject(piece) || typeof piece.title !== 'string') return null
    const title = piece.title.trim()
    const effortMinutes = minutesOf(piece.effort_hours)
    if (title === '' || title.length > MAX_NAME_LENGTH || effortMinutes === null) return null
    pieces.push({ title, effortMinutes })
  }
  return pieces
}

// `count` is how many items were sent; an index outside them, or one already answered, is dropped
export function parseSuggestions(raw: unknown, count: number): Suggestion[] {
  const data = asJson(raw)
  const list = Array.isArray(data) ? data : isObject(data) && Array.isArray(data.items) ? data.items : []
  const byIndex = new Map<number, Suggestion>()
  for (const entry of list) {
    if (!isObject(entry)) continue
    const index = entry.index
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= count || byIndex.has(index)) continue
    const effortMinutes = minutesOf(entry.effort_hours)
    if (effortMinutes === null) continue
    const split = effortMinutes > SPLIT_NUDGE_MINUTES ? parseSplit(entry.split) : null
    byIndex.set(index, { index, effortMinutes, split })
  }
  return [...byIndex.values()].sort((a, b) => a.index - b.index)
}

// The preview's rows

// Puts each suggestion on the row it was for (`keys` from suggestItems), unless the user has
// given that row an estimate while waiting
export function applySuggestions(rows: PlanRow[], keys: string[], suggestions: Suggestion[]): PlanRow[] {
  const byKey = new Map(suggestions.map((s) => [keys[s.index], s]))
  return rows.map((row) => {
    const s = byKey.get(row.key)
    if (!s || row.effortMinutes !== null) return row
    return { ...row, effortMinutes: s.effortMinutes, effortSuggested: true, split: s.split }
  })
}

const update = (rows: PlanRow[], key: string, change: (row: PlanRow) => PlanRow) =>
  rows.map((r) => (r.key === key ? change(r) : r))

// Keeping the suggested estimate as it is
export const acceptEffort = (rows: PlanRow[], key: string) => update(rows, key, (r) => ({ ...r, effortSuggested: false }))

// An estimate typed in, or cleared (null): it's the user's now
export const setEffort = (rows: PlanRow[], key: string, effortMinutes: number | null) =>
  update(rows, key, (r) => ({ ...r, effortMinutes, effortSuggested: false }))

export const rejectSplit = (rows: PlanRow[], key: string) => update(rows, key, (r) => ({ ...r, split: null }))

// Replaces the row with its pieces where it was, in the same phase and ticked as it was, so they
// take its place in the chain of relations too. Each piece's description says what it's part of,
// so the original item isn't lost. A piece named like one of the project's tasks is a duplicate,
// as any other row would be.
export function acceptSplit(rows: PlanRow[], key: string, projectTasks: Task[] = []): PlanRow[] {
  const existing = existingNames(projectTasks)
  return rows.flatMap((row) => {
    if (row.key !== key || !row.split) return [row]
    const description = [`Part of: ${row.title}`, row.description].filter((d) => d !== '').join('\n\n')
    return row.split.map((piece, i): PlanRow => {
      const duplicateOf = existing.get(comparableName(piece.title)) ?? null
      return {
        key: `${row.key}/${i}`,
        phase: row.phase,
        kind: 'scope',
        title: piece.title,
        description,
        effortMinutes: piece.effortMinutes,
        effortSuggested: true,
        split: null,
        selected: duplicateOf === null && row.selected,
        duplicateOf,
      }
    })
  })
}
