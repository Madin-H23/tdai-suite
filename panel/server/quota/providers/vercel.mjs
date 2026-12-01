import { request } from './util.mjs';

// Vercel AI Gateway：团队美元余额 + 终身花费（官方 REST /v1/credits，balance/total_used 十进制字符串）。
export default {
  id: 'vercel',
  name: 'Vercel AI Gateway',
  fields: [
    { key: 'apiKey', label: 'API Key', type: 'password', required: true, placeholder: 'vercel.com → AI Gateway → API Keys' },
  ],

  async query(creds) {
    const key = (creds.apiKey || '').trim();
    if (!key) throw new Error('缺少 API Key');
    const r = await request('https://ai-gateway.vercel.sh/v1/credits', { headers: { Authorization: `Bearer ${key}` } })
      .catch((e) => { throw new Error('Vercel credits 失败: ' + e.message); });
    const d = r?.data || r || {};
    const balance = Number(d.balance);
    const totalUsed = Number(d.total_used);
    if (!Number.isFinite(balance)) throw new Error('Vercel 响应未识别 balance: ' + JSON.stringify(d).slice(0, 200));
    const windows = [{ label: '余额', total: null, used: null, remaining: balance, percentage: null, unit: 'USD' }];
    if (Number.isFinite(totalUsed)) {
      windows.push({ label: '终身花费', total: null, used: totalUsed, remaining: null, percentage: null, unit: 'USD' });
    }
    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      summary: [{ label: '口径', value: 'AI Gateway 团队余额（官方 REST）' }],
      windows,
      details: [],
    };
  },
};
