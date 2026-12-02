// The analytics view (README, "Analytics"): what GET /api/analytics answers (worker/analytics.ts)
// and the /analytics page shows. Three metrics over history (migrations/0013_history.sql), each
// worked out by the same rules as a saved query in analytics/queries.sql: completion rate (query
// 2), deadlines met (query 6) and deadline extensions (query 5). Dates are the user's local dates,
// and weeks start on Monday.
import { addDays } from './upcoming'

// The ranges the page offers, in weeks, and the one it starts with
export const ANALYTICS_WEEKS = [4, 12, 26] as const
export type AnalyticsWeeks = (typeof ANALYTICS_WEEKS)[number]
export const DEFAULT_ANALYTICS_WEEKS: AnalyticsWeeks = 12

// The longest range the Worker answers for, in days: two years, so a request can't ask it to
// lay out thousands of empty weeks
export const MAX_ANALYTICS_DAYS = 731

// What a request asks for: local dates, the browser's IANA time zone (for turning history's UTC
// times into local ones), and optionally one project
export interface AnalyticsQuery {
  from: string
  to: string
  tz: string
  projectId?: string
}

// A project in a per-project table. projectId is null for "(no project)": tasks in none when they
// were counted. name is the project's latest name in history, so a deleted project keeps one.
export interface ProjectRef {
  projectId: string | null
  name: string
  archived: boolean // has the Archive tag now
}

export interface CompletionCounts {
  completed: number // ticked off
  reopened: number // unticked
}

// onTimePercent leaves out items with no date, and is null when nothing had one
export interface DeadlineCounts {
  onTime: number // done on or before the date, in local time
  late: number
  noDate: number
  onTimePercent: number | null
}

export interface ExtensionCounts {
  count: number // dates moved later
  daysAdded: number
  taskCount: number // of which task due dates
  taskDays: number
  deliveryCount: number // of which project delivery dates
  deliveryDays: number
}

export type Weekly<T> = { week: string } & T // week: its Monday

// A completed project judged against the delivery date it had when it was completed
export interface ProjectCompletion extends ProjectRef {
  doneOn: string
  deadline: string | null
  status: 'on time' | 'late' | 'no date'
}

export interface Analytics {
  from: string
  to: string
  timeZone: string
  // The local date of the first change history logged (not counting the baseline), or null if it
  // has logged none yet. Nothing before it can be counted.
  historyStartedOn: string | null
  weeks: string[] // the Monday of every week in the range, oldest first, empty ones included
  // Each table's rows: a task in two projects counts in both, but once in total and weekly
  completion: {
    total: CompletionCounts
    weekly: Weekly<CompletionCounts>[] // one per week in weeks
    byProject: (ProjectRef & CompletionCounts)[] // most completed first
  }
  deadlines: {
    // Project tasks ticked off, against their due dates
    total: DeadlineCounts
    weekly: Weekly<DeadlineCounts>[]
    byProject: (ProjectRef & DeadlineCounts)[] // highest on-time share first
    // Projects completed (their last task ticked off), against their delivery dates
    projects: { total: DeadlineCounts; items: ProjectCompletion[] } // oldest first
  }
  extensions: {
    total: ExtensionCounts
    weekly: Weekly<ExtensionCounts>[]
    byProject: (ProjectRef & ExtensionCounts)[] // most days added first
  }
}

// The Monday of the week holding `date`
export function mondayOf(date: string): string {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay() // 0 is Sunday
  return addDays(date, -((weekday + 6) % 7))
}

// The Monday of every week from the one holding `from` to the one holding `to`
export function weeksBetween(from: string, to: string): string[] {
  const weeks: string[] = []
  for (let week = mondayOf(from); week <= to; week = addDays(week, 7)) weeks.push(week)
  return weeks
}

// The last `weeks` weeks up to `today`: whole weeks from Monday, the last being this one
export function rangeForWeeks(today: string, weeks: number): { from: string; to: string } {
  return { from: addDays(mondayOf(today), -7 * (weeks - 1)), to: today }
}

// The share on time out of those with a date, to a whole percent
export function onTimePercent(onTime: number, late: number): number | null {
  return onTime + late === 0 ? null : Math.round((100 * onTime) / (onTime + late))
}
