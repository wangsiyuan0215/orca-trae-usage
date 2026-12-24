import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { UsageSnapshot } from './protocol'

const ready: UsageSnapshot = {
  status: 'ready',
  reason: null,
  enterpriseName: 'Example Co',
  cycle: { startAt: Date.parse('2026-11-25'), resetAt: Date.parse('2026-12-25') },
  quotaLimit: 118,
  money: 59,
  entries: [{ name: 'GLM', money: 59 }],
  updatedAt: Date.parse('2026-12-23T06:00:00Z'),
  refreshing: false,
  error: null,
  needsCode: false
}

test('shows quota spend and model rows from the worker snapshot', async () => {
  const host = mockHost({
    requests: {
      'usage.get': () => ready,
      'usage.refresh': () => ({ ...ready, money: 60, entries: [{ name: 'GLM', money: 60 }] })
    }
  })
  const view = await mount(panel, { host, locale: 'en-US' })
  assert.ok(view.find({ text: 'Trae CN Enterprise Usage' }))
  assert.ok(view.find({ text: 'Enterprise: Example Co' }))
  assert.ok(view.find({ text: 'Manage Account' }))
  assert.ok(view.find({ text: '50.00%' }))
  assert.match(JSON.stringify(view.tree()), /GLM/)
  await view.press({ text: 'Refresh' })
  assert.match(JSON.stringify(view.tree()), /60\.000/)
  await view.post('usage.changed', { ...ready, money: 12, entries: [{ name: 'Kimi', money: 12 }] })
  assert.match(JSON.stringify(view.tree()), /Kimi/)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('asks the worker to authorize when CLI login cannot query usage', async () => {
  let authorized = false
  const needsAuth: UsageSnapshot = {
    ...ready,
    status: 'needs-auth',
    reason: 'Trae CLI is signed in with a personal access token, which cannot query usage.',
    quotaLimit: null,
    money: null,
    entries: []
  }
  const host = mockHost({
    requests: {
      'usage.get': () => needsAuth,
      'usage.authorize': () => {
        authorized = true
        return { ...needsAuth, status: 'waiting-auth', reason: 'Finish enterprise login in the browser.' }
      }
    }
  })
  const view = await mount(panel, { host, locale: 'en-US' })
  assert.ok(view.find({ text: /personal access token/ }))
  await view.press({ text: 'Authorize enterprise login' })
  assert.equal(authorized, true)
  assert.ok(view.find({ text: 'Waiting for browser login…' }))
  assert.ok(view.find({ text: 'If the browser shows a code, paste it in this panel.' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('asks for the browser code when login is waiting for a paste', async () => {
  const waiting: UsageSnapshot = {
    ...ready,
    status: 'waiting-auth',
    reason: 'Finish enterprise login in the browser.',
    quotaLimit: null,
    money: null,
    entries: [],
    needsCode: true
  }
  const host = mockHost({
    requests: {
      'usage.get': () => waiting,
      'usage.submitCode': ({ code }) => {
        assert.equal(code, 'paste-code')
        return { ...waiting, needsCode: false }
      }
    }
  })
  const view = await mount(panel, { host, locale: 'en-US' })
  assert.ok(view.find({ text: 'If the browser shows a code, paste it in this panel.' }))
  assert.ok(view.find({ text: 'Submit' }))
  await view.unmount()
})

test('renders Simplified Chinese when Orca locale is zh', async () => {
  const host = mockHost({
    requests: {
      'usage.get': () => ready
    }
  })
  const view = await mount(panel, { host, locale: 'zh-CN', theme: 'light' })
  assert.ok(view.find({ text: 'Trae CN 企业用量' }))
  assert.ok(view.find({ text: '刷新' }))
  assert.ok(view.find({ text: '管理账户' }))
  assert.equal(host.data().storage.locale, 'zh-CN')
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('submits a pasted code and ignores an empty submit', async () => {
  let submitted: string | null = null
  const waiting: UsageSnapshot = {
    ...ready,
    status: 'waiting-auth',
    reason: 'Finish enterprise login in the browser.',
    quotaLimit: null,
    money: null,
    entries: [],
    needsCode: true
  }
  const host = mockHost({
    requests: {
      'usage.get': () => waiting,
      'usage.submitCode': ({ code }) => {
        submitted = code
        return { ...waiting, needsCode: true }
      }
    }
  })
  const view = await mount(panel, { host, locale: 'en-US' })
  await view.press({ text: 'Submit' })
  assert.equal(submitted, null)
  await view.type({ label: 'Paste the code from the browser' }, '  paste-code  ')
  await view.press({ text: 'Submit' })
  assert.equal(submitted, 'paste-code')
  assert.equal(view.valueOf({ label: 'Paste the code from the browser' }), '')
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('opens the enterprise account page from the panel', async () => {
  const host = mockHost({
    requests: {
      'usage.get': () => ready
    }
  })
  const view = await mount(panel, { host, locale: 'en-US' })
  await view.press({ text: 'Manage Account' })
  assert.deepEqual(host.callsOf('shell.openExternal'), [
    { url: 'https://console.enterprise.trae.cn/personal/account' }
  ])
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('shows stale and error states with quota fallbacks', async () => {
  const staleHost = mockHost({
    requests: {
      'usage.get': () => ({
        ...ready,
        status: 'stale',
        error: 'Model usage request returned HTTP 500.'
      })
    }
  })
  const staleView = await mount(panel, { host: staleHost, locale: 'en-US' })
  assert.match(JSON.stringify(staleView.tree()), /Model usage request returned HTTP 500/)
  assert.ok(staleView.find({ text: 'Showing the last successful data because refresh failed.' }))
  assert.deepEqual(staleView.errors, [])
  await staleView.unmount()

  const errorHost = mockHost({
    requests: {
      'usage.get': () => ({
        ...ready,
        status: 'error',
        reason: 'Usage refresh failed.',
        enterpriseName: null,
        cycle: null,
        quotaLimit: null,
        money: null,
        entries: [],
        updatedAt: null,
        error: 'Usage refresh failed.'
      })
    }
  })
  const errorView = await mount(panel, { host: errorHost, locale: 'en-US' })
  assert.match(JSON.stringify(errorView.tree()), /Usage is unavailable/)
  assert.equal(JSON.stringify(errorView.tree()).includes('Loading current billing cycle usage…'), false)
  assert.match(JSON.stringify(errorView.tree()), /Not updated yet/)
  assert.deepEqual(errorView.errors, [])
  await errorView.unmount()

  const loadingHost = mockHost({
    requests: {
      'usage.get': () => ({ ...ready, status: 'loading', quotaLimit: null, money: null, updatedAt: null })
    }
  })
  const loadingView = await mount(panel, { host: loadingHost, locale: 'en-US' })
  assert.match(JSON.stringify(loadingView.tree()), /Loading current billing cycle usage…/)
  assert.deepEqual(loadingView.errors, [])
  await loadingView.unmount()

  const zeroHost = mockHost({
    requests: {
      'usage.get': () => ({
        ...ready,
        enterpriseName: null,
        quotaLimit: 0,
        money: 0,
        entries: []
      })
    }
  })
  const zeroView = await mount(panel, { host: zeroHost, locale: 'en-US' })
  assert.ok(zeroView.find({ text: '¥0.000' }))
  assert.ok(zeroView.find({ text: '/ ¥0' }))
  assert.ok(zeroView.find({ text: '0.00%' }))
  assert.deepEqual(zeroView.errors, [])
  await zeroView.unmount()
})
