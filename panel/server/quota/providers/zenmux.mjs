import { request } from './util.mjs';

// ZenMux：聚合网关，订阅详情 + PAYG 余额（CodexBar zenmux.md 实证管理端点，Management Key）。
export default {
  id: 'zenmux',
  name: 'ZenMux',
  fields: [
    { key: 'mgmtKey', label: 'Management API Key', type: 'password', required: true, placeholder: 'zenmux.ai/platform/management 创建' },
  ],

  async query(creds) {
    const key = (creds.mgmtKey || '').trim();
    if (!key) throw new Error('缺少 Management API Key');
    const hdrs = { Authorization: `Bearer ${key}` };
    const base = 'https://zenmux.ai/api/v1/management';

    const sub = await request(`${base}/subscription/detail`, { headers: hdrs })
      .catch((e) => { throw new Error('ZenMux subscription 失败: ' + e.message); });
    const d = sub?.data || sub || {};

    const windows = [];
    const used = Number(d.used ?? d.current_usage ?? d.usage);
    const limit = Number(d.limit ?? d.total ?? d.quota);
    if (Number.isFinite(used) && Number.isFinite(limit) && limit > 0) {
      const pct = Math.max(0, Math.min(100, (used / limit) * 100));
      windows.push({ label: '订阅额度', total: limit, used, remaining: limit - used, percentage: pct, resetAt: d.reset_at ?? d.resetAt ?? null, unit: String(d.unit || 'USD') });
    }

    // PAYG 余额（best-effort）
    try {
      const payg = await request(`${base}/payg/balance`, { headers: hdrs });
      const pd = payg?.data || payg || {};
      const bal = Number(pd.balance ?? pd.amount ?? pd.remaining);
      if (Number.isFinite(bal)) {
        windows.push({ label: 'PAYG 余额', total: null, used: null, remaining: bal, percentage: null, unit: 'USD' });
      }
    } catch { /* best-effort */ }

    if (!windows.length) throw new Error('ZenMux 响应未识别: ' + JSON.stringify(d).slice(0, 200));
    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      summary: [{ label: '计划', value: String(d.plan_name || d.plan || '(未返回)') }],
      windows,
      details: [],
    };
  },
};
