const ZH: Record<string, string> = {
  'Trae Usage': 'Trae 用量',
  'Trae CN Enterprise Usage': 'Trae CN 企业用量',
  'Trae CN enterprise usage': 'Trae CN 企业用量',
  Refresh: '刷新',
  'Refreshing…': '刷新中…',
  'Manage Account': '管理账户',
  Enterprise: '当前企业',
  'Authorize enterprise login': '授权登录',
  'Waiting for browser login…': '等待浏览器授权…',
  Authorize: '需要授权',
  'CLI missing': '未安装 CLI',
  'Waiting…': '等待授权…',
  Unavailable: '用量不可用',
  'Usage is unavailable.': '暂时无法获取用量。',
  'Trae CLI is not installed.': '未安装 Trae CLI。',
  'This Trae CLI login is stored encrypted and cannot be read.': '当前 Trae CLI 登录已加密，插件无法读取。',
  'Trae CLI is signed in with a personal access token, which cannot query usage.':
    '当前 Trae CLI 是 PAT 登录，无法查询用量。',
  'The Trae CLI enterprise login has expired.': 'Trae CLI 企业登录已过期。',
  'Trae CLI is not signed in with enterprise browser login.': 'Trae CLI 尚未使用企业浏览器登录。',
  'Trae CLI is not signed in.': 'Trae CLI 尚未登录。',
  'Finish enterprise login in the browser.': '请在浏览器中完成企业登录。',
  'Finish enterprise login in the browser. If a code appears, open the Trae Usage panel and paste it.':
    '请在浏览器中完成企业登录。如果页面给出验证码，打开 Trae 用量面板并粘贴。',
  'If the browser shows a code, paste it in this panel.': '如果浏览器显示了验证码，请粘贴到这个面板。',
  'Enterprise login did not finish.': '企业登录未完成。',
  'Enterprise login failed.': '企业登录失败。',
  'Enterprise login timed out.': '企业登录超时。',
  'Enterprise login is not waiting for a code.': '当前没有等待验证码。',
  'Authorizing replaces the default Trae CLI login on this machine.':
    '授权会替换本机默认的 Trae CLI 登录。',
  'Current enterprise': '当前企业',
  'Current billing cycle': '当前账期',
  'Seat quota resets': '席位额度重置日',
  'Seat quota': '当前方案额度',
  'Seat quota used': '席位额度使用比例',
  Remaining: '剩余额度',
  'Usage by Model (Current Billing Cycle)': '模型用量（当前账期）',
  Model: '模型',
  Spend: '费用',
  'Last successful update': '最后成功更新',
  'Not updated yet': '尚未更新',
  'Console usage data may be delayed.': '控制台用量数据可能延迟。',
  'Loading current billing cycle usage…': '正在加载当前账期用量…',
  'No usage in this billing cycle.': '当前账期暂无用量。',
  'Showing the last successful data because refresh failed.': '刷新失败，当前显示最后一次成功的数据。',
  'Paste the code from the browser': '粘贴浏览器中的验证码',
  Submit: '提交',
  'Code is required.': '请填写验证码。',
  'Usage refresh failed.': '用量刷新失败。',
  'Usage request failed.': '用量请求失败。',
  'Model usage response did not contain a user usage list.': '模型用量响应中没有 user_usage_list 列表。',
  'Personal quota response did not contain a valid seat currency quota.':
    '个人额度响应中没有有效的席位费用额度。',
  'Trae Usage needs enterprise login': 'Trae 用量需要登录企业账号',
  'Click the status bar, or open the Trae Usage panel to authorize':
    '点击状态栏，或打开 Trae 用量面板完成授权',
  '{0} days left': '还有 {0} 天',
  '{0}% used': '已用 {0}%',
  'Trae Usage: {0}% ({1}% Left)': 'Trae 用量：{0}%（剩余 {1}%）',
  'Trae Usage: {0}': 'Trae 用量：{0}',
  'Model usage request rejected the CLI login (HTTP {0}).': '模型用量请求拒绝了当前 CLI 登录（HTTP {0}）。',
  'Personal quota request rejected the CLI login (HTTP {0}).': '个人额度请求拒绝了当前 CLI 登录（HTTP {0}）。',
  'Model usage request returned HTTP {0}.': '模型用量请求返回 HTTP {0}。',
  'Personal quota request returned HTTP {0}.': '个人额度请求返回 HTTP {0}。',
  'Model usage request is not available for this CLI login.': '当前 CLI 登录无法查询模型用量。',
  'Personal quota request is not available for this CLI login.': '当前 CLI 登录无法查询个人额度。',
  'Model usage request failed with code {0}: {1}': '模型用量请求失败，代码 {0}：{1}',
  'Personal quota request failed with code {0}: {1}': '个人额度请求失败，代码 {0}：{1}'
}

const PATTERNS: Array<[RegExp, string]> = [
  [/^Model usage request rejected the CLI login \(HTTP (\d+)\)\.$/, 'Model usage request rejected the CLI login (HTTP {0}).'],
  [
    /^Personal quota request rejected the CLI login \(HTTP (\d+)\)\.$/,
    'Personal quota request rejected the CLI login (HTTP {0}).'
  ],
  [/^Model usage request returned HTTP (\d+)\.$/, 'Model usage request returned HTTP {0}.'],
  [/^Personal quota request returned HTTP (\d+)\.$/, 'Personal quota request returned HTTP {0}.'],
  [/^Model usage request failed with code ([^:]+): (.*)$/, 'Model usage request failed with code {0}: {1}'],
  [/^Personal quota request failed with code ([^:]+): (.*)$/, 'Personal quota request failed with code {0}: {1}']
]

export function isZh(locale: string): boolean {
  return locale.toLowerCase().startsWith('zh')
}

export function t(locale: string, key: string, ...values: Array<string | number>): string {
  const source = isZh(locale) ? ZH[key] || key : key
  return values.reduce<string>((text, value, index) => text.replace(`{${index}}`, String(value)), source)
}

export function translate(locale: string, message: string | null | undefined): string {
  if (!message) return ''
  if (!isZh(locale)) return message
  if (ZH[message]) return ZH[message]
  for (const [pattern, key] of PATTERNS) {
    const match = message.match(pattern)
    if (match) return t(locale, key, ...match.slice(1))
  }
  return message
}

export function statusUsageText(locale: string, used: string, left: string): string {
  return t(locale, 'Trae Usage: {0}% ({1}% Left)', used, left)
}

export function statusLabel(locale: string, state: string): string {
  return t(locale, 'Trae Usage: {0}', t(locale, state))
}
