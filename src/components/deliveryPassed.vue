<script setup lang="ts">
// The flag for a live project whose delivery date has passed with open work left (the forecast's
// 'passed' pace), on its tile and its page, with the two fixes: New date… saves a new delivery
// date and Clear date takes it away, each changing nothing else about the project. Its undated
// tasks inherit the passed date and stay in Do now until one of these is done.
//
// A new date can clash with a task due after it. The Worker refuses that (ApiConflict), and the
// project form, which offers the fixes for clashes, is opened instead with the new date in it.
import { ref } from 'vue'
import { ApiConflict } from '@/api'
import { localToday } from '@/types/calendar'
import { PACE_LABELS } from '@/types/forecast'
import type { Project } from '@/types/project'
import type { Sentence } from '@/types/sentence'
import { useProjectList } from '@/stores/projectList'

const props = defineProps<{
  project: Project
  reason?: Sentence | null // the pace reason, for the flag's tooltip
}>()

const emit = defineEmits<{
  // The project with the new date that clashed, for the project form to open with
  clash: [project: Project]
}>()

const projectList = useProjectList()

const picking = ref(false)
const date = ref('')
const saving = ref(false)
const error = ref<string | null>(null)

function startPicking() {
  date.value = ''
  error.value = null
  picking.value = true
}

async function save(deliveryDate: string | null) {
  error.value = null
  saving.value = true
  try {
    await projectList.saveProject({ project: { ...props.project, deliveryDate } })
    picking.value = false
  } catch (e) {
    if (e instanceof ApiConflict && deliveryDate !== null) emit('clash', { ...props.project, deliveryDate })
    else error.value = `Couldn't save the delivery date: ${e instanceof Error ? e.message : String(e)}`
  } finally {
    saving.value = false
  }
}

function saveDate() {
  if (date.value) save(date.value)
}

function clearDate() {
  const asked = `Clear the delivery date of "${props.project.name}"? Its tasks with no due date of their own will then have no deadline.`
  if (confirm(asked)) save(null)
}
</script>

<template>
  <!-- Its clicks stay here, so using it on a tile doesn't open or close the tile -->
  <span class="delivery-passed" @click.stop>
    <span class="tag pace pace-passed" :title="reason?.text">
      {{ PACE_LABELS.passed }}<span v-if="reason" class="sr-only"> ({{ reason.text }})</span>
    </span>
    <form v-if="picking" class="new-date" @submit.prevent="saveDate">
      <input
        v-model="date"
        type="date"
        :min="localToday()"
        required
        :aria-label="`New delivery date for ${project.name}`"
        :disabled="saving"
      />
      <button type="submit" class="compact" :disabled="saving || !date" :aria-busy="saving">Save</button>
      <button type="button" class="secondary outline compact" :disabled="saving" @click="picking = false">Cancel</button>
    </form>
    <template v-else>
      <button type="button" class="secondary outline compact" :disabled="saving" @click="startPicking">New date…</button>
      <button type="button" class="secondary outline compact" :disabled="saving" @click="clearDate">Clear date</button>
    </template>
    <small v-if="error" class="error" role="alert">{{ error }}</small>
  </span>
</template>

<style scoped>
.delivery-passed,
.new-date {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.25rem 0.5rem;
  margin: 0;
}

.delivery-passed button,
.new-date input {
  width: auto;
  margin: 0;
}

.new-date input {
  padding-block: 0.15rem;
  height: auto;
}

/* Coral, as for behind: the loudest of the pace badges */
.tag.pace-passed {
  border-color: var(--pam-coral);
  color: var(--pam-cream);
}
</style>
