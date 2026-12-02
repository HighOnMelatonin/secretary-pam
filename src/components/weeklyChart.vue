<script setup lang="ts">
// A small bar chart of one number per week, for the analytics view. Hand-written SVG drawn at the
// chart's real width (measured), so bars keep their rounded tops and labels stay readable on
// phones rather than being stretched. The numbers are also in a table under it, which is the
// chart's text alternative; hovering or focusing a week shows its value above the bars.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

const props = withDefaults(
  defineProps<{
    title: string // names the series, so a single series needs no legend
    weeks: string[] // Mondays
    values: (number | null)[] // one per week; null draws no bar ("–" in the table)
    max?: number // the top of the scale; the largest value when left out
    format?: (value: number) => string
  }>(),
  { max: undefined, format: (value: number) => String(value) },
)

const HEIGHT = 120
const TOP = 16 // room for the top value's label
const BOTTOM = 20 // room for the week labels
const GAP = 2 // surface between bars

const box = ref<HTMLElement>()
const width = ref(600) // until measured, and in tests, which have no layout
let observer: ResizeObserver | undefined

onMounted(() => {
  if (typeof ResizeObserver === 'undefined' || !box.value) return
  observer = new ResizeObserver(([entry]) => {
    if (entry && entry.contentRect.width > 0) width.value = entry.contentRect.width
  })
  observer.observe(box.value)
})
onBeforeUnmount(() => observer?.disconnect())

const top = computed(() => Math.max(props.max ?? 0, ...props.values.map((v) => v ?? 0), 1))
const plotHeight = HEIGHT - TOP - BOTTOM
const slot = computed(() => width.value / Math.max(props.weeks.length, 1))

const shortDate = (date: string) =>
  new Date(`${date}T00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })

// Every week labelled when there's room for it, otherwise every second or fourth, from the latest
const labelEvery = computed(() => {
  const fits = Math.max(1, Math.floor(width.value / 52))
  const n = props.weeks.length
  return n <= fits ? 1 : n <= fits * 2 ? 2 : 4
})

// A bar with a 4px rounded top on the baseline, as a path, so the bottom stays square
function barPath(x: number, w: number, h: number) {
  const r = Math.min(4, w / 2, h)
  const y = TOP + plotHeight - h
  const base = TOP + plotHeight
  return `M${x},${base}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${base}Z`
}

const bars = computed(() =>
  props.weeks.map((week, i) => {
    const value = props.values[i] ?? null
    const x = i * slot.value
    const w = Math.max(slot.value - GAP, 1)
    const h = value === null ? 0 : (value / top.value) * plotHeight
    const text = `Week of ${shortDate(week)}: ${value === null ? 'none' : props.format(value)}`
    const fromEnd = props.weeks.length - 1 - i
    return { week, value, x, w, h, text, label: fromEnd % labelEvery.value === 0 ? shortDate(week) : '' }
  }),
)

const active = ref<number | null>(null)
const readout = computed(() => (active.value === null ? '' : bars.value[active.value]?.text ?? ''))
</script>

<template>
  <figure class="weekly-chart">
    <figcaption>
      <span class="chart-title">{{ title }}</span>
      <span class="readout" aria-live="polite">{{ readout }}</span>
    </figcaption>
    <div ref="box" class="plot">
      <svg :width="width" :height="HEIGHT" :viewBox="`0 0 ${width} ${HEIGHT}`" role="img" :aria-label="`${title}, a bar chart; the numbers are in the table below`">
        <text class="axis" x="0" :y="TOP - 4">{{ format(top) }}</text>
        <line class="grid" x1="0" :x2="width" :y1="TOP" :y2="TOP" />
        <g v-for="(bar, i) in bars" :key="bar.week">
          <path v-if="bar.h > 0" class="bar" :class="{ active: active === i }" :d="barPath(bar.x, bar.w, bar.h)" />
          <!-- The hit target: the whole column, bigger than the bar -->
          <rect
            class="hit"
            :x="bar.x"
            y="0"
            :width="slot"
            :height="HEIGHT"
            @mouseenter="active = i"
            @mouseleave="active = null"
          >
            <title>{{ bar.text }}</title>
          </rect>
          <text v-if="bar.label" class="axis" :x="bar.x + bar.w / 2" :y="HEIGHT - 4" text-anchor="middle">{{ bar.label }}</text>
        </g>
        <line class="baseline" x1="0" :x2="width" :y1="TOP + plotHeight" :y2="TOP + plotHeight" />
      </svg>
    </div>
    <details class="numbers">
      <summary>Weekly numbers</summary>
      <table>
        <thead>
          <tr>
            <th scope="col">Week of</th>
            <th scope="col">{{ title }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="bar in bars" :key="bar.week">
            <td>{{ shortDate(bar.week) }}</td>
            <td>{{ bar.value === null ? '–' : format(bar.value) }}</td>
          </tr>
        </tbody>
      </table>
    </details>
  </figure>
</template>

<style scoped>
.weekly-chart {
  margin: 1rem 0;
}

figcaption {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 0.25rem 1rem;
  margin-bottom: 0.25rem;
  font-size: 0.875rem;
}

.chart-title {
  color: var(--pico-muted-color);
}

.plot {
  width: 100%;
  overflow: hidden;
}

svg {
  display: block;
}

.bar {
  fill: var(--pam-cream-muted);
}

.bar.active {
  fill: var(--pam-cream);
}

.hit {
  fill: transparent;
}

.axis {
  fill: var(--pico-muted-color);
  font-size: 11px;
}

.grid {
  stroke: var(--pam-cream-faint);
  stroke-dasharray: 2 3;
}

.baseline {
  stroke: var(--pam-green-line);
}

.numbers summary {
  font-size: 0.875rem;
  color: var(--pico-muted-color);
}

.numbers table {
  margin-top: 0.5rem;
  font-size: 0.875rem;
}
</style>
