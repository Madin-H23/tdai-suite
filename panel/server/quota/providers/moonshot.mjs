import { request } from './util.mjs';

// Moonshot / Kimi 开放平台：纯 API 余额（/v1/users/me/balance，CodexBar moonshot.md 实证）。
// 中区 api.moonshot.cn / 国际区 api.moonshot.ai。注意与 Kimi Code（kimi id）是两个体系。
export default {
  id: 'moonshot',
  name: 'Kimi 开放平台',
  fields: [
    { key: 'apiKey', label: 'API Key', type: 'password', required: true, placeholder: 'sk-...' },
    {
      key: 'region', label: '区域', type: 'select', required: false,
      options: [
        { value: 'https://api.moonshot.cn/v1', label: '中国大陆 (api.moonshot.cn)' },
        { value: 'https://api.moonshot.ai/v1', label: '国际 (api.moonshot.ai)' },
      ],
    },
  ],

  async query(creds) {
    const key = (creds.apiKey || '').trim();
    if (!key) throw new Error('缺少 API Key');
    const base = (creds.region || 'https://api.moonshot.cn/v1').replace(/\/+$/, '');
    const bal = await request(`${base}/users/me/balance`, { headers: { Authorization: `Bearer ${key}` } })
      .catch((e) => { throw new Error('Moonshot balance 失败: ' + e.message); });
    const d = bal?.data || {};
    const available = Number(d.available);
    const total = Number(d.balance);
    if (!Number.isFinite(available)) throw new Error('Moonstick 响应无 available 字段: ' + JSON.stringify(bal).slice(0, 150));
    const windows = [{
      label: '账户余额', total: Number.isFinite(total) ? total : null, used: Number.isFinite(total) ? Math.round((total - available) * 10000) / 10000 : null,
      remaining: available, percentage: null, unit: String(d.currency || 'CNY'),
    }];
    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      summary: [{ label: '区域', value: base.includes('.cn') ? '中国大陆' : '国际' }],
      windows,
      details: [],
    };
  },
};
