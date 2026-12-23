const finite = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0

const resetTime = (year: number, month: number, day: number): number => {
  const lastDay = new Date(year, month + 1, 0).getDate()
  return new Date(year, month, Math.min(day, lastDay)).getTime()
}

export type BillingCycle = { startAt: number; resetAt: number; source: 'api' | 'fallback' }

export function getBillingCycle({
  now = new Date(),
  billingResetDay = 25,
  startAt,
  resetAt
}: {
  now?: Date | number
  billingResetDay?: number
  startAt?: number
  resetAt?: number
} = {}): BillingCycle {
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime()
  if (
    Number.isFinite(startAt) &&
    Number.isFinite(resetAt) &&
    (startAt as number) < (resetAt as number) &&
    nowMs >= (startAt as number) &&
    nowMs < (resetAt as number)
  ) {
    return { startAt: startAt as number, resetAt: resetAt as number, source: 'api' }
  }

  const date = new Date(nowMs)
  const day = Math.max(1, Math.min(31, Math.trunc(billingResetDay) || 25))
  const resetThisMonth = resetTime(date.getFullYear(), date.getMonth(), day)
  const start =
    nowMs < resetThisMonth
      ? resetTime(date.getFullYear(), date.getMonth() - 1, day)
      : resetThisMonth
  const reset =
    nowMs < resetThisMonth ? resetThisMonth : resetTime(date.getFullYear(), date.getMonth() + 1, day)
  return { startAt: start, resetAt: reset, source: 'fallback' }
}

export type ModelEntry = {
  modelName: string
  name: string
  requests: number
  tokens: number
  money: number
}

export type UsageSummary = {
  tokens: number
  money: number
  calls: number
  entries: ModelEntry[]
}

type UsageRow = {
  model_name?: string
  display_name?: string
  model_call_count?: unknown
  tokens_usage?: unknown
  total_cost_currency?: unknown
}

export function summarize(rows: UsageRow[]): UsageSummary {
  const models = new Map<string, ModelEntry>()
  const sum = (selector: (row: UsageRow) => unknown) =>
    rows.reduce((total, row) => total + finite(selector(row)), 0)

  for (const row of rows) {
    const modelName = row.model_name || row.display_name || 'Unknown'
    const entry = models.get(modelName) || {
      modelName,
      name: row.display_name || modelName,
      requests: 0,
      tokens: 0,
      money: 0
    }
    entry.requests += finite(row.model_call_count)
    entry.tokens += finite(row.tokens_usage)
    entry.money += finite(row.total_cost_currency)
    models.set(modelName, entry)
  }

  return {
    tokens: sum((row) => row.tokens_usage),
    money: sum((row) => row.total_cost_currency),
    calls: sum((row) => row.model_call_count),
    entries: [...models.values()].sort((a, b) => b.money - a.money)
  }
}

type ModelUsage = {
  in_seat_detail?: {
    chat_usage_details?: Array<{
      config_name?: string
      display_name?: string
      total_token_usage?: unknown
      total_cost_currency?: unknown
      model_call_count?: unknown
    }>
  }
}

export function summarizeModelUsage(usageList: ModelUsage[]): UsageSummary {
  return summarize(
    usageList.flatMap((usage) => {
      const details = usage.in_seat_detail?.chat_usage_details
      if (!Array.isArray(details)) return []
      return details.map((detail) => ({
        model_name: detail.config_name,
        display_name: detail.display_name,
        tokens_usage: detail.total_token_usage,
        total_cost_currency: detail.total_cost_currency,
        model_call_count: detail.model_call_count
      }))
    })
  )
}

export function formatMoney(value: number): string {
  return `¥${Number(value || 0).toFixed(3)}`
}

export function formatQuota(value: number): string {
  return `¥${Number(value || 0).toLocaleString('en-US', { maximumFractionDigits: 3 })}`
}

export function usedPercent(money: number, quotaLimit: number): number {
  if (!(quotaLimit > 0)) return 0
  return Math.max(0, (money / quotaLimit) * 100)
}
