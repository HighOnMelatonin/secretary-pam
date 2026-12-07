<script setup lang="ts">
// The Suggested view of the Upcoming panel: the open tasks as prioritise() ranks them (see
// types/priority.ts), under Overdue, Do nowww and Do next. Each row says why it's there, marks
// pinned, unestimated and looped tasks, and has quick actions: Do today, Not today, priority up and
// down, and the estimate, edited in place; a pinned row has only Unpin. The actions are emitted for
// the dashboard to send as quick actions (POST /api/tasks/:id/action), never as whole task saves.
// The actions stay out of sight until wanted, so the list reads as a list: with a real pointer they
// show while the row is hovered or has focus inside it; on a touch screen tapping the row selects
// it and shows them. They open over the row's reason rather than below it, so no row ever moves.
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import TaskRow from './taskRow.vue'
import { MAX_EFFORT_MINUTES } from '@/types/limits'
import type { TaskAction } from '@/types/operations'
import { CATEGORY_LABELS, CATEGORIES, formatHours, type Priorities, type ScoredTask } from '@/types/priority'
import { isArchived, type Project } from '@/types/project'
import { NOT_TODAY_REFUSALS, notTodayRefusal } from '@/types/rules'
import { hoursFromMinutes, parseEstimateHours, stepPriority, type Task } from '@/types/task'

const props = defineProps<{
  priorities: Priorities
  tasks: Task[]
  projects: Project[]
  today: string
  limit: number | null // a collapsed panel shows only this many rows; null shows them all
}>()

const emit = defineEmits<{
  editTask: [task: Task]
  toggleTask: [task: Task]
  action: [task: Task, action: TaskAction]
}>()

// A delivery_passed reason with its quoted project name split out, so the name can link to the
// project's page, where its New date… and Clear date are; null for any other reason, or if the
// text doesn't start with the name as priority.ts words it
function passedReason(scored: ScoredTask) {
  const { code, params, text } = scored.reason
  if (code !== 'delivery_passed') return null
  const project = String(params.project)
  const quoted = `"${project}"`
  if (!text.startsWith(quoted)) return null
  return { projectId: String(params.projectId), project, rest: text.slice(quoted.length) }
}

// Do next can be long, so it starts with its first DO_NEXT_COUNT tasks
const DO_NEXT_COUNT = 10
const showAllNext = ref(false)

const tasksById = computed(() => new Map(props.tasks.map((t) => [t.id, t])))
const scoredById = computed(() => new Map(props.priorities.tasks.map((t) => [t.taskId, t])))

interface Row {
  task: Task
  scored: ScoredTask
}

// Each category with its rows, cut to the collapsed panel's limit, then Do next's first rows
const sections = computed(() => {
  let room = props.limit ?? Infinity
  return CATEGORIES.map((category) => {
    const ids = props.priorities.sections[category]
    const rows: Row[] = ids.map((id) => ({ task: tasksById.value.get(id)!, scored: scoredById.value.get(id)! }))
    const shown = rows.slice(0, Math.min(room, category === 'do_next' && !showAllNext.value ? DO_NEXT_COUNT : Infinity))
    room -= shown.length
    return { category, label: CATEGORY_LABELS[category], rows: shown, more: rows.length - shown.length }
  }).filter((s) => s.rows.length > 0)
})
const visibleCount = computed(() => CATEGORIES.reduce((sum, c) => sum + props.priorities.sections[c].length, 0))


const projectNames = (task: Task) =>
  props.projects.filter((p) => !isArchived(p) && p.taskIds.includes(task.id)).map((p) => p.name)

const notTodayNote = (task: Task) => {
  const refusal = notTodayRefusal(task, props.today)
  return refusal ? NOT_TODAY_REFUSALS[refusal] : null
}

// Touch screens, by the taskbar's test (hover: none), so the two agree on what a phone is. Read in
// JS as well as CSS because only touch screens select a row on a tap. Without matchMedia (as in
// tests) it's a pointer device.
const TOUCH = '(hover: none)'
const touch = ref(false)
let touchQuery: MediaQueryList | undefined
const updateTouch = () => (touch.value = touchQuery?.matches ?? false)

// The row whose actions a tap has shown, on touch screens; one at a time, and not remembered
const selectedId = ref<string | null>(null)
const root = ref<HTMLElement | null>(null)

// What a tap on these does is their own (the check mark, the name and reason links, Edit, the
// actions and the estimate form), so it doesn't also select the row
const OWN_TAP = 'a, button, input, label, form, .row-actions'

function tapRow(task: Task, event: MouseEvent) {
  if (!touch.value) return
  if ((event.target as Element).closest(OWN_TAP)) return
  toggleRow(task)
}

function toggleRow(task: Task) {
  selectedId.value = selectedId.value === task.id ? null : task.id
}

// A tap anywhere outside the list puts the actions away
function tapOutside(event: MouseEvent) {
  if (selectedId.value !== null && !root.value?.contains(event.target as Node)) selectedId.value = null
}

onMounted(() => {
  document.addEventListener('click', tapOutside)
  if (typeof matchMedia !== 'function') return
  touchQuery = matchMedia(TOUCH)
  updateTouch()
  touchQuery.addEventListener('change', updateTouch)
})
onUnmounted(() => {
  document.removeEventListener('click', tapOutside)
  touchQuery?.removeEventListener('change', updateTouch)
})

// Do today, Unpin and Not today move the row to another section or out of the list, so nothing is
// left selected; a priority step keeps it where the user's thumb is, so it stays selected
function act(task: Task, action: TaskAction) {
  if (action.action !== 'importance') selectedId.value = null
  emit('action', task, action)
}

// The estimate editor keeps its row's actions out until Save or Cancel, wherever the pointer goes
const revealed = (task: Task) => selectedId.value === task.id || editingId.value === task.id

// The estimate being edited in place: whose, and what's typed so far
const editingId = ref<string | null>(null)
const estimateText = ref('')
const estimateMinutes = computed(() => parseEstimateHours(estimateText.value))
const estimateInvalid = computed(() => Number.isNaN(estimateMinutes.value))

async function editEstimate(task: Task) {
  editingId.value = task.id
  estimateText.value = task.effortMinutes === undefined ? '' : String(hoursFromMinutes(task.effortMinutes))
  await nextTick()
  document.getElementById(`estimate-${task.id}`)?.focus()
}

function saveEstimate(task: Task) {
  if (estimateInvalid.value) return
  emit('action', task, { action: 'estimate', effortMinutes: estimateMinutes.value ?? null })
  editingId.value = null
}

const estimateLabel = (task: Task) =>
  task.effortMinutes === undefined ? 'Add estimate' : `Estimate: ${formatHours(task.effortMinutes / 60)}`
</script>

<template>
  <div ref="root" class="suggested">
    <div v-for="section in sections" :key="section.category" class="group">
      <h3 class="section-heading">{{ section.label }}</h3>
      <ul class="plain-list">
        <TaskRow
          v-for="{ task, scored } in section.rows"
          :key="task.id"
          :task="task"
          :project-names="projectNames(task)"
          class="suggested-row"
          :class="{ revealed: revealed(task) }"
          @click="tapRow(task, $event)"
          @edit="$emit('editTask', task)"
          @toggle-completed="$emit('toggleTask', task)"
        >
          <!-- For screen readers on touch screens, which can't tap the row's blank space; a real
               pointer reveals the actions on hover and focus, so it has no use there -->
          <button
            type="button"
            class="actions-toggle"
            :aria-expanded="selectedId === task.id"
            :aria-controls="`actions-${task.id}`"
            :aria-label="`Show actions for ${task.name}`"
            @click="toggleRow(task)"
          ></button>

          <span class="reason-area">
            <span class="reason">
              <small v-if="passedReason(scored)">
                "<RouterLink :to="{ name: 'project', params: { id: passedReason(scored)!.projectId } }">{{
                  passedReason(scored)!.project
                }}</RouterLink>"{{ passedReason(scored)!.rest }}
              </small>
              <small v-else>{{ scored.reason.text }}</small>
              <span v-if="scored.flags.pinned" class="tag">pinned</span>
              <span v-if="scored.flags.unestimated" class="tag" title="Counted as 2 hours until it has an estimate">no estimate</span>
              <span v-if="scored.flags.inLoop" class="tag loop" title="Part of a loop of blocking tasks; fix its relations">in a loop</span>
            </span>

            <!-- Over the reason, not under it; hidden but still in the DOM and focusable, so tabbing
                 into a row shows them -->
            <span :id="`actions-${task.id}`" class="row-actions">
              <form
                v-if="editingId === task.id"
                class="estimate-edit"
                @submit.prevent="saveEstimate(task)"
                @keydown.esc="editingId = null"
              >
                <label :for="`estimate-${task.id}`" class="sr-only">Estimate in hours for {{ task.name }}</label>
                <input
                  :id="`estimate-${task.id}`"
                  v-model="estimateText"
                  type="text"
                  inputmode="decimal"
                  placeholder="Hours, e.g. 1.5"
                  :aria-invalid="estimateInvalid || undefined"
                />
                <button type="submit" class="small" :disabled="estimateInvalid">Save</button>
                <button type="button" class="secondary outline small" @click="editingId = null">Cancel</button>
                <small v-if="estimateInvalid" class="action-note" role="alert">
                  Enter hours: more than 0 and at most {{ MAX_EFFORT_MINUTES / 60 }}. Leave it blank for no estimate.
                </small>
              </form>

              <span v-else-if="scored.flags.pinned" class="quick-actions">
                <button type="button" class="secondary outline small" @click="act(task, { action: 'unpin' })">Unpin</button>
              </span>
              <span v-else class="quick-actions">
                <button type="button" class="secondary outline small" @click="act(task, { action: 'do_today', today })">
                  Do today
                </button>
                <button
                  type="button"
                  class="secondary outline small"
                  :disabled="notTodayNote(task) !== null"
                  :aria-describedby="notTodayNote(task) ? `not-today-${task.id}` : undefined"
                  @click="act(task, { action: 'not_today', today })"
                >
                  Not today
                </button>
                <small v-if="notTodayNote(task)" :id="`not-today-${task.id}`" class="action-note">{{ notTodayNote(task) }}</small>
                <button
                  type="button"
                  class="secondary outline small"
                  :disabled="stepPriority(task.priority, 'up') === null"
                  :aria-label="`Raise the priority of ${task.name}`"
                  @click="act(task, { action: 'importance', direction: 'up' })"
                >
                  Priority ↑
                </button>
                <button
                  type="button"
                  class="secondary outline small"
                  :disabled="stepPriority(task.priority, 'down') === null"
                  :aria-label="`Lower the priority of ${task.name}`"
                  @click="act(task, { action: 'importance', direction: 'down' })"
                >
                  Priority ↓
                </button>
                <button type="button" class="secondary outline small" @click="editEstimate(task)">{{ estimateLabel(task) }}</button>
              </span>
            </span>
          </span>
        </TaskRow>
      </ul>
      <button
        v-if="section.category === 'do_next' && section.more > 0 && limit === null"
        type="button"
        class="secondary outline compact"
        @click="showAllNext = true"
      >
        Show {{ section.more }} more
      </button>
    </div>

    <p v-if="visibleCount === 0" class="note"><small>Nothing to do right now.</small></p>
    <p v-if="priorities.hiddenSummary" class="note"><small>{{ priorities.hiddenSummary.text }}</small></p>
  </div>
</template>

<style scoped>
.group + .group {
  margin-top: 1.25rem;
}

.reason {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.25rem 0.5rem;
}

.reason small,
.action-note,
.note small {
  color: var(--pico-muted-color);
}

/* Needs attention: a coral outline, as on the urgent badge */
.tag.loop {
  border-color: var(--pam-coral);
}

/* The row's body takes the room up to Edit, so the actions laid over it have that width to wrap in */
.suggested-row :deep(.task-body) {
  flex: 1;
}

/* The actions open over the reason, from its top, on a raised panel. When they need more height
   than the reason has (on phones, where they wrap), they spill over the rows below, with a shadow,
   like the taskbar sliding out over the page, rather than pushing those rows down. */
.reason-area {
  position: relative;
}

.row-actions {
  position: absolute;
  top: -0.2rem;
  left: -0.4rem;
  right: 0;
  z-index: 2;
  padding: 0.2rem 0.4rem;
  border: 1px solid var(--pam-green-line);
  border-radius: var(--pico-border-radius);
  background: var(--pam-green-raised);
  box-shadow: var(--pam-card-shadow);
  /* Hidden, but kept focusable: opacity rather than display or visibility, so a Tab still lands
     on the buttons and :focus-within then shows them. No pointer events while hidden, so a tap
     on the reason never hits a button that isn't there to see. */
  opacity: 0;
  pointer-events: none;
}

.suggested-row.revealed .row-actions {
  opacity: 1;
  pointer-events: auto;
}

/* :focus-within rather than :focus-visible, so tabbing on through the row's buttons, or clicking
   one, keeps them out. Touch screens keep :hover after a tap, so only real pointers use it. */
@media (hover: hover) {
  .suggested-row:hover .row-actions,
  .suggested-row:focus-within .row-actions {
    opacity: 1;
    pointer-events: auto;
  }

  .actions-toggle {
    display: none;
  }
}

/* A tap focuses the button tapped on some phones, so only keyboard focus shows a row's actions
   here; taps go through the selection instead */
@media (hover: none) {
  .suggested-row:has(:focus-visible) .row-actions {
    opacity: 1;
    pointer-events: auto;
  }

  .suggested-row {
    cursor: pointer;
  }
}

/* Out of sight, like .sr-only: a sighted user taps the row itself */
.actions-toggle {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: 0;
  padding: 0;
  border: 0;
  overflow: hidden;
  clip-path: inset(50%);
}

/* The quick actions wrap onto more lines on narrow screens rather than overflowing */
.quick-actions,
.estimate-edit {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.4rem;
}

.estimate-edit input {
  width: 9rem;
  margin: 0;
  padding: 0.2rem 0.5rem;
  height: auto;
}

.note {
  margin: 0.75rem 0 0;
}
</style>
