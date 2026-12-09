<script setup lang="ts">
// Page for one project, using the whole width of the screen: its details and progress, its
// timeline, every task with its description, and its reference links. Each task links to its own
// page and its check mark marks it done or not done; the Edit buttons open the project's or a
// task's form, Export shares a copy of its tasks, Import project reads such a copy back in, and
// Import tasks, under the task list, adds tasks from a markdown roadmap.
import { computed } from 'vue'
import DeliveryPassed from './deliveryPassed.vue'
import ProjectExport from './projectExport.vue'
import ProjectImport from './projectImport.vue'
import ProjectTimeline from './projectTimeline.vue'
import RoadmapImport from './roadmapImport.vue'
import TaskRow from './taskRow.vue'
import type { ProjectForecast } from '@/types/forecast'
import { completionStatus, isOverdue as isProjectOverdue, resolveTasks, type Project } from '@/types/project'
import { safeHref } from '@/types/limits'
import { tagStyle, type Tag } from '@/types/tag'
import type { Task } from '@/types/task'
import type { UserSettings } from '@/types/settings'

const props = defineProps<{
  project: Project
  tasks: Task[] // all tasks; the project's own are looked up by id
  tags: Tag[] // the project's tags
  pace?: ProjectForecast | null // the forecast for the project, for the Delivery date passed flag
  capacity?: UserSettings['capacityMinutes'] // for Import tasks' dates
}>()

defineEmits<{
  edit: [project: Project]
  editTask: [task: Task]
  toggleTask: [task: Task]
  deliveryClash: [project: Project] // a new delivery date clashed; open the form with it
}>()

const today = new Date().toLocaleDateString('en-CA') // YYYY-MM-DD in local time
const isOverdue = computed(() => isProjectOverdue(props.project, props.tasks, today))
// Suggested links here from a delivery_passed reason, so the fixes are here as on the tile
const isPassed = computed(() => props.pace?.pace === 'passed')

const projectTasks = computed(() => resolveTasks(props.project, props.tasks))
const status = computed(() => completionStatus(props.project, props.tasks))
</script>

<template>
  <article class="project-page details-page">
    <RouterLink :to="{ name: 'dashboard' }" class="back-link">← Live projects</RouterLink>

    <header class="heading-row page-header">
      <h2>{{ project.name }}</h2>
      <div class="page-actions">
        <button type="button" class="secondary outline" @click="$emit('edit', project)">Edit</button>
        <ProjectExport :project="project" :tasks="tasks" />
        <ProjectImport :project="project" :tasks="tasks" />
      </div>
    </header>

    <div class="meta">
      <span v-for="tag in tags" :key="tag.id" class="tag project-tag" :style="tagStyle(tag)">{{ tag.name }}</span>
      <span class="tag" :class="`priority-${project.priority}`">{{ project.priority }}</span>
      <DeliveryPassed
        v-if="isPassed"
        :project="project"
        :reason="pace!.paceReason"
        @clash="$emit('deliveryClash', $event)"
      />
      <span v-else-if="isOverdue" class="tag overdue">overdue</span>
      <small>Due {{ project.deliveryDate ?? 'whenever' }}</small>
    </div>

    <div class="progress">
      <progress :value="status.completed" :max="status.total || 1" />
      <small>{{ status.completed }} of {{ status.total }} tasks completed</small>
    </div>

    <p v-if="project.description" class="description">{{ project.description }}</p>

    <section class="timeline-section">
      <h3 class="section-heading">Timeline</h3>
      <ProjectTimeline :tasks="projectTasks" :delivery-date="project.deliveryDate" />
    </section>

    <div class="columns" :class="{ 'with-links': project.links.length }">
      <section>
        <h3 class="section-heading">Tasks</h3>
        <ul v-if="projectTasks.length" class="plain-list">
          <TaskRow
            v-for="task in projectTasks"
            :key="task.id"
            :task="task"
            show-description
            @edit="$emit('editTask', task)"
            @toggle-completed="$emit('toggleTask', task)"
          />
        </ul>
        <p v-else><small>No tasks in this project yet.</small></p>
        <RoadmapImport :project="project" :project-tasks="projectTasks" :capacity="capacity" save-now />
      </section>

      <section v-if="project.links.length">
        <h3 class="section-heading">Reference links</h3>
        <ul class="plain-list">
          <li v-for="link in project.links" :key="link.url">
            <a :href="safeHref(link.url)" target="_blank" rel="noopener noreferrer">{{ link.label }}</a>
          </li>
        </ul>
      </section>
    </div>
  </article>
</template>

<style scoped>
/* Edit, Export and Import, together at the end of the title */
.page-actions {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 0.5rem;
}

.page-actions > button {
  width: auto;
  margin: 0;
}

.progress {
  max-width: 32rem;
  margin-bottom: 1rem;
}

.progress progress {
  margin-bottom: 0.25rem;
}

.progress small {
  color: var(--pico-muted-color);
}

.timeline-section {
  min-width: 0; /* so a long timeline scrolls inside the page instead of widening it */
}

/* Tasks beside the reference links on wide screens, above them on narrow ones (.columns and
   the sections are styled with the task page's, as .details-page in main.css) */
@media (min-width: 768px) {
  .columns.with-links {
    grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);
  }
}
</style>
