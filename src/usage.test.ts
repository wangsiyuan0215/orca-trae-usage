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
  assert.equal(cycle.startAt, local(2026, 11, 25))
  assert.equal(cycle.resetAt, local(2026, 12, 25))
})

test('uses the next reset day once the current month reset has passed', () => {
  const cycle = getBillingCycle({ now: new Date(local(2026, 12, 26)), billingResetDay: 25 })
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
  assert.ok(defaults.resetAt > defaults.startAt)
})

test('summarizes current-cycle spend from the console model usage shape', () => {
  const summary = summarizeModelUsage([
    {
      in_seat_detail: {
        chat_usage_details: [
          { config_name: 'glm', display_name: 'GLM', total_cost_currency: 20.037 },
          { config_name: 'kimi', display_name: 'Kimi', total_cost_currency: 12 }
        ]
      }
    }
  ])
  assert.equal(summary.money, 32.037)
  assert.deepEqual(
    summary.entries.map((entry) => entry.name),
    ['GLM', 'Kimi']
  )
})

test('handles rows without names, duplicates and invalid numbers', () => {
  const summary = summarize([
    { model_name: 'glm', display_name: 'GLM', total_cost_currency: 1 },
    { model_name: 'glm', total_cost_currency: 2 },
    { display_name: 'Plain', total_cost_currency: 4 },
    { model_name: 'bad', total_cost_currency: Number.NaN },
    {}
  ])
  assert.equal(summary.money, 7)
  assert.deepEqual(
    summary.entries.map((entry) => [entry.name, entry.money]),
    [
      ['Plain', 4],
      ['GLM', 3],
      ['bad', 0],
      ['Unknown', 0]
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
  assert.deepEqual(summary, { money: 0, entries: [] })
})

test('formats money and used percent from quota figures', () => {
  assert.equal(formatMoney(81.78001191999999), '¥81.780')
  assert.equal(formatMoney(0), '¥0.000')
  assert.equal(formatMoney(Number.NaN), '¥0.000')
  assert.equal(formatQuota(118), '¥118')
  assert.equal(formatQuota(0), '¥0')
  assert.equal(formatQuota(12345.6789), '¥12,345.679')
  assert.equal(formatQuota(12345.6789, 'de-DE'), '¥12.345,679')
  assert.equal(usedPercent(59, 118), 50)
  assert.equal(usedPercent(59, 0), 0)
  assert.equal(usedPercent(-5, 100), 0)
})
