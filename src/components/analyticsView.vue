<script setup lang="ts">
// The analytics view at /analytics (README, "Analytics"): task completion rate, deadlines met and
// deadline extensions over the last few weeks, from GET /api/analytics. Numbers and tables come
// first; each section's weekly chart is there to support them. The range (?weeks=) and project
// (?project=) are kept in the address, so a view can be bookmarked or shared between tabs.
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import * as api from '@/api'
import WeeklyChart from './weeklyChart.vue'
import {
  ANALYTICS_WEEKS,
  DEFAULT_ANALYTICS_WEEKS,
  rangeForWeeks,
  type Analytics,
  type AnalyticsWeeks,
} from '@/types/analytics'
import { localToday } from '@/types/calendar'
import { isArchived, type Project } from '@/types/project'

const props = defineProps<{ projects: Project[] }>()

const route = useRoute()
const router = useRouter()

const weeks = computed<AnalyticsWeeks>(() => {
  const asked = Number(route.query.weeks)
  return (ANALYTICS_WEEKS as readonly number[]).includes(asked) ? (asked as AnalyticsWeeks) : DEFAULT_ANALYTICS_WEEKS
})
const projectId = computed(() => (typeof route.query.project === 'string' ? route.query.project : ''))

// Replaces rather than pushes, so changing the filters doesn't fill the back button's history
function setQuery(changes: Record<string, string | undefined>) {
  const query = { ...route.query, ...changes }
  for (const key of Object.keys(changes)) if (!changes[key]) delete query[key]
  router.replace({ query })
}

const liveProjects = computed(() => props.projects.filter((p) => !isArchived(p)).sort(byName))
const archivedProjects = computed(() => props.projects.filter(isArchived).sort(byName))
function byName(a: Project, b: Project) {
  return a.name.localeCompare(b.name)
}

const data = ref<Analytics | null>(null)
const loading = ref(true)
const error = ref<string | null>(null)
// Only the latest request's answer is shown, if the filters change while one is on its way
let latest = 0

async function load() {
  const request = ++latest
  loading.value = true
  error.value = null
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    const result = await api.analytics({ ...rangeForWeeks(localToday(), weeks.value), tz, projectId: projectId.value || undefined })
    if (request === latest) data.value = result
  } catch (e) {
    if (request === latest) error.value = `Couldn't load the analytics: ${e instanceof Error ? e.message : String(e)}`
  } finally {
    if (request === latest) loading.value = false
  }
}
watch([weeks, projectId], load, { immediate: true })

const longDate = (date: string) =>
  new Date(`${date}T00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const percent = (value: number) => `${value}%`

// Whether the range starts before history did, so its early weeks are empty for that reason
const startsBeforeHistory = computed(() => {
  const started = data.value?.historyStartedOn
  return started !== null && started !== undefined && started > data.value!.from
})

const completion = computed(() => data.value?.completion)
const deadlines = computed(() => data.value?.deadlines)
const extensions = computed(() => data.value?.extensions)
const judgedCount = computed(() => {
  const t = deadlines.value?.total
  return t ? t.onTime + t.late + t.noDate : 0
})
</script>

<template>
  <section class="analytics" aria-labelledby="analytics-heading">
    <div class="heading-row">
      <h2 id="analytics-heading">Analytics</h2>
    </div>

    <div class="toolbar">
      <label>
        Range
        <select :value="weeks" @change="setQuery({ weeks: ($event.target as HTMLSelectElement).value })">
          <option v-for="n in ANALYTICS_WEEKS" :key="n" :value="n">Last {{ n }} weeks</option>
        </select>
      </label>
      <label>
        Project
        <select :value="projectId" @change="setQuery({ project: ($event.target as HTMLSelectElement).value || undefined })">
          <option value="">All projects</option>
          <optgroup v-if="liveProjects.length" label="Live">
            <option v-for="p in liveProjects" :key="p.id" :value="p.id">{{ p.name }}</option>
          </optgroup>
          <optgroup v-if="archivedProjects.length" label="Archived">
            <option v-for="p in archivedProjects" :key="p.id" :value="p.id">{{ p.name }}</option>
          </optgroup>
        </select>
      </label>
    </div>

    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-if="loading && !data" aria-busy="true">Loading the analytics…</p>

    <template v-if="data">
      <p v-if="data.historyStartedOn === null" class="history-note">
        Nothing has been logged yet. Pam starts counting from your next change.
      </p>
      <p v-else-if="startsBeforeHistory" class="history-note">
        History started on {{ longDate(data.historyStartedOn) }}; nothing logged before that.
      </p>

      <!-- Task completion rate -->
      <section class="metric" aria-labelledby="completion-heading">
        <h3 id="completion-heading" class="section-heading">Tasks done</h3>
        <p class="headline">
          {{ plural(completion!.total.completed, 'task') }} done<span class="sub">, {{ completion!.total.reopened }} reopened</span>
        </p>
        <p v-if="completion!.total.completed + completion!.total.reopened === 0" class="none">No project tasks ticked off in this range.</p>
        <template v-else>
          <WeeklyChart title="Tasks done" :weeks="data.weeks" :values="completion!.weekly.map((w) => w.completed)" />
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">Project</th>
                  <th scope="col" class="num">Done</th>
                  <th scope="col" class="num">Reopened</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="p in completion!.byProject" :key="p.projectId ?? ''">
                  <th scope="row">{{ p.name }}<small v-if="p.archived" class="archived"> archived</small></th>
                  <td class="num">{{ p.completed }}</td>
                  <td class="num">{{ p.reopened }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>
      </section>

      <!-- Deadlines met -->
      <section class="metric" aria-labelledby="deadlines-heading">
        <h3 id="deadlines-heading" class="section-heading">Deadlines met</h3>
        <p class="headline">
          <template v-if="deadlines!.total.onTimePercent !== null">{{ deadlines!.total.onTimePercent }}% on time</template>
          <template v-else>No due dates to meet</template>
        </p>
        <p v-if="judgedCount" class="detail">
          {{ deadlines!.total.onTime }} on time, {{ deadlines!.total.late }} late, {{ deadlines!.total.noDate }} with no due date
        </p>
        <p v-if="judgedCount === 0" class="none">No project tasks ticked off in this range.</p>
        <template v-else>
          <WeeklyChart
            title="On time"
            :weeks="data.weeks"
            :values="deadlines!.weekly.map((w) => w.onTimePercent)"
            :max="100"
            :format="percent"
          />
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">Project</th>
                  <th scope="col" class="num">On time</th>
                  <th scope="col" class="num">Late</th>
                  <th scope="col" class="num">No date</th>
                  <th scope="col" class="num">On time %</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="p in deadlines!.byProject" :key="p.projectId ?? ''">
                  <th scope="row">{{ p.name }}<small v-if="p.archived" class="archived"> archived</small></th>
                  <td class="num">{{ p.onTime }}</td>
                  <td class="num">{{ p.late }}</td>
                  <td class="num">{{ p.noDate }}</td>
                  <td class="num">{{ p.onTimePercent === null ? '–' : `${p.onTimePercent}%` }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>

        <h4 class="subheading">Projects completed</h4>
        <p v-if="deadlines!.projects.items.length === 0" class="none">No projects completed in this range.</p>
        <template v-else>
          <p>
            {{ plural(deadlines!.projects.items.length, 'project') }} completed<template v-if="deadlines!.projects.total.onTimePercent !== null">,
              {{ deadlines!.projects.total.onTimePercent }}% by their delivery date</template>.
          </p>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">Project</th>
                  <th scope="col">Completed</th>
                  <th scope="col">Delivery date</th>
                  <th scope="col">Result</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="item in deadlines!.projects.items" :key="`${item.projectId}:${item.doneOn}`">
                  <th scope="row">{{ item.name }}</th>
                  <td>{{ longDate(item.doneOn) }}</td>
                  <td>{{ item.deadline ? longDate(item.deadline) : '–' }}</td>
                  <td>{{ item.status }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>
      </section>

      <!-- Deadline extensions -->
      <section class="metric" aria-labelledby="extensions-heading">
        <h3 id="extensions-heading" class="section-heading">Deadline extensions</h3>
        <p class="headline">
          {{ plural(extensions!.total.count, 'extension') }}, +{{ plural(extensions!.total.daysAdded, 'day') }}
        </p>
        <p v-if="extensions!.total.count" class="detail">
          {{ plural(extensions!.total.taskCount, 'due date') }} (+{{ extensions!.total.taskDays }}),
          {{ plural(extensions!.total.deliveryCount, 'delivery date') }} (+{{ extensions!.total.deliveryDays }})
        </p>
        <p v-if="extensions!.total.count === 0" class="none">No due dates or delivery dates moved later in this range.</p>
        <template v-else>
          <WeeklyChart title="Extensions" :weeks="data.weeks" :values="extensions!.weekly.map((w) => w.count)" />
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">Project</th>
                  <th scope="col" class="num">Extensions</th>
                  <th scope="col" class="num">Days added</th>
                  <th scope="col" class="num">Due dates</th>
                  <th scope="col" class="num">Delivery dates</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="p in extensions!.byProject" :key="p.projectId ?? ''">
                  <th scope="row">{{ p.name }}<small v-if="p.archived" class="archived"> archived</small></th>
                  <td class="num">{{ p.count }}</td>
                  <td class="num">+{{ p.daysAdded }}</td>
                  <td class="num">{{ p.taskCount }}</td>
                  <td class="num">{{ p.deliveryCount }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>
      </section>

      <p class="footnote">
        <small>
          Counts project tasks only: errands, tasks imported from Google Calendar and start-date changes are left out. Weeks start on
          Monday, in your time zone ({{ data.timeZone }}).
        </small>
      </p>
    </template>
  </section>
</template>

<style scoped>
.toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 1.5rem;
  margin-block: 1rem 1.5rem;
}

.toolbar label {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin: 0;
}

.toolbar select {
  width: auto;
  margin: 0;
}

.history-note,
.none,
.footnote,
.archived {
  color: var(--pico-muted-color);
}

.metric {
  margin-top: 2rem;
  padding-top: 1.5rem;
  border-top: 1px solid var(--pico-muted-border-color);
}

.headline {
  margin-bottom: 0.5rem;
  font-size: 1.75rem;
  line-height: 1.25;
}

.headline .sub,
.detail {
  font-size: 1rem;
  color: var(--pico-muted-color);
}

.detail {
  margin-top: -0.25rem;
}

.subheading {
  margin-top: 1.5rem;
  font-size: 1rem;
}

.table-wrap {
  overflow-x: auto;
}

.num {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.footnote {
  margin-top: 2rem;
}
</style>
