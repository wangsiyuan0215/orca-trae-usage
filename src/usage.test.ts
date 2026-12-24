import { assert, test } from 'orca/testing'
import {
  formatMoney,
  formatQuota,
  getBillingCycle,
  summarize,
  summarizeModelUsage,
  usedPercent
} from './usage'

const local = (year: number, month: number, day: number, hour = 0) => new Date(year, month - 1, day, hour).getTime()

test('falls back to the previous reset day before December 25', () => {
  const cycle = getBillingCycle({ now: local(2026, 12, 18), billingResetDay: 25 })
  assert.equal(cycle.source, 'fallback')
  assert.equal(cycle.startAt, local(2026, 11, 25))
  assert.equal(cycle.resetAt, local(2026, 12, 25))
})

test('uses the next reset day once the current month reset has passed', () => {
  const cycle = getBillingCycle({ now: new Date(local(2026, 12, 26)), billingResetDay: 25 })
  assert.equal(cycle.source, 'fallback')
  assert.equal(cycle.startAt, local(2026, 12, 25))
  assert.equal(cycle.resetAt, local(2027, 1, 25))
})

test('clamps a fallback reset day to the last day of short months', () => {
  const cycle = getBillingCycle({ now: local(2027, 2, 27), billingResetDay: 31 })
  assert.equal(cycle.startAt, local(2027, 1, 31))
  assert.equal(cycle.resetAt, local(2027, 2, 28))
})

test('falls back for an invalid reset day and clamps extreme values', () => {
  const zero = getBillingCycle({ now: local(2026, 12, 18), billingResetDay: 0 })
  assert.equal(zero.startAt, local(2026, 11, 25))
  assert.equal(zero.resetAt, local(2026, 12, 25))
  const low = getBillingCycle({ now: local(2026, 12, 18), billingResetDay: -5 })
  assert.equal(low.startAt, local(2026, 12, 1))
  assert.equal(low.resetAt, local(2027, 1, 1))
  const high = getBillingCycle({ now: local(2026, 12, 18), billingResetDay: 99 })
  assert.equal(high.startAt, local(2026, 11, 30))
  assert.equal(high.resetAt, local(2026, 12, 31))
  const defaults = getBillingCycle()
  assert.equal(defaults.source, 'fallback')
  assert.ok(defaults.resetAt > defaults.startAt)
})

test('prefers valid API cycle dates and rejects invalid ones', () => {
  const startAt = local(2026, 11, 25)
  const resetAt = local(2026, 12, 25)
  assert.deepEqual(getBillingCycle({ now: local(2026, 12, 1), startAt, resetAt }), {
    startAt,
    resetAt,
    source: 'api'
  })
  assert.equal(getBillingCycle({ now: startAt, startAt, resetAt }).source, 'api')
  assert.equal(getBillingCycle({ now: resetAt, startAt, resetAt }).source, 'fallback')
  assert.equal(getBillingCycle({ now: local(2026, 12, 1), startAt: resetAt, resetAt: startAt }).source, 'fallback')
  assert.equal(getBillingCycle({ now: local(2026, 12, 1), startAt: Number.NaN, resetAt }).source, 'fallback')
  assert.equal(getBillingCycle({ now: local(2026, 12, 1), startAt, resetAt: Number.NaN }).source, 'fallback')
  assert.equal(getBillingCycle({ now: local(2026, 12, 1) }).source, 'fallback')
})

test('summarizes current-cycle spend from the console model usage shape', () => {
  const summary = summarizeModelUsage([
    {
      in_seat_detail: {
        chat_usage_details: [
          { config_name: 'glm', display_name: 'GLM', total_cost_currency: 20.037, total_token_usage: 900 },
          { config_name: 'kimi', display_name: 'Kimi', total_cost_currency: 12, total_token_usage: 800 }
        ]
      }
    }
  ])
  assert.equal(summary.money, 32.037)
  assert.equal(summary.tokens, 1700)
  assert.deepEqual(
    summary.entries.map((entry) => entry.name),
    ['GLM', 'Kimi']
  )
})

test('handles rows without names, duplicates and invalid numbers', () => {
  const summary = summarize([
    { model_name: 'glm', display_name: 'GLM', model_call_count: 2, tokens_usage: 10, total_cost_currency: 1 },
    { model_name: 'glm', model_call_count: 1, tokens_usage: 5, total_cost_currency: 2 },
    { display_name: 'Plain', model_call_count: Number.NaN, tokens_usage: 'bad', total_cost_currency: 4 },
    {}
  ])
  assert.equal(summary.money, 7)
  assert.equal(summary.tokens, 15)
  assert.equal(summary.calls, 3)
  assert.deepEqual(
    summary.entries.map((entry) => [entry.name, entry.requests, entry.tokens, entry.money]),
    [
      ['Plain', 0, 0, 4],
      ['GLM', 3, 15, 3],
      ['Unknown', 0, 0, 0]
    ]
  )
})

test('summarizes console usage lists with missing seat details', () => {
  const summary = summarizeModelUsage([
    {},
    { in_seat_detail: {} },
    { in_seat_detail: { chat_usage_details: undefined } },
    { in_seat_detail: { chat_usage_details: 'bad' as unknown as [] } }
  ])
  assert.deepEqual(summary, { tokens: 0, money: 0, calls: 0, entries: [] })
})

test('formats money and used percent from quota figures', () => {
  assert.equal(formatMoney(81.78001191999999), '¥81.780')
  assert.equal(formatMoney(0), '¥0.000')
  assert.equal(formatMoney(Number.NaN), '¥0.000')
  assert.equal(formatQuota(118), '¥118')
  assert.equal(formatQuota(0), '¥0')
  assert.equal(formatQuota(12345.6789), '¥12,345.679')
  assert.equal(usedPercent(59, 118), 50)
  assert.equal(usedPercent(59, 0), 0)
  assert.equal(usedPercent(-5, 100), 0)
})
