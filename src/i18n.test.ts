import { assert, test } from 'orca/testing'
import { statusLabel, statusUsageText, t, translate } from './i18n'
import { detectLocale } from './locale'

test('status bar keeps a localized Trae Usage label before the percent', () => {
  assert.equal(statusUsageText('en-US', '12.34', '87.66'), 'Trae Usage: 12.34% (87.66% Left)')
  assert.equal(statusUsageText('zh-CN', '12.34', '87.66'), 'Trae 用量：12.34%（剩余 87.66%）')
  assert.ok(statusUsageText('en-US', '100.00', '0.00').length <= 64)
  assert.ok(statusUsageText('zh-CN', '100.00', '0.00').length <= 64)
  assert.equal(statusLabel('zh-CN', 'Authorize'), 'Trae 用量：需要授权')
  assert.equal(statusLabel('en-US', 'Waiting…'), 'Trae Usage: Waiting…')
})

test('translates panel strings and usage errors for zh locales', () => {
  assert.equal(t('zh-CN', 'Refresh'), '刷新')
  assert.equal(t('zh-CN', 'If the browser shows a code, paste it in this panel.'), '如果浏览器显示了验证码，请粘贴到这个面板。')
  assert.equal(t('en-US', 'Refresh'), 'Refresh')
  assert.equal(t('zh-CN', 'Unknown key'), 'Unknown key')
  assert.equal(t('zh-CN', 'Trae Usage: {0}% ({1}% Left)', 10, 90), 'Trae 用量：10%（剩余 90%）')
  assert.equal(translate('zh-CN', 'Model usage request returned HTTP 500.'), '模型用量请求返回 HTTP 500。')
  assert.equal(translate('zh-CN', ''), '')
  assert.equal(translate('zh-CN', null), '')
  assert.equal(translate('zh-CN', 'Unmapped message'), 'Unmapped message')
  assert.equal(translate('en-US', 'Unmapped message'), 'Unmapped message')
  assert.equal(
    translate('zh-CN', 'Trae CLI is signed in with a personal access token, which cannot query usage.'),
    '当前 Trae CLI 是 PAT 登录，无法查询用量。'
  )
  assert.equal(
    translate('zh-CN', 'Personal quota request rejected the CLI login (HTTP 403).'),
    '个人额度请求拒绝了当前 CLI 登录（HTTP 403）。'
  )
  assert.equal(
    translate('zh-CN', 'Personal quota request failed with code 456: blocked'),
    '个人额度请求失败，代码 456：blocked'
  )
})

test('panel locale stored by the worker wins over the OS locale', () => {
  assert.equal(detectLocale('en-US'), 'en-US')
  assert.equal(detectLocale('zh-Hans-CN'), 'zh-Hans-CN')
})
