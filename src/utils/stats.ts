import type { CategoryId, Expense } from '../types'
import { toDateKey } from './date'
import { countPeriodDays, getPeriodRangeFromStart } from './period'

export interface SubscriptionPeriodEntry {
  expense: Expense
  startKey: string
  endKey: string
  totalDays: number
  dailyAmount: number
  overlapDays: number
  periodAmount: number
}

export interface CategoryAverageMetrics {
  average: number
  regularMean: number
  dailyCount: number
  totalCount: number
  regularCount: number
}

export function getSubscriptionCoverage(expense: Expense): {
  startKey: string
  endKey: string
  totalDays: number
  dailyAmount: number
} {
  const startKey = toDateKey(expense.timestamp)
  const { cycleEndKey } = getPeriodRangeFromStart(startKey)
  const totalDays = countPeriodDays(startKey, cycleEndKey)
  return {
    startKey,
    endKey: cycleEndKey,
    totalDays,
    dailyAmount: expense.amount / totalDays
  }
}

export function getPeriodSubscriptionEntries(
  expenses: Expense[],
  periodStartKey: string,
  periodEndKey: string
): SubscriptionPeriodEntry[] {
  if (periodStartKey > periodEndKey) return []

  const entries: SubscriptionPeriodEntry[] = []
  for (const expense of expenses) {
    if (expense.categoryId !== 'subscription') continue
    const coverage = getSubscriptionCoverage(expense)
    if (coverage.endKey < periodStartKey || coverage.startKey > periodEndKey) continue

    const overlapStart = coverage.startKey > periodStartKey ? coverage.startKey : periodStartKey
    const overlapEnd = coverage.endKey < periodEndKey ? coverage.endKey : periodEndKey
    const overlapDays = countPeriodDays(overlapStart, overlapEnd)

    entries.push({
      expense,
      ...coverage,
      overlapDays,
      periodAmount: coverage.dailyAmount * overlapDays
    })
  }

  return entries.sort((a, b) => b.expense.timestamp - a.expense.timestamp)
}

export function getSubscriptionDayAmount(entries: SubscriptionPeriodEntry[], dayKey: string): number {
  let sum = 0
  for (const entry of entries) {
    if (entry.startKey <= dayKey && dayKey <= entry.endKey) {
      sum += entry.dailyAmount
    }
  }
  return sum
}

export function computeCategoryDailyAverage(
  expensesInAvgWindow: Expense[],
  categoryId: CategoryId,
  averageDays: number
): CategoryAverageMetrics {
  if (averageDays <= 0) {
    return { average: 0, regularMean: 0, dailyCount: 0, totalCount: 0, regularCount: 0 }
  }

  const catExpenses = expensesInAvgWindow.filter((expense) => expense.categoryId === categoryId)
  const regularExpenses = catExpenses.filter((expense) => !expense.isOneOff)
  const regularTotal = regularExpenses.reduce((sum, expense) => sum + expense.amount, 0)
  const regularMean = regularExpenses.length > 0 ? regularTotal / regularExpenses.length : 0
  const dailyCount = catExpenses.length / averageDays

  return {
    average: regularMean * dailyCount,
    regularMean,
    dailyCount,
    totalCount: catExpenses.length,
    regularCount: regularExpenses.length
  }
}
