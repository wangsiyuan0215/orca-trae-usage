export type UsageStatus =
  | 'loading'
  | 'ready'
  | 'stale'
  | 'error'
  | 'needs-auth'
  | 'waiting-auth'
  | 'missing-cli'
  | 'encrypted'

export type UsageModel = { name: string; money: number }

export type UsageSnapshot = {
  status: UsageStatus
  reason: string | null
  enterpriseName: string | null
  cycle: { startAt: number; resetAt: number } | null
  quotaLimit: number | null
  money: number | null
  entries: UsageModel[]
  updatedAt: number | null
  refreshing: boolean
  error: string | null
  needsCode: boolean
}

declare module 'orca' {
  interface PluginRequests {
    'usage.get': { output: UsageSnapshot }
    'usage.refresh': { output: UsageSnapshot }
    'usage.authorize': { output: UsageSnapshot }
    'usage.submitCode': { input: { code: string }; output: UsageSnapshot }
  }
  interface PluginPanelEvents {
    'usage.changed': UsageSnapshot
  }
}
