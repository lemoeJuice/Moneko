<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { categories, getCategory } from '../constants/categories'
import UiIcon, { type IconName } from '../components/UiIcon.vue'
import { useExpenseStore } from '../stores/expenseStore'
import { useSettingsStore } from '../stores/settingsStore'
import { formatMoney } from '../utils/currency'
import { dateKeyFromOffset, dateKeyToDate, formatDateHeading, formatShortDate, toDateKey } from '../utils/date'
import { countPeriodDays, getDefaultPeriodRange, getMaxPeriodEnd, getMinPeriodStart, isPeriodRangeValid, shiftPeriodEndpoint } from '../utils/period'
import { computeCategoryDailyAverage, getPeriodSubscriptionEntries, getSubscriptionDayAmount } from '../utils/stats'
import type { CategoryId, Expense } from '../types'

interface ChartSegment {
  categoryId: CategoryId
  amount: number
}

interface ChartDay {
  key: string
  total: number
  segments: ChartSegment[]
}

function getChartScaleMax(value: number): number {
  if (value <= 5) return 5

  const magnitude = 10 ** Math.floor(Math.log10(value))
  const normalized = value / magnitude
  const step = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10
  return step * magnitude
}

const emit = defineEmits<{ edit: [expense: Expense] }>()
const expenseStore = useExpenseStore()
const settingsStore = useSettingsStore()
const initialRange = getDefaultPeriodRange(settingsStore.periodStartDay)
const pickerStartKey = ref(initialRange.cycleStartKey)
const pickerEndKey = ref(initialRange.cycleEndKey)
const selectedDayKey = ref<string>()
const cycleDirection = ref<-1 | 1>(1)

const chartWidth = ref(360)
const chartWrap = ref<HTMLElement | null>(null)
let resizeObserver: ResizeObserver | undefined
const chartTop = 19
const chartBottom = 204
const chartLeft = 38
const chartRight = 10
const chartHeight = chartBottom - chartTop

const rangeIsInvalid = computed(() => pickerStartKey.value > pickerEndKey.value)
const todayKey = toDateKey()
const statsStartKey = computed(() => {
  if (rangeIsInvalid.value) return pickerStartKey.value

  const firstRecordKey = expenseStore.expenses
    .map((expense) => toDateKey(expense.timestamp))
    .filter((key) => key >= pickerStartKey.value && key <= pickerEndKey.value)
    .sort()[0]

  return firstRecordKey ?? pickerStartKey.value
})
const statsEndKey = computed(() => pickerEndKey.value < todayKey ? pickerEndKey.value : todayKey)
const statsRangeIsInvalid = computed(() => statsStartKey.value > statsEndKey.value)
const rangeDays = computed(() => statsRangeIsInvalid.value ? 0 : countPeriodDays(statsStartKey.value, statsEndKey.value))
const averageEndKey = computed(() => statsEndKey.value >= todayKey ? dateKeyFromOffset(-1) : statsEndKey.value)
const averageDays = computed(() => {
  if (statsRangeIsInvalid.value || averageEndKey.value < statsStartKey.value) return 0
  return countPeriodDays(statsStartKey.value, averageEndKey.value)
})

const periodSubscriptions = computed(() => {
  if (statsRangeIsInvalid.value) return []
  return getPeriodSubscriptionEntries(expenseStore.expenses, statsStartKey.value, statsEndKey.value)
})

const chartDays = computed<ChartDay[]>(() => {
  if (statsRangeIsInvalid.value) return []

  const result: ChartDay[] = []
  const startDate = dateKeyToDate(statsStartKey.value)
  startDate.setHours(12, 0, 0, 0)
  const startTimestamp = startDate.getTime()
  for (let index = 0; index < rangeDays.value; index += 1) {
    const key = dateKeyFromOffset(index, startTimestamp)
    const dailyExpenses = expenseStore.expenses.filter(
      (expense) => expense.categoryId !== 'subscription' && !expense.isOneOff && toDateKey(expense.timestamp) === key
    )
    const subscriptionDayAmount = getSubscriptionDayAmount(periodSubscriptions.value, key)
    const segments = categories
      .map((category) => {
        const amount = category.id === 'subscription'
          ? subscriptionDayAmount
          : dailyExpenses
              .filter((expense) => expense.categoryId === category.id)
              .reduce((sum, expense) => sum + expense.amount, 0)
        return { categoryId: category.id, amount }
      })
      .filter((segment) => segment.amount > 0)
    result.push({ key, total: segments.reduce((sum, segment) => sum + segment.amount, 0), segments })
  }
  return result
})

const chartScaleMax = computed(() => getChartScaleMax(Math.max(0, ...chartDays.value.map((day) => day.total))))
const periodTotal = computed(() => chartDays.value.reduce((sum, day) => sum + day.total, 0))
const selectedDay = computed(() => chartDays.value.find((day) => day.key === selectedDayKey.value))
const periodStartKey = statsStartKey
const periodEndKey = statsEndKey

const periodOneOffs = computed(() => expenseStore.expenses
  .filter((expense) => expense.categoryId !== 'subscription' && expense.isOneOff)
  .filter((expense) => {
    const key = toDateKey(expense.timestamp)
    return key >= periodStartKey.value && key <= periodEndKey.value
  })
  .sort((a, b) => b.timestamp - a.timestamp))
const oneOffTotal = computed(() => periodOneOffs.value.reduce((sum, expense) => sum + expense.amount, 0))

const expensesInAvgWindow = computed(() => {
  if (averageDays.value <= 0) return []
  return expenseStore.expenses.filter((expense) => {
    if (expense.categoryId === 'subscription') return false
    const key = toDateKey(expense.timestamp)
    return key >= statsStartKey.value && key <= averageEndKey.value
  })
})

const subscriptionPeriodTotal = computed(() => periodSubscriptions.value.reduce((sum, entry) => sum + entry.periodAmount, 0))
const subscriptionAverageTotal = computed(() => chartDays.value
  .filter((day) => day.key <= averageEndKey.value)
  .reduce((sum, day) => sum + (day.segments.find((segment) => segment.categoryId === 'subscription')?.amount ?? 0), 0))
const subscriptionDailyAverage = computed(() => averageDays.value > 0 ? subscriptionAverageTotal.value / averageDays.value : 0)

const categoryStats = computed(() => categories.map((category) => {
  const total = chartDays.value.reduce((sum, day) => sum + (day.segments.find((segment) => segment.categoryId === category.id)?.amount ?? 0), 0)
  if (category.id === 'subscription') {
    return {
      category,
      total,
      average: subscriptionDailyAverage.value,
      crowdOutCount: 0
    }
  }
  const metrics = computeCategoryDailyAverage(expensesInAvgWindow.value, category.id, averageDays.value)
  const crowdOutCount = metrics.regularCount > 0 && metrics.totalCount > metrics.regularCount
    ? metrics.totalCount - metrics.regularCount
    : 0
  return {
    category,
    total,
    average: metrics.average,
    crowdOutCount
  }
}))

const dailyCostAverage = computed(() => categoryStats.value.reduce((sum, stat) => sum + stat.average, 0))
const regularDailyAverage = computed(() => Math.max(0, dailyCostAverage.value - subscriptionDailyAverage.value))

function resetDefaultRange(): void {
  const range = getDefaultPeriodRange(settingsStore.periodStartDay)
  pickerStartKey.value = range.cycleStartKey
  pickerEndKey.value = range.cycleEndKey
  selectedDayKey.value = undefined
}

function changePickerRange(endpoint: 'start' | 'end'): void {
  if (!pickerStartKey.value || !pickerEndKey.value || isPeriodRangeValid(pickerStartKey.value, pickerEndKey.value)) return

  if (endpoint === 'start') {
    pickerEndKey.value = getMaxPeriodEnd(pickerStartKey.value)
  } else {
    pickerStartKey.value = getMinPeriodStart(pickerEndKey.value)
  }
}

function shiftCycle(direction: -1 | 1): void {
  cycleDirection.value = direction
  pickerStartKey.value = shiftPeriodEndpoint(pickerStartKey.value, direction, 'start')
  pickerEndKey.value = shiftPeriodEndpoint(pickerEndKey.value, direction, 'end')
  selectedDayKey.value = undefined
}

function toggleSelectedDay(key: string): void {
  selectedDayKey.value = selectedDayKey.value === key ? undefined : key
}

watch([pickerStartKey, pickerEndKey], () => { selectedDayKey.value = undefined })
watch(() => settingsStore.periodStartDay, resetDefaultRange)

onMounted(() => {
  if (!chartWrap.value) return
  resizeObserver = new ResizeObserver(([entry]) => {
    const width = entry?.contentRect.width
    if (width) chartWidth.value = width
  })
  resizeObserver.observe(chartWrap.value)
})

onBeforeUnmount(() => resizeObserver?.disconnect())

function barSlot(): number {
  return (chartWidth.value - chartLeft - chartRight) / rangeDays.value
}

function barX(index: number): number {
  const slot = barSlot()
  const width = Math.max(4, Math.min(21, slot * .68))
  return chartLeft + index * slot + (slot - width) / 2
}

function barWidth(): number {
  const slot = barSlot()
  return Math.max(4, Math.min(21, slot * .68))
}

function segmentY(day: ChartDay, segment: ChartSegment): number {
  let consumed = 0
  for (const current of day.segments) {
    if (current.categoryId === segment.categoryId) break
    consumed += current.amount
  }
  return chartBottom - ((consumed + segment.amount) / chartScaleMax.value) * chartHeight
}

function segmentHeight(segment: ChartSegment): number {
  return (segment.amount / chartScaleMax.value) * chartHeight
}

function shouldShowDateLabel(index: number): boolean {
  if (rangeDays.value <= 10) return true
  const interval = rangeDays.value <= 31 ? 5 : Math.ceil(rangeDays.value / 6)
  return index % interval === 0 || index === rangeDays.value - 1
}

function chartTick(ratio: number): string {
  return formatMoney(Math.round(chartScaleMax.value * ratio))
}

</script>

<template>
  <div>
      <div class="stats-date-range" aria-label="统计时间范围">
      <label class="range-field">
        <input v-model="pickerStartKey" type="date" aria-label="开始日期" @change="changePickerRange('start')" />
      </label>
      <span class="range-separator">至</span>
      <label class="range-field">
        <input v-model="pickerEndKey" type="date" aria-label="结束日期" @change="changePickerRange('end')" />
      </label>
    </div>
    <p v-if="rangeIsInvalid" class="range-error">结束日期需要晚于开始日期</p>

    <section class="card chart-card">
      <div class="chart-heading">
        <div>
          <div class="chart-metrics">
            <div class="chart-metric">
              <span class="chart-metric-label">日常支出</span>
              <strong class="chart-total">{{ formatMoney(Math.round(periodTotal)) }}</strong>
            </div>
            <div class="chart-metric one-off-metric">
              <span class="chart-metric-label">一次性</span>
              <strong>{{ formatMoney(oneOffTotal) }}</strong>
            </div>
          </div>
          <p class="section-subtitle">含日常支出与订阅摊销，按天堆叠</p>
        </div>
        <span class="period-cycle-actions" aria-label="切换统计周期">
          <button class="icon-button" type="button" aria-label="上一个周期" @click="shiftCycle(-1)">
            <UiIcon name="chevron-left" :size="15" :stroke-width="2.3" />
          </button>
          <button class="icon-button" type="button" aria-label="下一个周期" @click="shiftCycle(1)">
            <UiIcon name="chevron-right" :size="15" :stroke-width="2.3" />
          </button>
        </span>
      </div>

      <div ref="chartWrap" class="chart-wrap">
        <Transition :name="cycleDirection > 0 ? 'chart-cycle-next' : 'chart-cycle-prev'" mode="out-in">
          <svg
            :key="`${statsStartKey}-${statsEndKey}`"
            class="chart-svg"
            :viewBox="`0 0 ${chartWidth} 240`"
            preserveAspectRatio="none"
            role="img"
            aria-label="日常支出分类堆叠柱状图"
          >
            <g v-for="ratio in [0, .5, 1]" :key="ratio">
              <line class="chart-grid-line" :x1="chartLeft" :x2="chartWidth - chartRight" :y1="chartBottom - ratio * chartHeight" :y2="chartBottom - ratio * chartHeight" />
              <text class="chart-axis-label" x="2" :y="chartBottom - ratio * chartHeight + 4">{{ chartTick(ratio) }}</text>
            </g>
            <g
              v-for="(day, index) in chartDays"
              :key="day.key"
              class="chart-bar"
              :class="{ selected: selectedDay?.key === day.key }"
              role="button"
              tabindex="0"
              @click="toggleSelectedDay(day.key)"
              @keydown.enter="toggleSelectedDay(day.key)"
            >
              <rect
                class="chart-hit-area"
                :class="{ selected: selectedDay?.key === day.key }"
                :x="barX(index) - 2"
                :y="chartTop"
                :width="barWidth() + 4"
                :height="chartBottom - chartTop"
                rx="4"
              />
              <rect
                v-for="segment in day.segments"
                :key="segment.categoryId"
                :x="barX(index)"
                :y="segmentY(day, segment)"
                :width="barWidth()"
                :height="segmentHeight(segment)"
                :fill="getCategory(segment.categoryId).color"
                rx="1.5"
              />
              <text v-if="shouldShowDateLabel(index)" class="chart-date-label" :x="barX(index) + barWidth() / 2" y="225" text-anchor="middle">{{ formatShortDate(day.key) }}</text>
            </g>
          </svg>
        </Transition>
      </div>

      <Transition name="chart-tip" mode="out-in">
        <div v-if="selectedDay" :key="selectedDay.key" class="chart-tip">
          <div class="chart-tip-head">
            <span>{{ formatDateHeading(selectedDay.key) }}</span>
            <span class="chart-tip-total">{{ formatMoney(Math.round(selectedDay.total)) }}</span>
          </div>
          <div v-if="selectedDay.segments.length > 0" class="chart-tip-categories">
            <span v-for="segment in selectedDay.segments" :key="segment.categoryId" class="chart-tip-category">
              <span class="tip-category-icon" :style="{ color: getCategory(segment.categoryId).color }">
                <UiIcon :name="getCategory(segment.categoryId).icon as IconName" :size="13" :stroke-width="2.2" />
              </span>
              <span>{{ getCategory(segment.categoryId).label }}</span>
              <b>{{ formatMoney(Math.round(segment.amount)) }}</b>
            </span>
          </div>
          <span v-else class="chart-tip-category">这一天没有常规消费</span>
        </div>
      </Transition>
    </section>

    <section class="card summary-card section-block">
      <div class="average-hero">
        <div>
          <div class="average-label">平均每日生活成本</div>
          <div class="average-value">{{ formatMoney(Math.round(dailyCostAverage), true) }}<span class="average-unit">/ 天</span></div>
        </div>
        <div class="summary-caption">
          按 {{ averageDays }} 个自然日计算<br />
          日常 {{ formatMoney(Math.round(regularDailyAverage)) }} + 订阅 {{ formatMoney(Math.round(subscriptionDailyAverage)) }}
        </div>
      </div>
      <div class="summary-table">
        <div class="summary-row header"><span>分类</span><span class="summary-amount">日均</span><span class="summary-amount">周期累计</span></div>
        <template v-for="stat in categoryStats" :key="stat.category.id">
          <div v-if="stat.total > 0 || stat.average > 0" class="summary-row">
            <span class="summary-category">
              <span class="summary-category-icon" :style="{ color: stat.category.color, backgroundColor: stat.category.softColor }">
                <UiIcon :name="stat.category.icon as IconName" :size="13" :stroke-width="2.2" />
              </span>
              <span>{{ stat.category.label }}</span>
              <span v-if="stat.crowdOutCount > 0" class="crowd-out-pill">+{{ stat.crowdOutCount }}</span>
            </span>
            <span class="summary-amount">{{ formatMoney(Math.round(stat.average)) }}</span>
            <span class="summary-amount">{{ formatMoney(Math.round(stat.total)) }}</span>
          </div>
        </template>
      </div>
    </section>

    <section class="card one-off-card section-block">
      <div class="section-header">
        <div>
          <h2 class="section-title">订阅摊销</h2>
          <p class="section-subtitle">从记账日起向后平摊一个月，按天计入生活成本</p>
        </div>
      </div>
      <div class="sub-total">{{ formatMoney(Math.round(subscriptionPeriodTotal), true) }}</div>
      <button v-for="entry in periodSubscriptions" :key="entry.expense.id" class="one-off-row" type="button" @click="emit('edit', entry.expense)">
        <span class="one-off-date">{{ formatShortDate(entry.startKey) }}</span>
        <span class="one-off-description">
          <strong class="one-off-title">
            <span class="one-off-icon-wrap" :style="{ color: getCategory(entry.expense.categoryId).color, backgroundColor: getCategory(entry.expense.categoryId).softColor }">
              <UiIcon :name="getCategory(entry.expense.categoryId).icon as IconName" :size="13" :stroke-width="2.2" />
            </span>
            <span>{{ entry.expense.note || '月度订阅' }}</span>
          </strong>
          <span>{{ formatShortDate(entry.startKey) }} – {{ formatShortDate(entry.endKey) }} · 日均 {{ formatMoney(Math.round(entry.dailyAmount)) }} · 原额 {{ formatMoney(entry.expense.amount) }}</span>
        </span>
        <span class="sub-amount">{{ formatMoney(Math.round(entry.periodAmount)) }}</span>
      </button>
      <div v-if="periodSubscriptions.length === 0" class="empty-state">这个周期没有生效的订阅摊销</div>
    </section>

    <section class="card one-off-card section-block">
      <div class="section-header">
        <div>
          <h2 class="section-title">一次性支出</h2>
          <p class="section-subtitle">不参与日常生活成本计算</p>
        </div>
      </div>
      <div class="one-off-total">{{ formatMoney(oneOffTotal, true) }}</div>
      <button v-for="expense in periodOneOffs" :key="expense.id" class="one-off-row" type="button" @click="emit('edit', expense)">
        <span class="one-off-date">{{ formatShortDate(toDateKey(expense.timestamp)) }}</span>
        <span class="one-off-description">
          <strong class="one-off-title">
            <span class="one-off-icon-wrap" :style="{ color: getCategory(expense.categoryId).color, backgroundColor: getCategory(expense.categoryId).softColor }">
              <UiIcon :name="getCategory(expense.categoryId).icon as IconName" :size="13" :stroke-width="2.2" />
            </span>
            <span>{{ getCategory(expense.categoryId).label }}</span>
          </strong>
          <span v-if="expense.note">{{ expense.note }}</span>
        </span>
        <span class="one-off-amount">{{ formatMoney(expense.amount) }}</span>
      </button>
      <div v-if="periodOneOffs.length === 0" class="empty-state">这个周期还没有一次性支出</div>
    </section>
  </div>
</template>

<style scoped>
.chart-hit-area { fill: transparent; transition: fill .18s ease; }
.chart-hit-area.selected { fill: rgba(85, 163, 218, 0.12); }
.chart-cycle-next-enter-active,
.chart-cycle-next-leave-active,
.chart-cycle-prev-enter-active,
.chart-cycle-prev-leave-active {
  transition: opacity .16s ease, transform .16s ease;
}
.chart-cycle-next-enter-from,
.chart-cycle-prev-leave-to {
  opacity: 0;
  transform: translateX(10px);
}
.chart-cycle-next-leave-to,
.chart-cycle-prev-enter-from {
  opacity: 0;
  transform: translateX(-10px);
}
.chart-tip-enter-active { transition: opacity .16s ease, transform .16s ease; }
.chart-tip-leave-active { transition: opacity .12s ease, transform .12s ease; }
.chart-tip-enter-from,
.chart-tip-leave-to {
  opacity: 0;
  transform: translateY(4px);
}
.chart-tip-category { display: inline-flex; align-items: center; gap: 4px; }
.tip-category-icon { display: inline-flex; align-items: center; }
.summary-category { display: flex; align-items: center; gap: 8px; min-width: 0; font-weight: 700; }
.summary-category-icon {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: 7px;
  flex-shrink: 0;
}
.crowd-out-pill {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid #eed69d;
  background: #fdf5e2;
  color: #9c7128;
  font-size: 10px;
  font-weight: 750;
  line-height: 1.3;
}
.sub-total { margin: 6px 0 14px; color: #2f8a93; font-size: 26px; font-weight: 850; letter-spacing: -.05em; }
.sub-amount { color: #2f8a93; font-size: 13px; font-weight: 800; white-space: nowrap; }
.one-off-row { width: 100%; border: 0; background: transparent; text-align: left; }
.one-off-row:hover { background: #fffdf7; }
.one-off-title { display: inline-flex; align-items: center; gap: 6px; }
.one-off-icon-wrap {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: 7px;
  flex-shrink: 0;
}
</style>
