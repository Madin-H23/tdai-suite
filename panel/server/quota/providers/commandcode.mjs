import { request } from './util.mjs';

// Command Code(commandcode.ai)计费接口,Cookie 鉴权(better-auth 会话)
// 接口与字段参考 CodexBar Sources/CodexBarCore/Providers/CommandCode/CommandCodeUsageFetcher.swift
const API_BASE = 'https://api.commandcode.ai';
const CREDITS_PATH = '/internal/billing/credits';
const SUBSCRIPTIONS_PATH = '/internal/billing/subscriptions';
const WEB_ORIGIN = 'https://commandcode.ai';
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';

// planId → [显示名, 月度额度 USD](官方定价页;credits 接口只给"剩余",总额靠此表算百分比)
const PLANS = {
  'individual-go': ['Go', 10],
  'individual-goat': ['GOAT', 70],
  'individual-pro': ['Pro', 30],
  'individual-pro-v1': ['Pro', 80],
  'individual-max': ['Max', 150],
  'individual-ultra': ['Ultra', 300],
};

export default {
  id: 'commandcode',
  name: 'Command Code',
  fields: [
    {
      key: 'cookie', label: 'Cookie(登录态)', type: 'password', required: true,
      placeholder: '粘贴 commandcode.ai 的 Cookie 请求头(整行或仅值均可)',
      help: '登录 commandcode.ai → F12 → Network → 任一请求 → Request Headers → 复制 Cookie 整行。无本机 CLI 可自动读,浏览器会话 Cookie 需手动粘贴。',
    },
  ],

  async query(creds) {
    const cookie = normalizeCookieHeader(creds.cookie || '');
    if (!cookie) throw new Error('缺少 Cookie');

    const headers = {
      Cookie: cookie,
      Accept: 'application/json, text/plain, */*',
      'Accept-Language': 'en-US,en;q=0.9',
      'User-Agent': USER_AGENT,
      Origin: WEB_ORIGIN,
      Referer: WEB_ORIGIN + '/',
    };

    // 主接口:credits(含 5h/weekly 窗口 + 月度余额)
    const creditsResp = await request(API_BASE + CREDITS_PATH, { headers, raw: true });
    if (creditsResp.status === 401 || creditsResp.status === 403) {
      throw new Error('认证失败 (HTTP ' + creditsResp.status + ')，Cookie 已过期或无效，请重新复制');
    }
    if (creditsResp.status < 200 || creditsResp.status >= 300) {
      throw new Error('Credits API 返回 HTTP ' + creditsResp.status + '：' + (creditsResp.body || '').slice(0, 200));
    }
    let creditsJson;
    try { creditsJson = JSON.parse(creditsResp.body); }
    catch { throw new Error('Credits API 返回非 JSON 内容'); }
    const credits = parseCredits(creditsJson);

    // 订阅信息为可选增强(planId → 月度总额、账单周期重置时间),失败不阻塞主数据
    let sub = null;
    let subErr = null;
    try {
      const subResp = await request(API_BASE + SUBSCRIPTIONS_PATH, { headers, raw: true });
      if (subResp.status >= 200 && subResp.status < 300) {
        sub = parseSubscription(JSON.parse(subResp.body));
      } else {
        subErr = 'HTTP ' + subResp.status;
      }
    } catch (e) { subErr = e.message; }

    return buildResult(credits, sub, subErr, creditsResp.status);
  },
};

/** 兼容三种粘贴形式:整行 "Cookie: xxx"、仅值 "xxx"、多段 cookie 串原样使用 */
function normalizeCookieHeader(raw) {
  let s = String(raw).trim();
  if (!s) return '';
  if (s.toLowerCase().startsWith('cookie:')) s = s.slice(7).trim();
  return s;
}

function toNum(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** resetAt 兼容:epoch 秒 / epoch 毫秒 / ISO8601 字符串 → ISO 字符串;无效 → null */
function toResetAt(v) {
  const n = toNum(v);
  if (n != null && n > 0) {
    const ms = n > 10_000_000_000 ? n : n * 1000;
    return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
  }
  if (typeof v === 'string' && v.trim()) {
    const t = Date.parse(v.trim());
    if (!Number.isNaN(t)) return new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');
  }
  return null;
}

/** windowLimits.fiveHour / weekly → {cap, used, resetAt};cap<=0 视为无此窗口 */
function parseWindow(limits, key) {
  const w = limits && limits[key];
  if (!w || typeof w !== 'object') return null;
  const cap = toNum(w.cap);
  if (cap == null || cap <= 0) return null;
  const used = toNum(w.used) ?? 0;
  return { cap, used, resetAt: toResetAt(w.resetAt) };
}

function parseCredits(json) {
  const credits = json && json.credits;
  if (!credits || typeof credits !== 'object') throw new Error("Credits 响应缺少 'credits' 对象:" + JSON.stringify(json).slice(0, 200));
  const monthlyRemaining = toNum(credits.monthlyCredits);
  if (monthlyRemaining == null) throw new Error('Credits 响应缺少 monthlyCredits');
  const limits = json.windowLimits || credits.windowLimits || {};
  return {
    monthlyRemaining,
    purchased: toNum(credits.purchasedCredits) ?? 0,
    premiumMonthly: toNum(credits.premiumMonthlyCredits) ?? 0,
    opensourceMonthly: toNum(credits.opensourceMonthlyCredits) ?? 0,
    fiveHour: parseWindow(limits, 'fiveHour'),
    weekly: parseWindow(limits, 'weekly'),
    raw: credits,
  };
}

/** {success, data:{planId,status,currentPeriodEnd}|null};data=null = 免费档 */
function parseSubscription(json) {
  if (!json || typeof json.success !== 'boolean') throw new Error('Subscriptions 响应缺少 success 标志');
  if (!json.success) throw new Error('Subscriptions 响应 success=false');
  if (json.data == null) return null;
  const d = json.data;
  if (!d.planId || typeof d.planId !== 'string') throw new Error('Subscriptions 响应缺少 planId');
  return {
    planId: d.planId,
    status: typeof d.status === 'string' ? d.status : 'unknown',
    currentPeriodEnd: toResetAt(d.currentPeriodEnd),
  };
}

function buildResult(credits, sub, subErr, creditsStatus) {
  const windows = [];

  // 5h / weekly 滚动窗口:cap/used 为官方原始单位,原样展示
  for (const [key, label] of [['fiveHour', '5h Rolling'], ['weekly', 'Weekly']]) {
    const w = credits[key];
    if (!w) continue;
    const pct = Math.max(0, Math.min(100, (w.used / w.cap) * 100));
    windows.push({
      label,
      total: w.cap,
      used: w.used,
      remaining: Math.max(0, w.cap - w.used),
      percentage: pct,
      resetAt: w.resetAt,
      unit: '',
    });
  }

  // 月度额度:套餐总额(查表) - 剩余 = 已用;无套餐(免费档)则只报余额
  const plan = sub ? PLANS[sub.planId.toLowerCase()] : null;
  if (plan) {
    const [planName, allowance] = plan;
    const used = Math.max(0, allowance - credits.monthlyRemaining);
    windows.push({
      label: 'Monthly Credits (' + planName + ')',
      total: allowance,
      used,
      remaining: credits.monthlyRemaining,
      percentage: Math.max(0, Math.min(100, (used / allowance) * 100)),
      resetAt: sub.currentPeriodEnd,
      unit: '$',
    });
  }

  const summary = [
    { label: '套餐', value: plan ? plan[0] + (sub.status ? ' · ' + sub.status : '') : (sub ? '未知套餐' : 'Free / 未订阅') },
    { label: '月度余额 (USD)', value: Math.round(credits.monthlyRemaining * 100) / 100 },
    { label: '已购额度 (USD)', value: Math.round(credits.purchased * 100) / 100 },
  ];

  const diagRows = [
    ['Credits 接口', CREDITS_PATH],
    ['HTTP 状态', String(creditsStatus)],
    ['credits.monthlyCredits(剩余)', String(credits.raw.monthlyCredits)],
    ['credits.purchasedCredits', String(credits.raw.purchasedCredits)],
    ['windowLimits.fiveHour', credits.fiveHour ? JSON.stringify(credits.fiveHour) : '(空)'],
    ['windowLimits.weekly', credits.weekly ? JSON.stringify(credits.weekly) : '(空)'],
    ['Subscriptions 接口', SUBSCRIPTIONS_PATH + (subErr ? '(失败:' + subErr + ')' : '')],
    ['data.planId / status', sub ? sub.planId + ' / ' + sub.status : 'null(免费档或未获取)'],
    ['data.currentPeriodEnd', sub && sub.currentPeriodEnd ? sub.currentPeriodEnd : '(空)'],
  ];

  return {
    ok: true,
    updatedAt: new Date().toISOString(),
    summary,
    windows,
    details: [{ title: 'API 原始响应(诊断用)', cols: ['字段', '值'], rows: diagRows }],
  };
}
