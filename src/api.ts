import { summarizeModelUsage, type UsageSummary } from './usage'

export const DEFAULT_HOST = 'https://console.enterprise.trae.cn'
const MODEL_USAGE_PATH = '/trae/gtm/tob/api/v1/config/get_user_model_usage'
const PERSONAL_QUOTA_PATH = '/trae/gtm/tob/api/v1/config/get_personal_quota'
const USER_INFO_PATH = '/cloudide/api/v3/trae/GetUserInfo'
const REQUEST_TIMEOUT_MS = 30_000

export class UsageError extends Error {
  retryable: boolean
  needsAuth: boolean
  constructor(message: string, { retryable = false, needsAuth = false } = {}) {
    super(message)
    this.retryable = retryable
    this.needsAuth = needsAuth
  }
}

type ApiResponse = { status: number; json: Record<string, unknown> }

let enterpriseCache: { userId: string; name: string | null } | null = null

async function post(host: string, path: string, token: string, body: unknown): Promise<ApiResponse> {
  let res: Response
  try {
    res = await fetch(host + path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Cloudide-Token': token
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    })
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : 'Usage request failed.', { retryable: true })
  }
  const text = await res.text()
  let json: Record<string, unknown>
  try {
    json = JSON.parse(text) as Record<string, unknown>
  } catch {
    json = { raw: text.slice(0, 200) }
  }
  return { status: res.status, json }
}

function assertOk(response: ApiResponse, label: string): void {
  if (response.status === 401 || response.status === 403) {
    throw new UsageError(`${label} rejected the CLI login (HTTP ${response.status}).`, { needsAuth: true })
  }
  if (response.status === 429 || response.status >= 500) {
    throw new UsageError(`${label} returned HTTP ${response.status}.`, { retryable: true })
  }
  if (response.status < 200 || response.status >= 300) {
    throw new UsageError(`${label} returned HTTP ${response.status}.`)
  }
  const code = response.json.code
  if (code === 30011 || code === 30017) {
    throw new UsageError(`${label} is not available for this CLI login.`, { needsAuth: true })
  }
  if (code !== 0) {
    throw new UsageError(`${label} failed with code ${String(code)}: ${String(response.json.message || '')}`)
  }
}

function isOk(response: ApiResponse | null): boolean {
  return Boolean(response && response.status >= 200 && response.status < 300 && response.json.code === 0)
}

export type FetchedUsage = {
  quotaLimit: number
  enterpriseName: string | null
  summary: UsageSummary
}

export async function fetchUsage(token: string, userId: string, host = DEFAULT_HOST): Promise<FetchedUsage> {
  const cached = enterpriseCache?.userId === userId ? enterpriseCache : null
  const [modelUsage, quota, userInfo] = await Promise.all([
    post(host, MODEL_USAGE_PATH, token, {}),
    post(host, PERSONAL_QUOTA_PATH, token, {}),
    cached ? Promise.resolve(null) : post(host, USER_INFO_PATH, token, {}).catch(() => null)
  ])

  assertOk(modelUsage, 'Model usage request')
  if (!Array.isArray(modelUsage.json.user_usage_list)) {
    throw new UsageError('Model usage response did not contain a user usage list.')
  }
  assertOk(quota, 'Personal quota request')
  const quotaBody = quota.json.user_model_quota as { seat_pool_currency_quota?: unknown } | undefined
  const quotaLimit = Number(quotaBody?.seat_pool_currency_quota)
  if (!Number.isFinite(quotaLimit) || quotaLimit <= 0) {
    throw new UsageError('Personal quota response did not contain a valid seat currency quota.')
  }

  if (isOk(userInfo)) {
    const data = userInfo!.json.Data as { TenantInfoBase?: { TenantName?: unknown } } | undefined
    const tenantName = data?.TenantInfoBase?.TenantName
    enterpriseCache = {
      userId,
      name: typeof tenantName === 'string' && tenantName.trim() ? tenantName.trim() : null
    }
  }

  return {
    quotaLimit,
    enterpriseName: enterpriseCache?.userId === userId ? enterpriseCache.name : null,
    summary: summarizeModelUsage(modelUsage.json.user_usage_list as Parameters<typeof summarizeModelUsage>[0])
  }
}

export function resetEnterpriseCache(): void {
  enterpriseCache = null
}
