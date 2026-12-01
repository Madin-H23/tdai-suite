import { request } from './util.mjs';

// Kimi Code（kimi.com/code 订阅）：GET /coding/v1/usages（CodexBar kimi.md 实证）。
// 与 Kimi 开放平台（moonshot id）是两套体系，key 不通用。
export default {
  id: 'kimi',
  name: 'Kimi Code',
  fields: [
    { key: 'apiKey', label: 'API Key', type: 'password', required: true, placeholder: 'kimi-code key（console 创建）' },
    {
      key: 'host', label: '区域', type: 'select', required: false,
      options: [
        { value: 'https://api.kimi.com', label: '中国大陆 (api.kimi.com)' },
        { value: 'https://api.kimi.ai', label: '国际 (api.kimi.ai)' },
      ],
    },
  ],

  async query(creds) {
    const key = (creds.apiKey || '').trim();
    if (!key) throw new Error('缺少 API Key');
    const host = (creds.host || 'https://api.kimi.com').replace(/\/+$/, '');
    const u = await request(`${host}/coding/v1/usages`, { headers: { Authorization: `Bearer ${key}` } })
      .catch((e) => { throw new Error('Kimi Code usages 失败: ' + e.message); });

    const windows = [];
    const items = Array.isArray(u) ? u : (u?.data?.items || u?.data || u?.usages || []);
    const now = Date.now();
    for (const it of (Array.isArray(items) ? items : [])) {
      const label = String(it.window_name || it.name || it.label || it.window || '');
      const used = Number(it.usage_percent ?? it.percentage ?? it.used_percent);
      const pct = Number.isFinite(used) ? (used > 0 && used <= 1 ? used * 100 : used) : null;
      if (pct === null) continue;
      let resetAt = null;
      const r = it.reset_at ?? it.resetAt ?? it.reset_time;
      if (typeof r === 'string' && !Number.isNaN(Date.parse(r))) resetAt = new Date(r).toISOString();
      else if (Number.isFinite(Number(r)) && Number(r) > 0) resetAt = new Date(Number(r) > 1e12 ? Number(r) : now + Number(r) * 1000).toISOString();
      windows.push({
        label: label || `窗口${windows.length + 1}`, total: 100, used: Math.min(100, Math.max(0, pct)),
        remaining: 100 - Math.min(100, Math.max(0, pct)), percentage: pct, resetAt, unit: '%',
      });
    }
    if (!windows.length) throw new Error('Kimi Code 响应未解析到窗口: ' + JSON.stringify(u).slice(0, 200));

    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      summary: [
        { label: '会员', value: String(u?.data?.membership_type || u?.membership || '(未返回)') },
        { label: '区域', value: host.includes('.cn') ? '中国大陆' : '国际' },
      ],
      windows,
      details: [],
    };
  },
};
