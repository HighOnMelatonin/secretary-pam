<script setup lang="ts">
// The Import tasks button and its dialog (README, "Import tasks"): choose or paste a markdown
// roadmap, then review the tasks it makes before anything is saved. The roadmap is read in the
// browser (types/roadmap.ts); only the scope items' titles and descriptions go to the Worker for
// effort suggestions. Every row can be ticked off, renamed or re-estimated, and the dates are
// worked out again after each change (types/roadmapDates.ts).
//
// On a project's page, Confirm saves the ticked tasks in one request, so a refused task saves
// none and is marked on its row. In the project form (`saveNow` false) Confirm only hands the
// tasks to the form, which saves them with the project.
import { computed, nextTick, ref } from 'vue'
import { ApiConflict, suggestRoadmap } from '@/api'
import { useTaskList } from '@/stores/taskList'
import { localToday } from '@/types/calendar'
import { MAX_EFFORT_MINUTES, MAX_NAME_LENGTH } from '@/types/limits'
import type { Project } from '@/types/project'
import { DEFAULT_SETTINGS, type UserSettings } from '@/types/settings'
import { DEFAULT_SKIP_LIST, parseRoadmap, type RoadmapPhase } from '@/types/roadmap'
import { spreadDates, type PhaseMode } from '@/types/roadmapDates'
import {
  canSelect,
  planLinks,
  planRows,
  planSummary,
  planTasks,
  removesBoundary,
  setAllSelected,
  setPhaseSelected,
  setSelected,
  taskName,
  type PlanRow,
} from '@/types/roadmapPlan'
import {
  acceptEffort,
  acceptSplit,
  applySuggestions,
  rejectSplit,
  setEffort,
  suggestItems,
  type SuggestItem,
} from '@/types/roadmapSuggest'
import type { Task } from '@/types/task'

const props = defineProps<{
  project: Project // in the form, the project as edited so far
  projectTasks: Task[] // the tasks already in it, which aren't created again
  saveNow?: boolean // save on Confirm (a project's page) rather than hand the tasks over (the form)
  capacity?: UserSettings['capacityMinutes'] // for the dates and the capacity warning; the defaults if left out
}>()

const emit = defineEmits<{
  confirm: [tasks: Task[]] // only when not saveNow
}>()

// Far more than any roadmap, so a file this big is something else
const MAX_FILE_BYTES = 1_000_000

const today = localToday()
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e))
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
const hours = (minutes: number) => `${Math.round((minutes / 60) * 100) / 100} h`

// Why the import can't run yet, which the button says instead of opening
const blocked = computed(() => {
  const date = props.project.deliveryDate
  if (!date) return 'Set a delivery date to import tasks: they are spread from today to it.'
  if (date < today) return `The delivery date (${date}) has passed. Change it to import tasks.`
  return null
})

const step = ref<'choose' | 'review' | 'done'>('choose')
const text = ref('')
const error = ref<string | null>(null)
const skipText = ref(DEFAULT_SKIP_LIST.join(', '))
const phases = ref<RoadmapPhase[]>([])
const rows = ref<PlanRow[]>([])
const modes = ref<Record<string, PhaseMode>>({}) // by phase label, so a new skip list keeps them
const rowErrors = ref<Record<string, string>>({})
const saving = ref(false)
const doneMessage = ref('')

const skipList = () => skipText.value.split(',').map((s) => s.trim()).filter((s) => s !== '')

// Suggestions, kept by item so a new skip list doesn't ask again for the same items. Stale
// answers (from before Back or a new skip list) are dropped by their request number.
type SuggestState = 'idle' | 'loading' | 'done' | 'partial' | 'unavailable'
const suggestState = ref<SuggestState>('idle')
const cache = new Map<string, { effortMinutes: number; split: PlanRow['split'] }>()
const cacheKey = (item: SuggestItem) => `${item.title}\n${item.description}`
let requestNumber = 0

function applyCached() {
  const { keys, items } = suggestItems(rows.value)
  const found = items.flatMap((item, index) => {
    const s = cache.get(cacheKey(item))
    return s ? [{ index, ...s }] : []
  })
  rows.value = applySuggestions(rows.value, keys, found)
}

async function fetchSuggestions() {
  const { items } = suggestItems(rows.value)
  const missing = items.filter((item) => !cache.has(cacheKey(item)))
  if (missing.length === 0) {
    applyCached()
    if (suggestState.value === 'idle') suggestState.value = 'done'
    return
  }
  const number = ++requestNumber
  suggestState.value = 'loading'
  try {
    const answer = await suggestRoadmap(missing)
    if (number !== requestNumber) return
    for (const s of answer.suggestions) cache.set(cacheKey(missing[s.index]!), { effortMinutes: s.effortMinutes, split: s.split })
    applyCached()
    suggestState.value = answer.complete ? 'done' : 'partial'
  } catch {
    if (number === requestNumber) suggestState.value = 'unavailable'
  }
}

// Step 1: read the file, then review it straight away
async function onFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  error.value = null
  try {
    if (file.size > MAX_FILE_BYTES) throw new Error(`"${file.name}" is too large to be a roadmap.`)
    text.value = await file.text()
  } catch (e) {
    error.value = messageOf(e)
    return
  } finally {
    input.value = '' // so choosing the same file again, after Back, reads it again
  }
  review()
}

// Reads the roadmap into rows. A new skip list reads it again, keeping the phases' modes and
// any suggestions already given; edits to rows are lost, as their rows may be gone.
function readRows(): boolean {
  const read = parseRoadmap(text.value, skipList())
  if (!read.some((p) => p.scope.length || p.doneWhen.length)) {
    error.value =
      'No tasks found. Import tasks reads "## " phase headings with "**Scope**" and "**Done when**" bullet lists under them.'
    return false
  }
  phases.value = read
  rows.value = planRows(read, props.projectTasks)
  rowErrors.value = {}
  applyCached()
  return true
}

// Step 2
function review() {
  error.value = null
  if (!readRows()) return
  step.value = 'review'
  void fetchSuggestions()
}

function onSkipChange() {
  error.value = null
  if (readRows()) void fetchSuggestions()
}

function back() {
  requestNumber++
  error.value = null
  step.value = 'choose'
}

// The rows, phase by phase, for the table
const groups = computed(() =>
  phases.value
    .map((phase, index) => ({ phase, index, rows: rows.value.filter((r) => r.phase === index) }))
    .filter((g) => g.rows.length > 0),
)

const modeOf = (phase: RoadmapPhase): PhaseMode => modes.value[phase.label] ?? 'parallel'
const spread = computed(() =>
  spreadDates({
    rows: rows.value,
    modes: Object.fromEntries(phases.value.map((p, i) => [i, modeOf(p)])),
    today,
    deliveryDate: props.project.deliveryDate,
    capacity: props.capacity ?? DEFAULT_SETTINGS.capacityMinutes,
  }),
)
const datesOf = (row: PlanRow) => (spread.value.ok ? spread.value.dates[row.key] : undefined)

const nameOf = (row: PlanRow) =>
  row.duplicateOf !== null
    ? (props.projectTasks.find((t) => t.id === row.duplicateOf)?.name ?? row.title)
    : taskName(phases.value[row.phase]!, row)

// Who holds each row up: "blocked by" in the table
const blockers = computed(() => {
  const byRow = new Map<string, string[]>()
  for (const { from, to } of planLinks(rows.value)) byRow.set(to.key, [...(byRow.get(to.key) ?? []), nameOf(from)])
  return byRow
})

const summary = computed(() => planSummary(rows.value))
const nothingSelected = computed(() => !rows.value.some((r) => r.selected))
const perDay = computed(() => {
  const s = spread.value
  if (!s.ok || !s.overCapacity) return null
  const days = Math.max(1, s.workingDays)
  return { needed: hours(s.totalMinutes / days), free: hours(s.capacityMinutes / days), days: s.workingDays }
})

// Ticking
const phaseState = (group: { rows: PlanRow[] }) => {
  const selectable = group.rows.filter(canSelect)
  const ticked = selectable.filter((r) => r.selected).length
  return { all: selectable.length > 0 && ticked === selectable.length, some: ticked > 0 && ticked < selectable.length, none: selectable.length === 0 }
}
const allState = computed(() => phaseState({ rows: rows.value }))

function tick(row: PlanRow, event: Event) {
  rows.value = setSelected(rows.value, [row.key], (event.target as HTMLInputElement).checked)
}
function tickPhase(index: number, event: Event) {
  rows.value = setPhaseSelected(rows.value, index, (event.target as HTMLInputElement).checked)
}
function tickAll(event: Event) {
  rows.value = setAllSelected(rows.value, (event.target as HTMLInputElement).checked)
}

function setMode(phase: RoadmapPhase, event: Event) {
  modes.value = { ...modes.value, [phase.label]: (event.target as HTMLSelectElement).value as PhaseMode }
}

// Editing a row
function rename(row: PlanRow, event: Event) {
  const input = event.target as HTMLInputElement
  const title = input.value.trim()
  if (!title) {
    input.value = row.title // a task needs a name, so a blank one puts the old one back
    return
  }
  rows.value = rows.value.map((r) => (r.key === row.key ? { ...r, title } : r))
}

const effortValue = (row: PlanRow) => (row.effortMinutes === null ? '' : String(row.effortMinutes / 60))

// Hours typed in; blank (or not a number above 0) leaves it unestimated
function estimate(row: PlanRow, event: Event) {
  const value = Number.parseFloat((event.target as HTMLInputElement).value)
  const minutes = Number.isFinite(value) && value > 0 ? Math.min(MAX_EFFORT_MINUTES, Math.max(1, Math.round(value * 60))) : null
  rows.value = setEffort(rows.value, row.key, minutes)
}

const accept = (row: PlanRow) => (rows.value = acceptEffort(rows.value, row.key))
const split = (row: PlanRow) => (rows.value = acceptSplit(rows.value, row.key, props.projectTasks))
const keepWhole = (row: PlanRow) => (rows.value = rejectSplit(rows.value, row.key))

const statusOf = (row: PlanRow) =>
  row.duplicateOf !== null ? 'already exists — skipped' : row.effortSuggested || row.split ? 'AI suggestion' : 'new'

// Step 3: one request for everything (or, in the form, handing it all over)
async function confirm() {
  const s = spread.value
  if (!s.ok || nothingSelected.value || saving.value) return
  const kept = rows.value.filter((r) => r.selected && r.duplicateOf === null)
  const tasks = planTasks(phases.value, rows.value, s.dates)
  if (!props.saveNow) {
    emit('confirm', tasks)
    close()
    return
  }
  const keyOf = new Map(tasks.map((t, i) => [t.id, kept[i]!.key]))
  error.value = null
  rowErrors.value = {}
  saving.value = true
  try {
    await useTaskList().importTasks(props.project.id, tasks, 'roadmap_import')
  } catch (e) {
    error.value = `Couldn't import: ${messageOf(e)}. Nothing was saved.`
    // Marks the rows the Worker named: a clash by task id, a bad task by its place in the list
    if (e instanceof ApiConflict) {
      for (const clash of e.clashes) {
        const key = keyOf.get(clash.taskId)
        if (key) rowErrors.value[key] = `Due ${clash.dueDate}, after the delivery date (${clash.deliveryDate})`
      }
    } else {
      const place = /^tasks\[(\d+)\]: (.*)$/.exec(messageOf(e))
      const key = place ? kept[Number(place[1])]?.key : undefined
      if (key) rowErrors.value[key] = place![2]!
    }
    return
  } finally {
    saving.value = false
  }
  doneMessage.value = `Added ${plural(tasks.length, 'task')} to ${props.project.name}.`
  step.value = 'done'
}

// The dialog is modal where the browser supports it, as Import project's is
const dialog = ref<HTMLDialogElement>()
const openButton = ref<HTMLButtonElement>()
const isOpen = ref(false)

async function open() {
  if (blocked.value) return
  step.value = 'choose'
  text.value = ''
  error.value = null
  rows.value = []
  phases.value = []
  modes.value = {}
  rowErrors.value = {}
  suggestState.value = 'idle'
  skipText.value = DEFAULT_SKIP_LIST.join(', ')
  isOpen.value = true
  await nextTick()
  if (typeof dialog.value?.showModal === 'function') dialog.value.showModal()
  else dialog.value?.setAttribute('open', '')
}

// Cancel and Close discard everything: nothing was stored, suggestions included
function close() {
  if (saving.value) return // the request finishes either way; closing would hide how it went
  requestNumber++
  if (typeof dialog.value?.close === 'function' && dialog.value.open) dialog.value.close() // calls onClosed
  else {
    dialog.value?.removeAttribute('open')
    onClosed()
  }
}

function onClosed() {
  isOpen.value = false
  openButton.value?.focus()
}
</script>

<template>
  <div class="roadmap-import">
    <button ref="openButton" type="button" class="secondary outline import-tasks" :disabled="blocked !== null" @click="open">
      Import tasks
    </button>
    <small v-if="blocked" class="blocked">{{ blocked }}</small>
  </div>

  <dialog
    ref="dialog"
    class="roadmap-dialog"
    aria-labelledby="roadmap-title"
    @close="onClosed"
    @keydown.esc.prevent="close"
    @click.self="close"
  >
    <article v-if="isOpen">
      <header class="heading-row">
        <h3 id="roadmap-title">Import tasks into {{ project.name || 'the new project' }}</h3>
        <button type="button" class="secondary outline compact" @click="close">Close</button>
      </header>

      <template v-if="step === 'choose'">
        <p class="hint">
          Choose a markdown roadmap, or paste it. Each <code>##</code> heading is a phase, the bullets under
          <code>**Scope**</code> become its tasks, and its <code>**Done when**</code> list becomes a task to check before the
          next phase starts. Nothing is saved until you confirm.
        </p>
        <label for="roadmap-file" class="field-label">Markdown file</label>
        <input id="roadmap-file" type="file" accept=".md,.markdown,.txt,text/markdown,text/plain" @change="onFile" />
        <label for="roadmap-text" class="field-label">Or paste the markdown</label>
        <textarea id="roadmap-text" v-model="text" class="markdown" rows="10" spellcheck="false" />

        <p v-if="error" class="error" role="alert">{{ error }}</p>

        <footer>
          <button type="button" class="secondary" @click="close">Cancel</button>
          <button type="button" :disabled="!text.trim()" @click="review">Review tasks</button>
        </footer>
      </template>

      <template v-else-if="step === 'review'">
        <label class="skip">
          <span class="field-label">Sections that aren't phases</span>
          <input v-model="skipText" placeholder="Rules, Decisions, Open" @change="onSkipChange" />
          <small>Headings starting with any of these, separated by commas, are left out.</small>
        </label>

        <p class="dates" :class="{ error: !spread.ok }" :role="spread.ok ? undefined : 'alert'">
          <template v-if="spread.ok">
            Dates run from today ({{ spread.from }}) to the delivery date ({{ spread.through }}), over working days.
          </template>
          <template v-else>{{ spread.message }}</template>
        </p>

        <p v-if="suggestState === 'loading'" class="notice" aria-busy="true">Asking for effort estimates…</p>
        <p v-else-if="suggestState === 'unavailable'" class="notice" role="status">
          Effort suggestions weren't available. Tasks without an estimate count as 2 h.
        </p>
        <p v-else-if="suggestState === 'partial'" class="notice" role="status">
          Some tasks got no effort suggestion. Tasks without an estimate count as 2 h.
        </p>

        <p class="summary" role="status">
          {{ plural(summary.tasks, 'task') }} selected, {{ plural(summary.gates, 'gate') }},
          {{ plural(summary.duplicates, 'duplicate') }} skipped<template v-if="spread.ok">, {{ hours(spread.totalMinutes) }} in all</template>.
        </p>
        <p v-if="perDay" class="capacity" role="status">
          This needs about {{ perDay.needed }} a working day for {{ plural(perDay.days, 'working day') }}, and your settings give
          {{ perDay.free }}. It doesn't count your other projects. Nothing is changed for it.
        </p>

        <label class="tick-all">
          <input
            type="checkbox"
            :checked="allState.all"
            :indeterminate.prop="allState.some"
            :disabled="allState.none"
            @change="tickAll"
          />
          Select all
        </label>

        <div class="table-scroll">
          <table class="roadmap-table">
            <thead>
              <tr>
                <th scope="col"><span class="visually-hidden">Include</span></th>
                <th scope="col">Phase</th>
                <th scope="col">Title</th>
                <th scope="col">Effort (h)</th>
                <th scope="col">Start</th>
                <th scope="col">Due</th>
                <th scope="col">Blocked by</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody v-for="group in groups" :key="group.index" :data-phase="group.phase.label">
              <tr class="phase-row">
                <td colspan="8">
                  <div class="phase-head">
                    <label>
                      <input
                        type="checkbox"
                        :checked="phaseState(group).all"
                        :indeterminate.prop="phaseState(group).some"
                        :disabled="phaseState(group).none"
                        :aria-label="`Select all of ${group.phase.heading}`"
                        @change="tickPhase(group.index, $event)"
                      />
                      <strong>{{ group.phase.heading }}</strong>
                    </label>
                    <select
                      class="mode"
                      :value="modeOf(group.phase)"
                      :aria-label="`How ${group.phase.label}'s tasks are dated`"
                      @change="setMode(group.phase, $event)"
                    >
                      <option value="parallel">Parallel</option>
                      <option value="sequential">Sequential</option>
                    </select>
                  </div>
                </td>
              </tr>
              <template v-for="row in group.rows" :key="row.key">
                <tr
                  class="task-row"
                  :class="{ duplicate: row.duplicateOf !== null, unticked: !row.selected, gate: row.kind === 'gate', failed: rowErrors[row.key] }"
                  :data-key="row.key"
                >
                  <td class="tick">
                    <input
                      type="checkbox"
                      :checked="row.selected"
                      :disabled="!canSelect(row)"
                      :aria-label="`Include ${nameOf(row)}`"
                      @change="tick(row, $event)"
                    />
                  </td>
                  <td data-label="Phase">{{ group.phase.label }}</td>
                  <td data-label="Title" class="title">
                    <span v-if="row.duplicateOf !== null">{{ nameOf(row) }}</span>
                    <input
                      v-else
                      :value="row.title"
                      :maxlength="MAX_NAME_LENGTH"
                      :aria-label="`Title of ${nameOf(row)}`"
                      @change="rename(row, $event)"
                    />
                    <small v-if="removesBoundary(row)" class="note">Unticked: the next phase won't wait for this one.</small>
                    <small v-if="rowErrors[row.key]" class="error" role="alert">{{ rowErrors[row.key] }}</small>
                  </td>
                  <td data-label="Effort (h)" class="effort">
                    <template v-if="row.duplicateOf === null">
                      <input
                        type="number"
                        min="0.25"
                        step="0.25"
                        placeholder="2"
                        :class="{ suggested: row.effortSuggested }"
                        :value="effortValue(row)"
                        :aria-label="`Effort in hours for ${nameOf(row)}`"
                        @change="estimate(row, $event)"
                      />
                      <span v-if="row.effortSuggested" class="ai">
                        <abbr title="Suggested by AI">AI</abbr>
                        <button type="button" class="secondary outline compact" @click="accept(row)">Accept</button>
                      </span>
                    </template>
                  </td>
                  <td data-label="Start">{{ datesOf(row)?.startDate ?? '' }}</td>
                  <td data-label="Due">{{ datesOf(row)?.dueDate ?? '' }}</td>
                  <td data-label="Blocked by" class="blocked-by">{{ (blockers.get(row.key) ?? []).join(', ') }}</td>
                  <td data-label="Status" class="status">{{ statusOf(row) }}</td>
                </tr>
                <tr v-if="row.split" class="split-row" :data-key="`${row.key}-split`">
                  <td colspan="8">
                    <span class="suggested">AI suggests splitting this into</span>
                    <ul>
                      <li v-for="piece in row.split" :key="piece.title">{{ piece.title }} ({{ hours(piece.effortMinutes) }})</li>
                    </ul>
                    <button type="button" class="secondary compact" @click="split(row)">Accept split</button>
                    <button type="button" class="secondary outline compact" @click="keepWhole(row)">Reject</button>
                  </td>
                </tr>
              </template>
            </tbody>
          </table>
        </div>

        <p v-if="error" class="error" role="alert">{{ error }}</p>

        <footer>
          <button type="button" class="secondary" :disabled="saving" @click="back">Back</button>
          <button type="button" class="secondary outline" :disabled="saving" @click="close">Cancel</button>
          <button type="button" :disabled="nothingSelected || !spread.ok || saving" :aria-busy="saving" @click="confirm">
            Confirm
          </button>
        </footer>
      </template>

      <template v-else-if="step === 'done'">
        <p class="done" role="status">{{ doneMessage }}</p>
        <footer>
          <button type="button" @click="close">Done</button>
        </footer>
      </template>
    </article>
  </dialog>
</template>

<style scoped>
.roadmap-import {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.25rem 0.75rem;
}

.import-tasks {
  flex: none;
  width: auto;
  margin: 0;
}

.blocked,
.hint,
.skip small,
.notice,
.note,
.status,
.blocked-by {
  color: var(--pico-muted-color);
}

/* Wide enough for the table */
.roadmap-dialog article {
  max-width: min(72rem, 100%);
  width: 100%;
}

.roadmap-dialog header h3 {
  margin: 0;
  overflow-wrap: anywhere;
}

.field-label {
  display: block;
  margin-bottom: 0.5rem;
  font-size: 0.85rem;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--pico-muted-color);
}

.markdown {
  font-family: ui-monospace, Consolas, 'Courier New', monospace;
  font-size: 0.8rem;
  line-height: 1.45;
  resize: vertical;
}

.skip input {
  margin-bottom: 0.25rem;
}

.summary {
  font-weight: 600;
}

.capacity {
  padding: 0.5rem 0.75rem;
  border-left: 3px solid var(--pico-del-color);
}

.tick-all {
  margin-bottom: 0.5rem;
}

.table-scroll {
  overflow-x: auto;
}

.roadmap-table {
  font-size: 0.9rem;
}

.roadmap-table td,
.roadmap-table th {
  vertical-align: top;
}

.roadmap-table input:not([type='checkbox']),
.roadmap-table select {
  margin: 0;
  padding: 0.25rem 0.5rem;
  height: auto;
  font-size: inherit;
}

.phase-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}

.phase-head label {
  margin: 0;
}

.mode {
  width: auto;
}

.title {
  min-width: 14rem;
}

.title small {
  display: block;
  margin-top: 0.25rem;
}

.effort input {
  width: 5.5rem;
}

/* Values from the LLM, until accepted or changed */
.suggested {
  font-style: italic;
}

.ai {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  margin-top: 0.25rem;
}

.ai abbr {
  font-size: 0.75rem;
  font-weight: 700;
}

.duplicate,
.unticked {
  opacity: 0.55;
}

.gate .title input {
  font-weight: 600;
}

.failed {
  outline: 2px solid var(--pico-del-color);
  outline-offset: -2px;
}

.split-row ul {
  margin: 0.25rem 0 0.5rem;
}

.split-row button {
  width: auto;
  margin: 0 0.5rem 0 0;
}

.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

/* Phones: each row is a card with its checkbox first and each value labelled */
@media (max-width: 767px) {
  .roadmap-table thead {
    display: none;
  }

  .roadmap-table,
  .roadmap-table tbody,
  .roadmap-table tr,
  .roadmap-table td {
    display: block;
    width: 100%;
  }

  .task-row {
    position: relative;
    padding: 0.5rem 0 0.5rem 2.25rem;
    border-bottom: 1px solid var(--pico-muted-border-color);
  }

  .task-row td {
    padding: 0.125rem 0;
    border: none;
  }

  .task-row td.tick {
    position: absolute;
    top: 0.5rem;
    left: 0;
    width: auto;
  }

  .task-row td[data-label]::before {
    content: attr(data-label) ': ';
    color: var(--pico-muted-color);
    font-size: 0.8rem;
  }

  .task-row td.title::before {
    content: none;
  }

  .task-row td:empty {
    display: none;
  }

  .title {
    min-width: 0;
  }
}

@media (max-width: 575px) {
  .roadmap-dialog footer {
    display: flex;
    gap: 0.5rem;
  }

  .roadmap-dialog footer button {
    flex: 1;
    margin: 0 !important; /* beats Pico's gap between dialog footer buttons */
  }
}
</style>
