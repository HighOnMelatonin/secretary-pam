// GET /api/analytics (README, "Analytics"): task completion rate, deadlines met and deadline
// extensions over history, for the /analytics page. The types are in src/types/analytics.ts.
//
// !! Each statement here counts by the same rules as a saved query in analytics/queries.sql:
// !! completionSql is query 2, deadlinesSql query 6 and extensionsSql query 5. Their CTEs are the
// !! same apart from two things: the settings come from bound parameters rather than a line edited
// !! by hand, and the account is the signed-in one (?1) rather than one found by email. Only the
// !! final SELECT differs: it returns each counted event with the project it counts for, keeping
// !! those in the range (and the project asked for), and counting is done in analyticsFor below,
// !! so a task in two projects is counted once in the totals. Change a rule in one, change it in
// !! the other: worker/__tests__/queries.spec.ts checks they agree on the same timeline.
//
// The parameters, bound to every statement that uses them: ?1 the user, ?2 the local offset as a
// SQLite modifier ("+480 minutes"), ?3 and ?4 the range's first and last local dates, ?5 one
// project's id or NULL. The constants in the settings CTE are the saved queries' defaults.
import {
  DEFAULT_ANALYTICS_WEEKS,
  MAX_ANALYTICS_DAYS,
  onTimePercent,
  rangeForWeeks,
  weeksBetween,
  type Analytics,
  type AnalyticsQuery,
  type CompletionCounts,
  type DeadlineCounts,
  type ExtensionCounts,
  type ProjectCompletion,
  type ProjectRef,
} from '../src/types/analytics'
import { MAX_ID_LENGTH } from '../src/types/limits'
import { isTimeZone } from '../src/types/telegram'
import { addDays } from '../src/types/upcoming'
import { HttpError } from './auth'

// Everything every statement starts from: the settings, the account's history, the changes in it
// (baseline rows left out), and the Google tasks, which are left out of every metric
const BASE = `WITH settings AS (SELECT ?2 AS local_offset, ?3 AS from_date, ?4 AS to_date, ?5 AS only_project,
  10 AS archive_window_seconds, 0 AS include_google_tasks),
logged AS (SELECT history.* FROM history WHERE history.user_id = ?1),
changes AS (SELECT * FROM logged WHERE op <> 'baseline'),
google_tasks AS (
  SELECT row_key AS task_id FROM logged, settings
  WHERE settings.include_google_tasks = 0 AND table_name = 'tasks'
    AND ((op = 'insert' AND source = 'google') OR (op = 'baseline' AND data ->> '$.google_account' IS NOT NULL))
)`

// The ON clause joining an event in `event` (with id and task_id) to each project its task was in
// just before it: the link's latest row then is an insert or its baseline, not a delete
const inProjectsThen = (event: string) => `m.table_name = 'project_tasks' AND m.data ->> '$.task_id' = ${event}.task_id
    AND m.id < ${event}.id AND m.op IN ('insert', 'baseline')
    AND NOT EXISTS (
      SELECT 1 FROM logged later
      WHERE later.table_name = 'project_tasks' AND later.row_key = m.row_key AND later.id > m.id AND later.id < ${event}.id
    )`

// The range and project filter on the final rows
const IN_RANGE = (day: string) => `${day} BETWEEN settings.from_date AND settings.to_date
  AND (settings.only_project IS NULL OR project_id = settings.only_project)`

// Query 2: each tick and reopening, with each project its task was in (NULL for none)
const completionSql = `${BASE},
ticks AS (
  SELECT c.id, c.row_key AS task_id,
    date(datetime(c.at, settings.local_offset)) AS day,
    date(datetime(c.at, settings.local_offset), '-6 days', 'weekday 1') AS week,
    CASE WHEN c.data ->> '$.completed' = 1 THEN 1 ELSE 0 END AS completed,
    CASE WHEN c.data ->> '$.completed' = 0 THEN 1 ELSE 0 END AS reopened
  FROM changes c, settings
  WHERE c.table_name = 'tasks' AND c.op = 'update'
    AND c.old_data ->> '$.completed' IS NOT c.data ->> '$.completed'
    AND c.row_key NOT IN (SELECT task_id FROM google_tasks)
    AND coalesce(c.data ->> '$.kind', 'task') = 'task'
),
in_projects AS (
  SELECT ticks.*, m.data ->> '$.project_id' AS project_id
  FROM ticks
  LEFT JOIN logged m ON ${inProjectsThen('ticks')}
)
SELECT id, week, completed, reopened, project_id FROM in_projects, settings
WHERE ${IN_RANGE('day')}`

// Query 6: each project task ticked off and each project completed, judged against its date then,
// with each project it counts for (a completed project counts for itself)
const deadlinesSql = `${BASE},
ticked AS (
  SELECT id, at, row_key AS task_id, data FROM changes
  WHERE table_name = 'tasks' AND op = 'update' AND old_data ->> '$.completed' = 0 AND data ->> '$.completed' = 1
),
completed_projects AS (
  SELECT a.id, a.at, a.data ->> '$.project_id' AS project_id
  FROM changes a
  WHERE a.table_name = 'project_tags' AND a.op = 'insert' AND a.data ->> '$.tag_id' = 'archive'
    AND EXISTS (
      SELECT 1 FROM ticked, settings
      WHERE abs(julianday(a.at) - julianday(ticked.at)) * 86400 <= settings.archive_window_seconds
        AND EXISTS (
          SELECT 1 FROM logged m
          WHERE m.table_name = 'project_tasks' AND m.row_key = (a.data ->> '$.project_id') || ':' || ticked.task_id
            AND m.id < ticked.id AND m.op IN ('insert', 'baseline')
            AND NOT EXISTS (
              SELECT 1 FROM logged later
              WHERE later.table_name = 'project_tasks' AND later.row_key = m.row_key AND later.id > m.id AND later.id < ticked.id
            )
        )
    )
),
items AS (
  SELECT 'task' AS kind, ticked.id AS id, ticked.task_id AS item_id,
    date(datetime(ticked.at, settings.local_offset)) AS done_on, ticked.data ->> '$.due_date' AS deadline
  FROM ticked, settings
  WHERE ticked.task_id NOT IN (SELECT task_id FROM google_tasks)
    AND coalesce(ticked.data ->> '$.kind', 'task') = 'task'
  UNION ALL
  SELECT 'project', c.id, c.project_id,
    date(datetime(c.at, settings.local_offset)),
    (SELECT p.data ->> '$.delivery_date' FROM logged p WHERE p.table_name = 'projects' AND p.row_key = c.project_id AND p.id < c.id
     ORDER BY p.id DESC LIMIT 1)
  FROM completed_projects c, settings
),
judged AS (
  SELECT items.*, items.item_id AS task_id, date(done_on, '-6 days', 'weekday 1') AS week,
    CASE WHEN deadline IS NULL THEN 'no date' WHEN done_on <= deadline THEN 'on time' ELSE 'late' END AS status
  FROM items
),
by_project AS (
  SELECT judged.*, judged.item_id AS project_id FROM judged WHERE kind = 'project'
  UNION ALL
  SELECT judged.*, m.data ->> '$.project_id'
  FROM judged
  LEFT JOIN logged m ON ${inProjectsThen('judged')}
  WHERE judged.kind = 'task'
)
SELECT kind, id, item_id, week, done_on, deadline, status, project_id FROM by_project, settings
WHERE ${IN_RANGE('done_on')}`

// Query 5: each task due date and project delivery date moved later, with the days added and each
// project it counts for (a delivery date counts for its project)
const extensionsSql = `${BASE},
moves AS (
  SELECT id, at, 'task due date' AS kind, row_key AS item_id, row_key AS task_id,
    old_data ->> '$.due_date' AS old_date, data ->> '$.due_date' AS new_date
  FROM changes
  WHERE table_name = 'tasks' AND op = 'update' AND data ->> '$.due_date' > old_data ->> '$.due_date'
    AND row_key NOT IN (SELECT task_id FROM google_tasks)
    AND coalesce(data ->> '$.kind', 'task') = 'task'
  UNION ALL
  SELECT id, at, 'delivery date', row_key, NULL, old_data ->> '$.delivery_date', data ->> '$.delivery_date'
  FROM changes
  WHERE table_name = 'projects' AND op = 'update' AND data ->> '$.delivery_date' > old_data ->> '$.delivery_date'
),
by_project AS (
  SELECT moves.*, moves.item_id AS project_id FROM moves WHERE kind = 'delivery date'
  UNION ALL
  SELECT moves.*, m.data ->> '$.project_id'
  FROM moves
  LEFT JOIN logged m ON ${inProjectsThen('moves')}
  WHERE moves.kind = 'task due date'
)
SELECT id, kind, date(datetime(at, settings.local_offset), '-6 days', 'weekday 1') AS week,
  CAST(julianday(new_date) - julianday(old_date) AS INTEGER) AS days, project_id
FROM by_project, settings
WHERE ${IN_RANGE('date(datetime(at, settings.local_offset))')}`

// Every project history knows of, by its latest name (so a deleted one keeps its name), and
// whether it has the Archive tag now
const projectsSql = `SELECT p.row_key AS project_id, p.data ->> '$.name' AS name,
  EXISTS (SELECT 1 FROM project_tags t WHERE t.user_id = ?1 AND t.project_id = p.row_key AND t.tag_id = 'archive') AS archived
FROM history p
WHERE p.user_id = ?1 AND p.table_name = 'projects'
  AND p.id = (SELECT max(q.id) FROM history q WHERE q.user_id = ?1 AND q.table_name = 'projects' AND q.row_key = p.row_key)`

// The local date of the first change logged, for the page's "History started on"
const startedSql = `SELECT date(datetime(min(at), ?2)) AS started FROM history WHERE user_id = ?1 AND op <> 'baseline'`

interface EventRow {
  id: number
  week: string
  project_id: string | null
}
type CompletionRow = EventRow & { completed: number; reopened: number }
type DeadlineRow = EventRow & {
  kind: 'task' | 'project'
  item_id: string
  done_on: string
  deadline: string | null
  status: ProjectCompletion['status']
}
type ExtensionRow = EventRow & { kind: 'task due date' | 'delivery date'; days: number }

// The parts of a local date and time in `timeZone` at `at`
function localParts(timeZone: string, at: Date) {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
  const parts = Object.fromEntries(format.formatToParts(at).map((p) => [p.type, p.value]))
  return { year: parts.year!, month: parts.month!, day: parts.day!, hour: +parts.hour!, minute: +parts.minute!, second: +parts.second! }
}

// The local date in `timeZone` at `at`
export function localDate(timeZone: string, at: Date): string {
  const { year, month, day } = localParts(timeZone, at)
  return `${year}-${month}-${day}`
}

// How far `timeZone` is from UTC at `at`, as a SQLite modifier such as "+480 minutes". One offset
// serves the whole range: a zone with daylight saving is an hour out on the far side of a change.
export function offsetModifier(timeZone: string, at: Date): string {
  const { year, month, day, hour, minute, second } = localParts(timeZone, at)
  const local = Date.UTC(+year, +month - 1, +day, hour, minute, second)
  const minutes = Math.round((local - Math.floor(at.getTime() / 1000) * 1000) / 60_000)
  return `${minutes < 0 ? '-' : '+'}${Math.abs(minutes)} minutes`
}

const bad = (message: string) => new HttpError(400, message)
// A YYYY-MM-DD date that exists (not 2026-02-30)
const isRealDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && addDays(value, 0) === value

// ?from=&to=&tz=&projectId=. tz is required, since only the browser knows the user's time zone;
// from and to default to the last DEFAULT_ANALYTICS_WEEKS weeks up to the local today.
export function parseAnalyticsQuery(params: URLSearchParams, now = new Date()): AnalyticsQuery {
  const tz = params.get('tz')
  if (!isTimeZone(tz)) throw bad('tz must be an IANA time zone, such as Asia/Singapore')
  const defaults = rangeForWeeks(localDate(tz, now), DEFAULT_ANALYTICS_WEEKS)
  const from = params.get('from') || defaults.from
  const to = params.get('to') || defaults.to
  if (!isRealDate(from) || !isRealDate(to)) throw bad('from and to must be YYYY-MM-DD dates: local dates')
  if (from > to) throw bad('from must be on or before to')
  if (addDays(from, MAX_ANALYTICS_DAYS - 1) < to) throw bad(`The range can be at most ${MAX_ANALYTICS_DAYS} days`)
  const projectId = params.get('projectId') || undefined
  if (projectId !== undefined && projectId.length > MAX_ID_LENGTH) {
    throw bad(`projectId must be at most ${MAX_ID_LENGTH} characters`)
  }
  return { from, to, tz, ...(projectId ? { projectId } : {}) }
}

const emptyCompletion = (): CompletionCounts => ({ completed: 0, reopened: 0 })
const emptyDeadlines = (): DeadlineCounts => ({ onTime: 0, late: 0, noDate: 0, onTimePercent: null })
const emptyExtensions = (): ExtensionCounts => ({
  count: 0,
  daysAdded: 0,
  taskCount: 0,
  taskDays: 0,
  deliveryCount: 0,
  deliveryDays: 0,
})

function addCompletion(counts: CompletionCounts, row: CompletionRow) {
  counts.completed += row.completed
  counts.reopened += row.reopened
}

function addDeadline(counts: DeadlineCounts, row: DeadlineRow) {
  if (row.status === 'on time') counts.onTime++
  else if (row.status === 'late') counts.late++
  else counts.noDate++
  counts.onTimePercent = onTimePercent(counts.onTime, counts.late)
}

function addExtension(counts: ExtensionCounts, row: ExtensionRow) {
  counts.count++
  counts.daysAdded += row.days
  if (row.kind === 'task due date') {
    counts.taskCount++
    counts.taskDays += row.days
  } else {
    counts.deliveryCount++
    counts.deliveryDays += row.days
  }
}

// Counts the rows (one per event and project) into the range's total, each week and each project.
// An event in several projects is counted once in the total and its week.
function tally<R extends EventRow, T>(
  rows: R[],
  weeks: string[],
  projectOf: (id: string | null) => ProjectRef,
  empty: () => T,
  add: (counts: T, row: R) => void,
) {
  const total = empty()
  const weekly = new Map(weeks.map((week) => [week, empty()]))
  const byProject = new Map<string | null, T>()
  const seen = new Set<number>()
  for (const row of rows) {
    if (!seen.has(row.id)) {
      seen.add(row.id)
      add(total, row)
      const week = weekly.get(row.week)
      if (week) add(week, row)
    }
    if (!byProject.has(row.project_id)) byProject.set(row.project_id, empty())
    add(byProject.get(row.project_id)!, row)
  }
  return {
    total,
    weekly: [...weekly].map(([week, counts]) => ({ week, ...counts })),
    byProject: [...byProject].map(([id, counts]) => ({ ...projectOf(id), ...counts })),
  }
}

const byName = (a: ProjectRef, b: ProjectRef) => a.name.localeCompare(b.name)

// The three metrics for the user over the query's range, from one batch
export async function analyticsFor(db: D1Database, userId: string, query: AnalyticsQuery): Promise<Analytics> {
  const offset = offsetModifier(query.tz, new Date(`${query.to}T12:00:00Z`))
  const params = [userId, offset, query.from, query.to, query.projectId ?? null]
  const [completion, deadlines, extensions, projects, started] = await db.batch([
    db.prepare(completionSql).bind(...params),
    db.prepare(deadlinesSql).bind(...params),
    db.prepare(extensionsSql).bind(...params),
    db.prepare(projectsSql).bind(userId),
    db.prepare(startedSql).bind(userId, offset),
  ])

  const names = new Map(
    (projects!.results as { project_id: string; name: string | null; archived: number }[]).map((p) => [p.project_id, p]),
  )
  const projectOf = (id: string | null): ProjectRef => {
    if (id === null) return { projectId: null, name: '(no project)', archived: false }
    const known = names.get(id)
    return { projectId: id, name: known?.name ?? '(unknown project)', archived: known?.archived === 1 }
  }

  const weeks = weeksBetween(query.from, query.to)
  const deadlineRows = deadlines!.results as DeadlineRow[]
  const taskDeadlines = deadlineRows.filter((r) => r.kind === 'task')
  const projectDeadlines = deadlineRows.filter((r) => r.kind === 'project')

  const completed = tally(completion!.results as CompletionRow[], weeks, projectOf, emptyCompletion, addCompletion)
  completed.byProject.sort((a, b) => b.completed - a.completed || b.reopened - a.reopened || byName(a, b))
  const judged = tally(taskDeadlines, weeks, projectOf, emptyDeadlines, addDeadline)
  judged.byProject.sort(
    (a, b) =>
      (b.onTimePercent ?? -1) - (a.onTimePercent ?? -1) || b.onTime + b.late - (a.onTime + a.late) || byName(a, b),
  )
  const extended = tally(extensions!.results as ExtensionRow[], weeks, projectOf, emptyExtensions, addExtension)
  extended.byProject.sort((a, b) => b.daysAdded - a.daysAdded || b.count - a.count || byName(a, b))

  const projectTotal = emptyDeadlines()
  for (const row of projectDeadlines) addDeadline(projectTotal, row)
  const items = projectDeadlines
    .map((row) => ({ ...projectOf(row.item_id), doneOn: row.done_on, deadline: row.deadline, status: row.status }))
    .sort((a, b) => a.doneOn.localeCompare(b.doneOn) || byName(a, b))

  return {
    from: query.from,
    to: query.to,
    timeZone: query.tz,
    historyStartedOn: (started!.results[0] as { started: string | null } | undefined)?.started ?? null,
    weeks,
    completion: completed,
    deadlines: { ...judged, projects: { total: projectTotal, items } },
    extensions: extended,
  }
}
