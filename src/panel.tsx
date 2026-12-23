import {
  Button,
  Callout,
  EmptyState,
  env,
  Grid,
  Heading,
  Input,
  plugin,
  Progress,
  read,
  Row,
  set,
  shell,
  Stack,
  storage,
  Table,
  Text,
  atom,
  type PanelContext
} from 'orca'
import { t as translateKey, translate } from './i18n'
import type { UsageSnapshot } from './protocol'

const ACCOUNT_URL = 'https://console.enterprise.trae.cn/personal/account'

const snapshot = atom<UsageSnapshot | null>(null)
const code = atom('')
const busy = atom(false)

const t = (key: string, value?: string | number): string =>
  value == null ? translateKey(env.locale, key) : translateKey(env.locale, key, value)

const money = (value: number | null) => `¥${Number(value || 0).toFixed(3)}`
const quota = (value: number | null) =>
  `¥${Number(value || 0).toLocaleString(env.locale, { maximumFractionDigits: 3 })}`

const pad = (value: number) => String(value).padStart(2, '0')
const formatDate = (value: number) => {
  const date = new Date(value)
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())}`
}
const formatDateTime = (value: number | null) => {
  if (!value) return t('Not updated yet')
  const date = new Date(value)
  return `${formatDate(value)} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

async function load(): Promise<void> {
  set(snapshot, await plugin.request('usage.get'))
}

async function refresh(): Promise<void> {
  set(busy, true)
  try {
    set(snapshot, await plugin.request('usage.refresh'))
  } finally {
    set(busy, false)
  }
}

async function authorize(): Promise<void> {
  set(busy, true)
  try {
    set(snapshot, await plugin.request('usage.authorize'))
  } finally {
    set(busy, false)
  }
}

async function submitCode(): Promise<void> {
  const value = read(code).trim()
  if (!value) return
  set(snapshot, await plugin.request('usage.submitCode', { code: value }))
  set(code, '')
}

async function manageAccount(): Promise<void> {
  await shell.openExternal(ACCOUNT_URL)
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(plugin.on('usage.changed', (payload) => set(snapshot, payload)))
  void storage.set('locale', env.locale)
  void load()
}

function AuthView({ data }: { data: UsageSnapshot }) {
  const waiting = data.status === 'waiting-auth'
  return (
    <Stack gap="md">
      <Heading>{t('Trae CN Enterprise Usage')}</Heading>
      <Callout tone="warning" title={translate(env.locale, data.reason) || t('Trae CLI is not signed in.')}>
        {t('Authorizing replaces the default Trae CLI login on this machine.')}
      </Callout>
      <Button onPress={authorize} disabled={waiting || read(busy) || data.status === 'missing-cli'}>
        {waiting ? t('Waiting for browser login…') : t('Authorize enterprise login')}
      </Button>
      {waiting ? <Text muted>{t('If the browser shows a code, paste it in this panel.')}</Text> : null}
      {data.needsCode ? (
        <Stack gap="sm">
          <Input
            label={t('Paste the code from the browser')}
            value={read(code)}
            onChange={(value) => set(code, value)}
            onSubmit={() => void submitCode()}
          />
          <Button variant="outline" onPress={() => void submitCode()}>
            {t('Submit')}
          </Button>
        </Stack>
      ) : null}
    </Stack>
  )
}

export default function Panel() {
  void env.theme.colorScheme
  const data = read(snapshot)
  if (!data) {
    return (
      <Stack gap="md">
        <Heading>{t('Trae CN Enterprise Usage')}</Heading>
        <Text muted>{t('Loading current billing cycle usage…')}</Text>
      </Stack>
    )
  }

  if (
    data.status === 'needs-auth' ||
    data.status === 'waiting-auth' ||
    data.status === 'missing-cli' ||
    data.status === 'encrypted'
  ) {
    return <AuthView data={data} />
  }

  const used = data.quotaLimit && data.money != null ? Math.max(0, (data.money / data.quotaLimit) * 100) : 0
  const remaining = data.quotaLimit != null && data.money != null ? Math.max(0, data.quotaLimit - data.money) : 0
  const refreshing = read(busy) || data.refreshing

  return (
    <Stack gap="md">
      <Stack gap="xs">
        <Row justify="between" align="center" wrap>
          <Heading>{t('Trae CN Enterprise Usage')}</Heading>
          <Row gap="sm" wrap>
            <Button size="sm" onPress={refresh} disabled={refreshing}>
              {refreshing ? t('Refreshing…') : t('Refresh')}
            </Button>
            <Button size="sm" variant="outline" icon="open-external" onPress={() => void manageAccount()}>
              {t('Manage Account')}
            </Button>
          </Row>
        </Row>
        {data.enterpriseName ? <Text muted>{`${t('Enterprise')}: ${data.enterpriseName}`}</Text> : null}
      </Stack>

      {data.error ? (
        <Callout tone={data.status === 'stale' ? 'warning' : 'danger'} title={translate(env.locale, data.error)}>
          {data.status === 'stale' ? t('Showing the last successful data because refresh failed.') : t('Usage is unavailable.')}
        </Callout>
      ) : null}

      {data.cycle ? (
        <Grid columns={2} gap="md">
          <Stack gap="xs">
            <Text muted>{t('Current billing cycle')}</Text>
            <Text size="sm" weight="medium">{`${formatDate(data.cycle.startAt)} — ${formatDate(data.cycle.resetAt - 1)}`}</Text>
          </Stack>
          <Stack gap="xs" align="end">
            <Text muted>{t('Seat quota resets')}</Text>
            <Text size="sm" weight="medium">{formatDate(data.cycle.resetAt)}</Text>
          </Stack>
        </Grid>
      ) : null}

      {data.quotaLimit != null && data.money != null ? (
        <Stack gap="sm">
          <Row justify="between" align="end" wrap>
            <Stack gap="xs">
              <Text muted>{t('Seat quota')}</Text>
              <Row gap="xs" align="end">
                <Heading level={2}>{money(data.money)}</Heading>
                <Text muted>{`/ ${quota(data.quotaLimit)}`}</Text>
              </Row>
            </Stack>
            <Text weight="semibold" tone="accent">
              {`${used.toFixed(2)}%`}
            </Text>
          </Row>
          <Progress label={t('Seat quota used')} labelHidden value={Math.min(100, used)} />
          <Text muted>{`${t('Remaining')}: ${money(remaining)}`}</Text>
        </Stack>
      ) : (
        <EmptyState title={t('Loading current billing cycle usage…')} />
      )}

      <Stack gap="sm">
        <Heading level={2}>{t('Usage by Model (Current Billing Cycle)')}</Heading>
        <Table
          label={t('Usage by Model (Current Billing Cycle)')}
          columns={[
            { key: 'model', label: t('Model') },
            { key: 'spend', label: t('Spend'), align: 'end', width: 'sm' }
          ]}
          rows={data.entries.map((entry) => ({
            key: entry.name,
            cells: { model: entry.name, spend: money(entry.money) }
          }))}
          emptyText={t('No usage in this billing cycle.')}
          maxHeight="lg"
        />
      </Stack>

      <Grid columns={2} gap="md">
        <Text muted size="xs">{`${t('Last successful update')}: ${formatDateTime(data.updatedAt)}`}</Text>
        <Stack align="end">
          <Text muted size="xs">
            {t('Console usage data may be delayed.')}
          </Text>
        </Stack>
      </Grid>
      {data.status === 'stale' ? (
        <Text tone="warning" size="xs">
          {t('Showing the last successful data because refresh failed.')}
        </Text>
      ) : null}
    </Stack>
  )
}
