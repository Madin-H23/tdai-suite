import { request } from './util.mjs';

// Fireworks：无公开余额端点，出近30天评级花费（CodexBar fireworks.md 明示口径）。
// GET /v1/accounts 列账户 → 逐账户 billing/summary。
export default {
  id: 'fireworks',
  name: 'Fireworks AI',
  fields: [
    { key: 'apiKey', label: 'API Key', type: 'password', required: true, placeholder: 'fireworks.ai API key' },
  ],

  async query(creds) {
    const key = (creds.apiKey || '').trim();
    if (!key) throw new Error('缺少 API Key');
    const hdrs = { Authorization: `Bearer ${key}` };

    const accs = await request('https://api.fireworks.ai/v1/accounts', { headers: hdrs })
      .catch((e) => { throw new Error('Fireworks accounts 失败: ' + e.message); });
    const list = Array.isArray(accs?.accounts) ? accs.accounts : (Array.isArray(accs?.data) ? accs.data : []);
    if (!list.length) throw new Error('Fireworks 账户列表为空');

    const now = new Date();
    const start = new Date(now.getTime() - 30 * 86400 * 1000).toISOString();
    const end = now.toISOString();
    const windows = [];
    const errs = [];
    for (const acc of list.slice(0, 3)) {
      const slug = acc.accountId || acc.slug || acc.id || acc.name;
      if (!slug) continue;
      try {
        const s = await request(`https://api.fireworks.ai/v1/accounts/${encodeURIComponent(slug)}/billing/summary?startTime=${encodeURIComponent(start)}&endTime=${encodeURIComponent(end)}`, { headers: hdrs });
        const d = s?.data || s || {};
        const spend = Number(d.totalAmountDue ?? d.total ?? d.spend ?? (Array.isArray(d.usage) ? d.usage.reduce((a, x) => a + (Number(x.amount) || 0), 0) : NaN));
        if (Number.isFinite(spend)) {
          windows.push({ label: `近30天花费(${String(slug).slice(0, 14)})`, total: null, used: Math.round(spend * 10000) / 10000, remaining: null, percentage: null, unit: 'USD' });
        }
      } catch (e) {
        errs.push(`[${slug}] ${e.message}`);
      }
    }
    if (!windows.length) throw new Error('Fireworks billing/summary 失败: ' + (errs.join('；') || '无数据'));

    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      summary: [{ label: '口径', value: '近30天评级花费（无公开余额端点）' }],
      windows,
      details: errs.length ? [{ title: '部分失败', cols: ['账户', '错误'], rows: errs.map((e) => [e.slice(0, 40), e.slice(40, 160)]) }] : [],
    };
  },
};
