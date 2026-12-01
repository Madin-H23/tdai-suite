import { request } from './util.mjs';

// Synthetic：API key 配额（官方 GET /v2/quotas；响应形状文档化为多通道，宽松解析）。
export default {
  id: 'synthetic',
  name: 'Synthetic',
  fields: [
    { key: 'apiKey', label: 'API Key', type: 'password', required: true, placeholder: 'dev.synthetic.new → API Keys' },
  ],

  async query(creds) {
    const key = (creds.apiKey || '').trim();
    if (!key) throw new Error('缺少 API Key');
    const r = await request('https://api.synthetic.new/v2/quotas', { headers: { Authorization: `Bearer ${key}` } })
      .catch((e) => { throw new Error('Synthetic quotas 失败: ' + e.message); });

    // 文档说 quota 通道名可能出现在 quotas/quota/limits/usage/entries/subscription 之一；宽松遍历所有
    // 形如 { used, limit|remaining } 或 { percent } 的对象，逐一成窗。
    const windows = [];
    const seen = new Set();
    const walk = (obj, path) => {
      if (!obj || typeof obj !== 'object' || windows.length >= 8) return;
      if (Array.isArray(obj)) { obj.forEach((x, i) => walk(x, `${path}[${i}]`)); return; }
      const pct = Number(obj.percent ?? obj.percentage ?? obj.usage_percent);
      const used = Number(obj.used ?? obj.usage);
      const limit = Number(obj.limit ?? obj.total);
      const remaining = Number(obj.remaining);
      const hasShape = Number.isFinite(pct) || (Number.isFinite(used) && (Number.isFinite(limit) || Number.isFinite(remaining)));
      if (hasShape && !seen.has(path)) {
        seen.add(path);
        let p = Number.isFinite(pct) ? pct : (Number.isFinite(used) && Number.isFinite(limit) && limit > 0 ? (used / limit) * 100 : null);
        if (p !== null && p > 0 && p <= 1) p *= 100;
        if (p === null && Number.isFinite(used) && Number.isFinite(remaining) && used + remaining > 0) {
          p = (used / (used + remaining)) * 100;
        }
        if (p !== null) {
          windows.push({
            label: path.replace(/^(data|quotas|quota)\./, '').slice(0, 28),
            total: Number.isFinite(limit) ? limit : (Number.isFinite(used) && Number.isFinite(remaining) ? used + remaining : 100),
            used: Number.isFinite(used) ? used : null,
            remaining: Number.isFinite(remaining) ? remaining : null,
            percentage: Math.max(0, Math.min(100, p)),
            resetAt: obj.reset_at ?? obj.resetAt ?? null,
            unit: Number.isFinite(limit) && limit !== 100 ? 'req' : '%',
          });
        }
      }
      for (const [k, v] of Object.entries(obj)) {
        if (v && typeof v === 'object') walk(v, path ? `${path}.${k}` : k);
      }
    };
    walk(r?.data || r, '');

    if (!windows.length) throw new Error('Synthetic 响应未解析到配额: ' + JSON.stringify(r).slice(0, 200));
    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      summary: [{ label: '口径', value: 'API 配额（/v2/quotas）' }],
      windows,
      details: [],
    };
  },
};
