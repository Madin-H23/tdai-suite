import { request } from './util.mjs';

// DeepInfra：预付余额 + 当月花费（CodexBar deepinfra.md 实证 /payment/checklist 与 /payment/usage）。
export default {
  id: 'deepinfra',
  name: 'DeepInfra',
  fields: [
    { key: 'apiKey', label: 'API Key', type: 'password', required: true, placeholder: 'deepinfra.com/dash 创建' },
  ],

  async query(creds) {
    const key = (creds.apiKey || '').trim();
    if (!key) throw new Error('缺少 API Key');
    const hdrs = { Authorization: `Bearer ${key}` };

    const cl = await request('https://api.deepinfra.com/payment/checklist?compute_owed=true', { headers: hdrs })
      .catch((e) => { throw new Error('DeepInfra checklist 失败: ' + e.message); });
    const d = cl?.data || cl || {};
    // checklist 常见形状：[{ reason: "recharge", total_remaining_amount: x, ... }] 或对象字段
    let remaining = Number(d.total_remaining_amount ?? d.remaining ?? d.balance);
    if (!Number.isFinite(remaining) && Array.isArray(d)) {
      remaining = d.reduce((a, row) => a + (Number(row?.total_remaining_amount) || 0), 0);
    }
    if (!Number.isFinite(remaining)) throw new Error('DeepInfra 余额未识别: ' + JSON.stringify(d).slice(0, 200));

    const windows = [{ label: '预付余额', total: null, used: null, remaining: Math.round(remaining * 10000) / 10000, percentage: null, unit: 'USD' }];

    // 当月花费（best-effort）
    try {
      const u = await request('https://api.deepinfra.com/payment/usage?from=current', { headers: hdrs });
      const ud = u?.data || u || {};
      const monthSpend = Number(ud.total_cost ?? ud.total ?? ud.amount);
      if (Number.isFinite(monthSpend)) {
        windows.push({ label: '当月花费', total: null, used: Math.round(monthSpend * 10000) / 10000, remaining: null, percentage: null, unit: 'USD' });
      }
    } catch { /* best-effort */ }

    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      summary: [{ label: '口径', value: '预付余额 + 当月花费' }],
      windows,
      details: [],
    };
  },
};
