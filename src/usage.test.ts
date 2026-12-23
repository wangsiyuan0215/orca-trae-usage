import { assert, test } from 'orca/testing'
import { formatMoney, getBillingCycle, summarizeModelUsage, usedPercent } from './usage'

const local = (year: number, month: number, day: number, hour = 0) => new Date(year, month - 1, day, hour).getTime()

test('falls back to the previous reset day before December 25', () => {
  const cycle = getBillingCycle({ now: local(2026, 12, 18), billingResetDay: 25 })
  assert.equal(cycle.source, 'fallback')
  assert.equal(cycle.startAt, local(2026, 11, 25))
  assert.equal(cycle.resetAt, local(2026, 12, 25))
})

test('clamps a fallback reset day to the last day of short months', () => {
  const cycle = getBillingCycle({ now: local(2027, 2, 27), billingResetDay: 31 })
  assert.equal(cycle.startAt, local(2027, 1, 31))
  assert.equal(cycle.resetAt, local(2027, 2, 28))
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
  assert.deepEqual(
    summary.entries.map((entry) => entry.name),
    ['GLM', 'Kimi']
  )
})

test('formats money and used percent from quota figures', () => {
  assert.equal(formatMoney(81.78001191999999), '¥81.780')
  assert.equal(usedPercent(59, 118), 50)
})
