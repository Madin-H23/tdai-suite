import { request } from './util.mjs';

// OpenAI 平台（API 组织侧）：Admin Key 读 30 天成本/用量（CodexBar openai.md 实证端点）。
// 注意：这是 API Platform 组织口径，不是 ChatGPT/Codex 订阅额度——订阅类无公开 API，不接。
export default {
  id: 'openai',
  name: 'OpenAI 平台',
  fields: [
    {
      key: 'adminKey', label: 'Admin API Key', type: 'password', required: true,
      placeholder: 'sk-admin-...（平台组织管理密钥）',
      help: 'platform.openai.com → Admin Keys 创建。项目密钥无组织成本权限。ChatGPT 订阅额度无公开 API，本项只读平台侧花费。',
    },
  ],

  async query(creds) {
    const key = (creds.adminKey || '').trim();
    if (!key) throw new Error('缺少 Admin API Key');
    const now = Math.floor(Date.now() / 1000);
    const start = now - 30 * 86400;
    const hdrs = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };

    const costs = await request(
      `https://api.openai.com/v1/organization/costs?start_time=${start}&end_time=${now}&limit=180`,
      { headers: hdrs },
    ).catch((e) => { throw new Error('OpenAI Admin API 失败: ' + e.message); });

    // costs.data[]: buckets 聚合行 { results: [{ amount: { value }, ... }] }
    const buckets = Array.isArray(costs?.data) ? costs.data : [];
    let total = 0;
    let currency = 'USD';
    for (const b of buckets) {
      for (const r of b.results || []) {
        const v = Number(r.amount?.value);
        if (Number.isFinite(v)) total += v;
        if (r.amount?.currency) currency = r.amount.currency;
      }
    }
    const windows = [{
      label: '近30天花费', total: null, used: Math.round(total * 100) / 100,
      remaining: null, percentage: null, unit: currency,
    }];
    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      summary: [
        { label: '口径', value: 'API Platform 组织成本（非 ChatGPT 订阅）' },
        { label: '近30天合计', value: total.toFixed(2) + ' ' + currency },
      ],
      windows,
      details: [{
        title: '明细', cols: ['字段', '值'],
        rows: [['buckets 数', String(buckets.length)], ['数据源', '/v1/organization/costs']],
      }],
    };
  },
};
