import { request } from './util.mjs';

const DASHBOARD_BASE = 'https://opencode.ai/workspace';
const USAGE_API_URL = 'https://opencode.ai/zen/go/v1/usage';
const WORKSPACE_SERVER_ID = 'def39973159c7f0483d8793a822b8dbb10d067e12c65455fcb4608459ba0234f';
const DEFAULT_WORKSPACE_ID = 'Default';
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Gecko/20100101 Firefox/148.0';
const MAX_HTML_BYTES = 4 << 20;

const LABEL_ROLLING = '5h Rolling';
const LABEL_WEEKLY = 'Weekly';
const LABEL_MONTHLY = 'Monthly';

const RE_ROLLING_PCT_FIRST =
  /rollingUsage:\s*\$R\[\d+\]\s*=\s*\{[^}]*usagePercent\s*:\s*(-?\d+(?:\.\d+)?)[^}]*resetInSec\s*:\s*(-?\d+(?:\.\d+)?)[^}]*\}/;
const RE_ROLLING_RESET_FIRST =
  /rollingUsage:\s*\$R\[\d+\]\s*=\s*\{[^}]*resetInSec\s*:\s*(-?\d+(?:\.\d+)?)[^}]*usagePercent\s*:\s*(-?\d+(?:\.\d+)?)[^}]*\}/;
const RE_WEEKLY_PCT_FIRST =
  /weeklyUsage:\s*\$R\[\d+\]\s*=\s*\{[^}]*usagePercent\s*:\s*(-?\d+(?:\.\d+)?)[^}]*resetInSec\s*:\s*(-?\d+(?:\.\d+)?)[^}]*\}/;
const RE_WEEKLY_RESET_FIRST =
  /weeklyUsage:\s*\$R\[\d+\]\s*=\s*\{[^}]*resetInSec\s*:\s*(-?\d+(?:\.\d+)?)[^}]*usagePercent\s*:\s*(-?\d+(?:\.\d+)?)[^}]*\}/;
const RE_MONTHLY_PCT_FIRST =
  /monthlyUsage:\s*\$R\[\d+\]\s*=\s*\{[^}]*usagePercent\s*:\s*(-?\d+(?:\.\d+)?)[^}]*resetInSec\s*:\s*(-?\d+(?:\.\d+)?)[^}]*\}/;
const RE_MONTHLY_RESET_FIRST =
  /monthlyUsage:\s*\$R\[\d+\]\s*=\s*\{[^}]*resetInSec\s*:\s*(-?\d+(?:\.\d+)?)[^}]*usagePercent\s*:\s*(-?\d+(?:\.\d+)?)[^}]*\}/;
const RE_WORKSPACE_ID = /wrk_[A-Za-z0-9]+/;
const RE_WORKSPACE_ENTRY = /id\s*:\s*"(wrk_[^"]+)"[^{}]*?name\s*:\s*"([^"]*)"/gs;

export default {
  id: 'opencode',
  name: 'OpenCode Go',
  fields: [
    {
      key: 'authCookie', label: 'auth Cookie', type: 'password', required: true,
      placeholder: '粘贴 opencode.ai 登录后的 Cookie（或 auth= 的值）',
      help: '浏览器登录 opencode.ai 后复制 Cookie。可填完整 Cookie 串，程序自动取 auth= 段。',
    },
    {
      key: 'workspaceId', label: '工作区 ID', type: 'text', required: false,
      placeholder: '留空自动解析（wrk_xxx 或工作区名）',
    },
    {
      key: 'apiKey', label: 'API Key（推荐，与 Cookie 二选一）', type: 'password', required: false,
      placeholder: 'opencode.ai → Account → API Keys 创建',
      help: '填了优先走官方 Usage API（/zen/go/v1/usage），长期有效不失效；留空则回退到 auth Cookie + 页面解析。',
    },
  ],

  async query(creds) {
    const apiKey = (creds.apiKey || '').trim();
    if (apiKey) return await queryApiKey(apiKey);
    const authCookie = (creds.authCookie || '').trim();
    const workspaceHint = (creds.workspaceId || DEFAULT_WORKSPACE_ID).trim();
    if (!authCookie) throw new Error('缺少 auth Cookie');

    const resolvedId = await resolveWorkspaceId(workspaceHint, authCookie);
    const cookieHeader = buildCookieHeader(authCookie);
    if (!cookieHeader) throw new Error('OpenCode Go auth cookie 为空');

    const url = `${DASHBOARD_BASE}/${encodeURIComponent(resolvedId)}/go`;
    const resp = await request(url, {
      headers: { Cookie: cookieHeader, 'User-Agent': USER_AGENT, Accept: 'text/html, application/xhtml+xml' },
      raw: true,
    });

    if (resp.status === 401 || resp.status === 403) throw new Error('认证失败 (HTTP ' + resp.status + ')，请检查 auth cookie');
    if (resp.status === 404) throw new Error('工作区不存在 (HTTP 404)，请确认 workspace_id');
    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.location || '';
      throw new Error(`Dashboard 重定向 (HTTP ${resp.status}${loc ? ' → ' + loc : ''})，请检查 workspace_id 与 cookie`);
    }
    if (resp.status < 200 || resp.status >= 300) throw new Error(`Dashboard 返回 HTTP ${resp.status}`);

    const html = resp.body.slice(0, MAX_HTML_BYTES);
    const windows = parseQuotaHtml(html, new Date());
    if (!windows.length) throw new Error('无法从 Dashboard HTML 解析额度数据');

    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      summary: [{ label: '工作区', value: resolvedId }],
      windows,
      details: [],
    };
  },
};

/** 官方 Usage API（Bearer Token）：https://opencode.ai/zen/go/v1/usage */
async function queryApiKey(apiKey) {
  const resp = await request(USAGE_API_URL, {
    headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json', 'User-Agent': USER_AGENT },
    raw: true,
  });
  if (resp.status === 401 || resp.status === 403) throw new Error('认证失败 (HTTP ' + resp.status + ')，请检查 API Key');
  if (resp.status < 200 || resp.status >= 300) throw new Error('Usage API 返回 HTTP ' + resp.status + '：' + (resp.body || '').slice(0, 200));

  let json;
  try { json = JSON.parse(resp.body); }
  catch { throw new Error('Usage API 返回非 JSON 内容'); }

  const usage = json.usage || json;
  const now = Date.now();
  const windows = [];
  for (const [key, label] of [['rolling', LABEL_ROLLING], ['weekly', LABEL_WEEKLY], ['monthly', LABEL_MONTHLY]]) {
    const w = usage[key];
    if (!w) continue;
    // 官方 /zen/go/v1/usage 的 percent 是 0..100 整数制(1=1%);仪表盘 JSON 兼容 0..1 小数制。
    // 用 < 1(严格小于)做反向归一化,避免 pct=1 这种边界整数被误升为 100。
    let pct = Number(w.percent ?? w.usagePercent ?? w.usedPercent ?? w.utilization);
    if (!Number.isFinite(pct)) continue;
    if (pct > 0 && pct < 1) pct *= 100;
    pct = Math.max(0, Math.min(100, pct));
    let resetAt = null;
    const r = w.resetsAt ?? w.resetAt ?? w.resets_at ?? w.reset_at;
    if (typeof r === 'string' && !Number.isNaN(Date.parse(r))) {
      resetAt = new Date(r).toISOString().replace(/\.\d{3}Z$/, 'Z');
    } else {
      const sec = Number(w.resetInSec ?? w.resetInSeconds ?? w.resetSeconds ?? w.reset_in_sec);
      if (Number.isFinite(sec) && sec >= 0) resetAt = new Date(now + sec * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    }
    windows.push({ label, total: 100, used: pct, remaining: 100 - pct, percentage: pct, resetAt, unit: '%' });
  }
  if (!windows.length) throw new Error('Usage API 响应中未解析到额度窗口（' + (resp.body || '').slice(0, 200) + '）');

  // 诊断块:用 cols 表格格式渲染,字符串值原样显示(避开前端 detail-row 的 fmtNum 把 URL 误转 NaN)
  // used/limit 显示"上游不提供"而非"(空)":该公开 API 从不返回底层数量,仅整数 percent(08-27 实证),
  // 官网的小数/满额显示走其内部 billing 接口——标注来源以免误判为面板故障。
  const diagRows = [['接口', USAGE_API_URL], ['HTTP 状态', String(resp.status)]];
  for (const [key] of [['rolling'], ['weekly'], ['monthly']]) {
    const w = usage[key] || {};
    diagRows.push([`${key}.percent`, w.percent == null ? '(上游不提供)' : String(w.percent)]);
    diagRows.push([`${key}.used`, w.used == null ? '(上游不提供)' : String(w.used)]);
    diagRows.push([`${key}.limit`, w.limit == null ? '(上游不提供)' : String(w.limit)]);
    diagRows.push([`${key}.resetsAt`, (w.resetsAt ?? w.resetAt) == null ? '(上游不提供)' : String(w.resetsAt ?? w.resetAt)]);
  }
  const maxPct = Math.max(...windows.map((w) => w.percentage ?? 0), 0);
  const summary = [
    { label: '数据源', value: 'Usage API (Bearer)' },
    { label: 'API 精度', value: '仅整数百分比(±0.5%)' },
  ];
  if (maxPct >= 99) {
    summary.push({ label: '对账提示', value: `最高窗口 ${Math.round(maxPct)}% 为整数截断,官网内部口径可能显示 100%(满额)` });
  }
  return {
    ok: true,
    updatedAt: new Date().toISOString(),
    summary,
    windows,
    details: [{ title: 'API 原始响应(诊断用)', cols: ['字段', '值'], rows: diagRows }],
  };
}

/** 从用户 cookie 中提取 auth= 段；若整体就是 auth 值则原样使用 */
export function buildCookieHeader(authCookie) {
  let cookie = authCookie.trim();
  if (cookie.toLowerCase().startsWith('cookie:')) cookie = cookie.slice(7).trim();
  if (!cookie) return '';
  for (const part of cookie.split(';')) {
    const p = part.trim();
    if (p.startsWith('auth=')) return p;
  }
  return `auth=${cookie}`;
}

async function fetchWorkspaceRefs(authCookie) {
  const cookieHeader = buildCookieHeader(authCookie);
  if (!cookieHeader) throw new Error('OpenCode Go auth cookie 为空');

  const url = `https://opencode.ai/_server?id=${encodeURIComponent(WORKSPACE_SERVER_ID)}`;
  const resp = await request(url, {
    headers: {
      Cookie: cookieHeader,
      'X-Server-Id': WORKSPACE_SERVER_ID,
      'X-Server-Instance': `server-fn:${Date.now() * 1e6}`,
      'User-Agent': USER_AGENT,
      Origin: 'https://opencode.ai',
      Referer: 'https://opencode.ai',
      Accept: 'text/javascript, application/json;q=0.9, */*;q=0.8',
    },
    raw: true,
  });
  if (resp.status === 401 || resp.status === 403) throw new Error(`认证失败 (HTTP ${resp.status})，请检查 auth cookie`);
  if (resp.status < 200 || resp.status >= 300) throw new Error(`工作区查询返回 HTTP ${resp.status}`);

  const text = resp.body.slice(0, MAX_HTML_BYTES);
  const refs = [];
  const seen = new Set();
  RE_WORKSPACE_ENTRY.lastIndex = 0;
  let m;
  while ((m = RE_WORKSPACE_ENTRY.exec(text)) !== null) {
    const workspaceId = m[1];
    const name = m[2].trim();
    if (seen.has(workspaceId)) continue;
    seen.add(workspaceId);
    refs.push([workspaceId, name]);
  }
  if (!refs.length) throw new Error('无法从账号数据解析工作区 ID');
  return refs;
}

async function resolveWorkspaceId(workspaceHint, authCookie) {
  const value = workspaceHint.trim();
  if (/^wrk_[A-Za-z0-9]{4,}$/.test(value)) return value;
  const match = RE_WORKSPACE_ID.exec(value);
  if (match) return match[0];

  const refs = await fetchWorkspaceRefs(authCookie);
  if (value && value !== DEFAULT_WORKSPACE_ID) {
    for (const [workspaceId, name] of refs) {
      if (workspaceId.toLowerCase() === value.toLowerCase() || name.toLowerCase() === value.toLowerCase()) {
        return workspaceId;
      }
    }
  }
  if (refs.length) return refs[0][0];
  throw new Error(`无法从 "${value}" 解析工作区 ID`);
}

function parseWindow(pctFirst, resetFirst, html) {
  let match = pctFirst.exec(html);
  if (match) return [parseFloat(match[1]), Math.trunc(parseFloat(match[2]))];
  match = resetFirst.exec(html);
  if (match) return [parseFloat(match[2]), Math.trunc(parseFloat(match[1]))];
  return null;
}

function parseQuotaHtml(html, now) {
  const windows = [];
  const pairs = [
    [LABEL_ROLLING, RE_ROLLING_PCT_FIRST, RE_ROLLING_RESET_FIRST],
    [LABEL_WEEKLY, RE_WEEKLY_PCT_FIRST, RE_WEEKLY_RESET_FIRST],
    [LABEL_MONTHLY, RE_MONTHLY_PCT_FIRST, RE_MONTHLY_RESET_FIRST],
  ];
  for (const [label, pctRe, resetRe] of pairs) {
    const parsed = parseWindow(pctRe, resetRe, html);
    if (!parsed) continue;
    const used = Math.max(0, Math.min(100, parsed[0]));
    const resetAt = new Date(now.getTime() + parsed[1] * 1000);
    windows.push({
      label,
      total: 100,
      used,
      remaining: 100 - used,
      percentage: used,
      resetAt: resetAt.toISOString().replace(/\.\d{3}Z$/, 'Z'),
      unit: '%',
    });
  }
  return windows;
}