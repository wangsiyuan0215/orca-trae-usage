import { defineCheck } from 'orca/testing'

export default defineCheck({
  fresh: {},
  stored: {
    storage: {
      snapshot: {
        enterpriseName: 'Example Co',
        cycle: { startAt: Date.parse('2026-11-25'), resetAt: Date.parse('2026-12-25') },
        quotaLimit: 118,
        money: 59,
        entries: [{ name: 'GLM', money: 59 }],
        updatedAt: Date.parse('2026-12-23T06:00:00Z')
      }
    },
    settings: { billingResetDay: 25 }
  }
})
