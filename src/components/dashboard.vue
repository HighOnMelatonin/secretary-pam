<script setup lang="ts">
// Main page: lists live projects, with archived ones in a section below, or prompts the user to
// create one; or, at /calendar, shows the calendar instead of the list, and at /analytics the
// analytics view. Shown for every route;
// the route says which form or details page, if any, is open in place of the list (see
// router/index.ts).
import { computed, onMounted, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useRoute, useRouter, type RouteLocationRaw } from 'vue-router'
import ProjectForm from './project.vue'
import TaskForm from './task.vue'
import TagManager from './tags.vue'
import SettingsForm from './settings.vue'
import Taskbar from './taskbar.vue'
import UpcomingPanel from './upcomingPanel.vue'
import ForecastStrip from './forecastStrip.vue'
import ProjectTile from './projectTile.vue'
import ProjectDetails from './projectDetails.vue'
import TaskRow from './taskRow.vue'
import TaskDetails from './taskDetails.vue'
import ListControls from './listControls.vue'
import CalendarView from './calendarView.vue'
import AnalyticsView from './analyticsView.vue'
import GoogleSync from './googleSync.vue'
import { useGoogleSync } from '@/stores/googleSync'
import { useProjectView } from '@/stores/projectView'
import { useProjectList } from '@/stores/projectList'
import { useSettings } from '@/stores/settings'
import { useTagList } from '@/stores/tagList'
import { useTaskList } from '@/stores/taskList'
import { localToday } from '@/types/calendar'
import { isErrand } from '@/types/errand'
import { unassignedTasks, type Project } from '@/types/project'
import { createEmptyTag } from '@/types/tag'
import type { TaskAction } from '@/types/operations'
import { createEmptyTask, type Task } from '@/types/task'

const projectList = useProjectList()
const taskList = useTaskList()
const tagList = useTagList()
const settingsStore = useSettings()
const { projects, liveProjects, archivedProjects } = storeToRefs(projectList)
// The live projects with the sort and filters from ListControls applied
const projectView = useProjectView()
const { visibleProjects } = storeToRefs(projectView)
const { tasks } = storeToRefs(taskList)
const { tags } = storeToRefs(tagList)
// The tasks in no project, listed in their own section below the projects. The list can be
// collapsed, and its completed tasks hidden, both of which this browser remembers. Errands are in
// no project either, but they're on the Today list instead.
const unassigned = computed(() => unassignedTasks(tasks.value, projects.value).filter((t) => !isErrand(t)))
const unassignedDone = computed(() => unassigned.value.filter((t) => t.completed).length)

// A flag kept in localStorage; off when storage is blocked, and still works, just unremembered
function rememberedFlag(key: string) {
  let initial = false
  try {
    initial = localStorage.getItem(key) === 'true'
  } catch {
    // storage blocked: start off
  }
  const flag = ref(initial)
  watch(flag, () => {
    try {
      localStorage.setItem(key, String(flag.value))
    } catch {
      // Not remembered
    }
  })
  return flag
}

const unassignedCollapsed = rememberedFlag('pam.unassignedCollapsed')
const hideUnassignedDone = rememberedFlag('pam.hideUnassignedDone')
const shownUnassigned = computed(() =>
  hideUnassignedDone.value ? unassigned.value.filter((t) => !t.completed) : unassigned.value,
)

// The workload forecast, for the strip above Upcoming and the pace badges on the tiles (shared
// with the pace sort, so it's worked out once)
const { workload } = storeToRefs(projectView)
const paceOf = projectView.paceOf

// Synced from the taskbar or from the button under Unassigned, which show the same progress
const googleSync = useGoogleSync()

// The project's tags, in the order it lists them
const tagsOf = (project: Project) =>
  project.tagIds.map((id) => tags.value.find((t) => t.id === id)).filter((t) => t !== undefined)

// The [+] beside the tags in the project and task forms saves a new tag straight away
const createTag = (name: string) => tagList.saveTag({ ...createEmptyTag(), name })

// Ids of the expanded tiles, kept here so Expand all can reach every tile and so tiles stay
// open after a visit to a project's page
const expandedIds = ref(new Set<string>())
const allExpanded = computed(
  () => visibleProjects.value.length > 0 && visibleProjects.value.every((p) => expandedIds.value.has(p.id)),
)

function setExpanded(id: string, expanded: boolean) {
  const ids = new Set(expandedIds.value)
  if (expanded) ids.add(id)
  else ids.delete(id)
  expandedIds.value = ids
}

function toggleAll() {
  expandedIds.value = allExpanded.value ? new Set() : new Set(visibleProjects.value.map((p) => p.id))
}

// Which form is open: none, a new/existing project, a new/existing task, or the tag list. The
// optional fields carry a form's unsaved changes when it's reopened after a failed save; newTask is
// what a new task starts out as, such as an errand from the Today list's More.
type Editor =
  | { kind: 'project'; project?: Project; taskDueDates?: Record<string, string>; newTasks?: Task[] }
  | { kind: 'task'; task?: Task; newTask?: Task; projectIds?: string[]; deadlines?: Record<string, string> }
  | { kind: 'tags' }
  | { kind: 'settings' }
  | null
const editor = ref<Editor>(null)

const route = useRoute()
const router = useRouter()

// A project for the next edit-project form to open with instead of the saved one: a new delivery
// date from the Delivery date passed flag that the Worker refused for clashing with a task, so the
// form shows the clash and its fixes. Used once.
let prefilledProject: Project | null = null

function onDeliveryClash(project: Project) {
  prefilledProject = project
  open({ name: 'edit-project', params: { id: project.id } })
}

function editorForRoute(): Editor {
  switch (route.name) {
    case 'new-project':
      return { kind: 'project' }
    case 'edit-project': {
      const given = prefilledProject?.id === route.params.id ? prefilledProject : null
      prefilledProject = null
      const project = given ?? projects.value.find((p) => p.id === route.params.id)
      return project ? { kind: 'project', project } : null
    }
    case 'new-task':
      // ?kind=errand&name=..., from the Today list's More
      if (route.query.kind === 'errand') {
        const name = typeof route.query.name === 'string' ? route.query.name : ''
        return { kind: 'task', newTask: { ...createEmptyTask(), name, kind: 'errand' } }
      }
      return { kind: 'task' }
    case 'edit-task': {
      const task = tasks.value.find((t) => t.id === route.params.id)
      return task ? { kind: 'task', task } : null
    }
    case 'tags':
      return { kind: 'tags' }
    case 'settings':
      return { kind: 'settings' }
    default:
      return null
  }
}

// Which details page is open: a project's or a task's. Follows the stores, so a page shows
// changes saved from its forms.
type Page = { kind: 'project'; project: Project } | { kind: 'task'; task: Task } | null
const page = computed<Page>(() => {
  if (route.name === 'project') {
    const project = projects.value.find((p) => p.id === route.params.id)
    return project ? { kind: 'project', project } : null
  }
  if (route.name === 'task') {
    const task = tasks.value.find((t) => t.id === route.params.id)
    return task ? { kind: 'task', task } : null
  }
  return null
})

// Whether the open form was opened from within the app (the list or a details page), so
// closing it can go back in history to that page rather than adding the dashboard again
// (which would make back reopen the form)
let openedInApp = false

// Opens a form; switching from one form to another replaces it, so back always leads to the
// page the first form was opened from
function open(to: RouteLocationRaw) {
  if (editor.value) return router.replace(to)
  openedInApp = true
  return router.push(to)
}

function close() {
  if (openedInApp) return router.back()
  return router.replace({ name: 'dashboard' })
}

const loading = ref(true)
// Why each store couldn't be loaded, if it couldn't. The calendar shows whatever did load; every
// other view needs all of it, so an empty list isn't shown as "no projects".
const loadErrors = ref<Record<'projects' | 'tasks' | 'tags', string | null>>({ projects: null, tasks: null, tags: null })
const loadFailed = computed(() => Object.values(loadErrors.value).some((e) => e !== null))
const error = ref<string | null>(null)

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e))

onMounted(async () => {
  // If the settings can't be loaded, the defaults stand in for Suggested and the task form's
  // warning, and the settings page shows the error (the store keeps it) rather than saving over them
  settingsStore.load().catch(() => {})
  const stores = ['projects', 'tasks', 'tags'] as const
  const results = await Promise.allSettled([projectList.load(), taskList.load(), tagList.load()])
  results.forEach((result, i) => {
    if (result.status === 'rejected') loadErrors.value[stores[i]!] = messageOf(result.reason)
  })
  const failure = Object.values(loadErrors.value).find((e) => e !== null)
  if (failure) error.value = `Couldn't load your projects: ${failure}`
  loading.value = false
})

// For the calendar, which keeps a source's items when another source fails
const calendarSources = computed(() => ({
  task: { loading: loading.value, error: loadErrors.value.tasks },
  project: { loading: loading.value, error: loadErrors.value.projects },
}))

// Follows the route once the data has loaded, since an edit link or details page needs its
// project or task. A link to one that doesn't exist goes back to the list.
watch(
  [() => route.fullPath, loading],
  () => {
    if (loading.value) return
    editor.value = editorForRoute()
    if (!editor.value) openedInApp = false
    const isList = route.name === 'dashboard' || route.name === 'calendar' || route.name === 'analytics'
    if (!isList && !editor.value && !page.value) router.replace({ name: 'dashboard' })
  },
  { immediate: true },
)

// Each save is one request: the Worker moves the dates, sets which projects the task is in and
// archives completed projects along with it. On failure the form is reopened with the unsaved
// project/task so no input is lost, along with the due dates or deadlines it moved to fix date
// clashes. A clash the Worker refuses (ApiConflict) names the task and project in its message.
async function onSaveProject(project: Project, taskDueDates: Record<string, string>, newTasks: Task[] = []) {
  error.value = null
  try {
    await projectList.saveProject({ project, dueDates: taskDueDates, ...(newTasks.length ? { newTasks } : {}) })
    await close()
  } catch (e) {
    error.value = `Couldn't save "${project.name}": ${messageOf(e)}`
    editor.value = { kind: 'project', project, taskDueDates, newTasks }
  }
}

// today goes with every task save, for an errand saved with no planned day (src/types/errand.ts)
async function onSaveTask(task: Task, projectIds: string[], deadlines: Record<string, string>) {
  error.value = null
  try {
    await taskList.saveTask({ task, projectIds, deliveryDates: deadlines, today: localToday() })
    await close()
  } catch (e) {
    error.value = `Couldn't save "${task.name}": ${messageOf(e)}`
    editor.value = { kind: 'task', task, projectIds, deadlines }
  }
}

// Quick add on the Today list: an errand planned for today, with nothing but its name
async function onQuickAdd(name: string) {
  error.value = null
  try {
    await taskList.saveTask({ task: { ...createEmptyTask(), name, kind: 'errand' }, today: localToday() })
  } catch (e) {
    error.value = `Couldn't add "${name}": ${messageOf(e)}`
  }
}

// Ticking an item of an errand's checklist on the Today list saves the whole list straight away,
// as a patch of the checklist alone; the list keeps the old state if it fails
async function onToggleItem(task: Task, index: number) {
  error.value = null
  const checklist = (task.checklist ?? []).map((item, i) => (i === index ? { ...item, done: !item.done } : item))
  try {
    await taskList.patchTask(task.id, { task: { checklist } })
  } catch (e) {
    error.value = `Couldn't save "${task.name}": ${messageOf(e)}`
  }
}

// From a task's page. Goes back to where the page was opened from, or to the list if it was
// opened directly; stays on the page if deleting fails.
async function onDeleteTask(task: Task) {
  error.value = null
  try {
    await taskList.deleteTask(task.id)
  } catch (e) {
    error.value = `Couldn't delete "${task.name}": ${messageOf(e)}`
    return
  }
  if (router.options.history.state.back) await router.back()
  else await router.replace({ name: 'dashboard' })
}

// From the task form. Closes it as Cancel would; if that leads back to the deleted task's page,
// the route watcher sends it on to the list. Keeps the form open if deleting fails.
async function onDeleteTaskFromForm(task: Task) {
  error.value = null
  try {
    await taskList.deleteTask(task.id)
  } catch (e) {
    error.value = `Couldn't delete "${task.name}": ${messageOf(e)}`
    return
  }
  await close()
}

// From a quick action in Suggested, sent as its own small request rather than a whole task save;
// the list keeps the old state if it fails
async function onTaskAction(task: Task, action: TaskAction) {
  error.value = null
  try {
    await taskList.act(task.id, action)
  } catch (e) {
    error.value = `Couldn't update "${task.name}": ${messageOf(e)}`
  }
}

// From a task's check mark, sending only the new completed flag; the list keeps the old state if
// saving fails
async function onToggleTask(task: Task) {
  error.value = null
  try {
    await taskList.patchTask(task.id, { task: { completed: !task.completed } })
  } catch (e) {
    error.value = `Couldn't save "${task.name}": ${messageOf(e)}`
  }
}
</script>

<template>
  <section>
    <!-- Fixed to the edge of the screen, over the page, so where it sits here doesn't matter -->
    <Taskbar
      v-if="!loading && !loadFailed"
      :form-open="editor !== null"
      :syncing="googleSync.syncing"
      @tags="open({ name: 'tags' })"
      @add-task="open({ name: 'new-task' })"
      @add-project="open({ name: 'new-project' })"
      @sync="googleSync.sync()"
    />

    <p v-if="error" class="error" role="alert">{{ error }}</p>

    <p v-if="loading" aria-busy="true">Loading your projects…</p>

    <p v-else-if="loadFailed && route.name !== 'calendar'">Reload the page to try again.</p>

    <ProjectForm
      v-else-if="editor?.kind === 'project'"
      :project="editor.project"
      :tasks="tasks"
      :tags="tags"
      :create-tag="createTag"
      :task-due-dates="editor.taskDueDates"
      :new-tasks="editor.newTasks"
      :capacity="settingsStore.settings.capacityMinutes"
      @save="onSaveProject"
      @cancel="close"
    />
    <TaskForm
      v-else-if="editor?.kind === 'task'"
      :task="editor.task"
      :new-task="editor.newTask"
      :available-tasks="tasks"
      :projects="projects"
      :project-ids="editor.projectIds"
      :deadlines="editor.deadlines"
      :capacity="settingsStore.settings.capacityMinutes"
      :tags="tags"
      :create-tag="createTag"
      @save="onSaveTask"
      @cancel="close"
      @delete="onDeleteTaskFromForm"
    />
    <TagManager v-else-if="editor?.kind === 'tags'" @close="close" />
    <SettingsForm v-else-if="editor?.kind === 'settings'" @close="close" />

    <ProjectDetails
      v-else-if="page?.kind === 'project'"
      :project="page.project"
      :tasks="tasks"
      :tags="tagsOf(page.project)"
      :pace="paceOf(page.project)"
      :capacity="settingsStore.settings.capacityMinutes"
      @edit="open({ name: 'edit-project', params: { id: $event.id } })"
      @delivery-clash="onDeliveryClash"
      @edit-task="open({ name: 'edit-task', params: { id: $event.id } })"
      @toggle-task="onToggleTask"
    />
    <TaskDetails
      v-else-if="page?.kind === 'task'"
      :task="page.task"
      :tasks="tasks"
      :projects="projects"
      :tags="tags"
      @edit="open({ name: 'edit-task', params: { id: $event.id } })"
      @delete="onDeleteTask"
    />

    <CalendarView
      v-else-if="route.name === 'calendar'"
      :tasks="tasks"
      :projects="projects"
      :tags="tags"
      :sources="calendarSources"
      @edit-task="open({ name: 'edit-task', params: { id: $event.id } })"
      @toggle-task="onToggleTask"
    />

    <AnalyticsView v-else-if="route.name === 'analytics'" :projects="projects" />

    <!-- The list: the upcoming tasks, then the projects -->
    <template v-else>
      <ForecastStrip :forecast="workload" />
      <UpcomingPanel
        :tasks="tasks"
        :projects="projects"
        :settings="settingsStore.settings"
        @edit-task="open({ name: 'edit-task', params: { id: $event.id } })"
        @toggle-task="onToggleTask"
        @action="onTaskAction"
        @toggle-item="onToggleItem"
        @quick-add="onQuickAdd"
        @new-errand="open({ name: 'new-task', query: { kind: 'errand', ...($event ? { name: $event } : {}) } })"
      />

      <article v-if="projects.length === 0" class="empty">
        <h2>No projects yet</h2>
        <p>Create a project to start tracking its tasks and deliverables.</p>
        <button @click="open({ name: 'new-project' })">Create a project</button>
      </article>

      <template v-else>
        <div class="heading-row">
          <h2>Live projects</h2>
          <button
            v-if="visibleProjects.length"
            type="button"
            class="secondary outline compact toggle-all"
            @click="toggleAll"
          >
            {{ allExpanded ? 'Collapse all' : 'Expand all' }}
          </button>
        </div>

        <p v-if="liveProjects.length === 0">
          All projects are archived. <a :href="router.resolve({ name: 'new-project' }).href" @click.prevent="open({ name: 'new-project' })">
            Create a new one?
          </a>
        </p>

        <template v-else>
          <ListControls />
          <p v-if="visibleProjects.length === 0" class="no-match">
            No projects match these filters.
            <button type="button" class="secondary outline compact" @click="projectView.clearFilters()">Clear filters</button>
          </p>
        </template>

        <div class="project-grid">
          <ProjectTile
            v-for="project in visibleProjects"
            :key="project.id"
            :project="project"
            :tasks="tasks"
            :tags="tagsOf(project)"
            :pace="paceOf(project)"
            :expanded="expandedIds.has(project.id)"
            @update:expanded="setExpanded(project.id, $event)"
            @edit="open({ name: 'edit-project', params: { id: $event.id } })"
            @delivery-clash="onDeliveryClash"
            @edit-task="open({ name: 'edit-task', params: { id: $event.id } })"
            @toggle-task="onToggleTask"
          />
        </div>

        <details v-if="archivedProjects.length" class="archived">
          <summary>Archived projects ({{ archivedProjects.length }})</summary>
          <div class="project-grid">
            <ProjectTile
              v-for="project in archivedProjects"
              :key="project.id"
              :project="project"
              :tasks="tasks"
              :tags="tagsOf(project)"
              :expanded="expandedIds.has(project.id)"
              @update:expanded="setExpanded(project.id, $event)"
              @edit="open({ name: 'edit-project', params: { id: $event.id } })"
              @edit-task="open({ name: 'edit-task', params: { id: $event.id } })"
              @toggle-task="onToggleTask"
            />
          </div>
        </details>
      </template>

      <section class="unassigned" aria-labelledby="unassigned-heading">
        <div class="heading-row unassigned-heading">
          <h2 id="unassigned-heading">Unassigned</h2>
          <div v-if="unassigned.length" class="heading-actions">
            <button
              v-if="unassignedDone && !unassignedCollapsed"
              type="button"
              class="secondary outline compact done-toggle"
              aria-controls="unassigned-tasks"
              :aria-pressed="hideUnassignedDone"
              @click="hideUnassignedDone = !hideUnassignedDone"
            >
              {{ hideUnassignedDone ? `Show ${unassignedDone} done` : 'Hide done' }}
            </button>
            <button
              type="button"
              class="secondary outline compact collapse-toggle"
              aria-controls="unassigned-tasks"
              :aria-expanded="!unassignedCollapsed"
              @click="unassignedCollapsed = !unassignedCollapsed"
            >
              {{ unassignedCollapsed ? `Show all ${shownUnassigned.length}` : 'Hide' }}
            </button>
          </div>
        </div>
        <GoogleSync />
        <template v-if="unassigned.length">
          <ul v-show="!unassignedCollapsed" id="unassigned-tasks" class="plain-list">
            <TaskRow
              v-for="task in shownUnassigned"
              :key="task.id"
              :task="task"
              @edit="open({ name: 'edit-task', params: { id: $event.id } })"
              @toggle-completed="onToggleTask"
            />
          </ul>
          <p v-if="!unassignedCollapsed && shownUnassigned.length === 0" class="none">
            <small>All {{ unassigned.length }} are done.</small>
          </p>
        </template>
        <p v-else class="none"><small>Every task is in a project.</small></p>
      </section>
    </template>
  </section>
</template>

<style scoped>
.no-match {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.5rem 1rem;
  margin-top: 1.5rem;
}

.empty {
  text-align: center;
  padding-block: 3rem;
}

.project-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 20rem), 1fr));
  gap: 1rem;
  margin-top: 1.5rem;
}

.archived,
.unassigned {
  margin-top: 2.5rem;
  padding-top: 1.5rem;
  border-top: 1px solid var(--pico-muted-border-color);
}

.unassigned-heading {
  margin-bottom: 1rem;
}

.heading-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}

.none {
  margin: 0;
}

.none small {
  color: var(--pico-muted-color);
}

.archived summary {
  color: var(--pico-muted-color);
}
</style>
