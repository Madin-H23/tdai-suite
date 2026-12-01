// 阶跃星辰 StepFun（2026-11-11 用户需求②）：Step Plan 套餐额度查询。
// 官方文档：https://platform.stepfun.com/docs/zh/step-plan/usage
// 端点：GET https://api.stepfun.com/step_plan/v1/usage（Authorization: Bearer $KEY）
// 响应：查询时刻的套餐额度快照（Credit 制）——quota.credit_buckets[] 各桶
//   total/remaining（Credit 整数字符串）、used_percent（float）、resets_at_ms / expires_at_ms。
// 口径注意：该接口只回额度快照，无调用明细；官网控制台的按模型 token 统计走
//   其内部页面接口（未文档化），服务端不可直连——与 opencode go 同形态，
//   窗口以 used_percent 为准，总量/余量以 Credit 展示。
import { request } from './util.mjs';

const USAGE_API_URL = 'https://api.stepfun.com/step_plan/v1/usage';
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Gecko/20100101 Firefox/148.0';

export default {
  id: 'stepfun',
  name: '阶跃星辰 StepFun',
  fields: [
    {
      key: 'token', label: 'API Key', type: 'password', required: true,
      placeholder: 'platform.stepfun.com → API Keys 创建',
      help: 'Step Plan 订阅账号的 API Key（Bearer 鉴权）。查询 Step Plan 套餐额度快照。',
    },
  ],

  async query(creds) {
    const token = (creds.token || '').trim();
    if (!token) throw new Error('缺少 API Key');

    const resp = await request(USAGE_API_URL, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'User-Agent': USER_AGENT },
      raw: true,
    });
    if (resp.status === 401 || resp.status === 403) {
      throw new Error(`认证失败 (HTTP ${resp.status})，请检查 API Key`);
    }
    if (resp.status < 200 || resp.status >= 300) {
      throw new Error(`Usage API 返回 HTTP ${resp.status}: ${(resp.body || '').slice(0, 200)}`);
    }

    let json;
    try { json = JSON.parse(resp.body); }
    catch { throw new Error('Usage API 返回非 JSON 内容'); }

    const usage = json.usage || json;
    const buckets = Array.isArray(usage?.quota?.credit_buckets) ? usage.quota.credit_buckets : [];
    if (!buckets.length) {
      throw new Error(`Usage API 响应中未解析到额度桶（credit_buckets 为空）：${(resp.body || '').slice(0, 200)}`);
    }

    const plan = usage.plan || {};
    const quota = usage.quota || {};
    const account = usage.account || {};
    const now = Date.now();

    const windows = buckets.map((b) => {
      const total = Number(b.total);
      const remaining = Number(b.remaining);
      const hasNums = Number.isFinite(total) && Number.isFinite(remaining);
      let pct = Number(b.used_percent);
      if (!Number.isFinite(pct) && hasNums && total > 0) {
        pct = ((total - remaining) / total) * 100; // used_percent 缺失时按余量推导
      }
      if (!Number.isFinite(pct)) pct = 0;
      pct = Math.max(0, Math.min(100, pct));
      const resetMs = Number(b.resets_at_ms) > 0 ? Number(b.resets_at_ms) : Number(b.expires_at_ms) > 0 ? Number(b.expires_at_ms) : null;
      return {
        label: bucketLabel(b, plan),
        total: hasNums ? total : null,
        used: hasNums ? Math.max(0, total - remaining) : null,
        remaining: hasNums ? remaining : null,
        percentage: pct,
        resetAt: resetMs ? new Date(resetMs).toISOString().replace(/\.\d{3}Z$/, 'Z') : null,
        unit: 'Credit',
      };
    });

    const summary = [
      { label: '数据源', value: 'Usage API (Bearer)' },
      { label: '套餐', value: plan.name ? String(plan.name) : '—' },
    ];
    if (plan.state) summary.push({ label: '套餐状态', value: String(plan.state) });
    if (quota.state) summary.push({ label: '额度状态', value: String(quota.state) });

    // 诊断明细：桶级原始值（Credit 字符串原样，避免前端 fmtNum 误转）
    const rows = buckets.map((b) => [
      `${bucketLabel(b, plan)}`,
      `余 ${String(b.remaining ?? '—')} / ${String(b.total ?? '—')} Credit · 已用 ${b.used_percent ?? '—'}%`,
    ]);

    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      summary,
      windows,
      details: [
        { title: 'Step Plan 额度桶（诊断）', cols: ['桶', '余量 / 已用'], rows },
        { title: '账号', cols: ['字段', '值'], rows: [['account.id', String(account.id ?? '—')], ['scope', String(usage.scope ?? '—')]] },
      ],
    };
  },
};

/** 桶标签：订阅桶用套餐名（+到期），其余用桶类型 */
function bucketLabel(b, plan) {
  const type = String(b.type ?? 'bucket');
  if (type === 'subscription' && plan?.name) {
    const exp = Number(b.expires_at_ms) > 0 ? new Date(Number(b.expires_at_ms)).toISOString().slice(0, 10) : null;
    return exp ? `${plan.name}（${exp} 到期）` : String(plan.name);
  }
  return type;
}
