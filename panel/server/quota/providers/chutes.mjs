import { request } from './util.mjs';

// Chutes：订阅用量 + 配额窗口（CodexBar chutes.md 实证 /users/me/subscription_usage 与 /users/me/quotas）。
export default {
  id: 'chutes',
  name: 'Chutes',
  fields: [
    { key: 'apiKey', label: 'API Key', type: 'password', required: true, placeholder: 'chutes.ai API key' },
  ],

  async query(creds) {
    const key = (creds.apiKey || '').trim();
    if (!key) throw new Error('缺少 API Key');
    const hdrs = { Authorization: `Bearer ${key}` };
    const base = 'https://api.chutes.ai';

    const sub = await request(`${base}/users/me/subscription_usage`, { headers: hdrs })
      .catch((e) => { throw new Error('Chutes subscription_usage 失败: ' + e.message); });

    const windows = [];
    const norm = (label, o) => {
      if (!o) return;
      const used = Number(o.used ?? o.usage ?? o.utilization);
      const limit = Number(o.limit ?? o.total ?? o.limit_per_day);
      let pct = Number(o.percentage ?? o.percent);
      if (!Number.isFinite(pct) && Number.isFinite(used) && Number.isFinite(limit) && limit > 0) pct = (used / limit) * 100;
      if (!Number.isFinite(pct)) return;
      if (pct > 0 && pct <= 1 && (limit === 100 || o.percentage === undefined)) pct = pct; // 保守：不盲目归一
      pct = Math.max(0, Math.min(100, pct));
      windows.push({ label, total: Number.isFinite(limit) ? limit : 100, used: Number.isFinite(used) ? used : pct, remaining: null, percentage: pct, resetAt: o.reset_at ?? o.resetAt ?? null, unit: Number.isFinite(limit) && limit !== 100 ? '次' : '%' });
    };
    norm('订阅用量', sub?.data || sub);
    try {
      const q = await request(`${base}/users/me/quotas`, { headers: hdrs });
      const qd = q?.data || q || {};
      for (const [k, v] of Object.entries(qd)) {
        if (v && typeof v === 'object') norm(String(k), v);
      }
    } catch { /* best-effort */ }

    if (!windows.length) throw new Error('Chutes 响应未解析到窗口: ' + JSON.stringify(sub).slice(0, 200));
    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      summary: [{ label: '计划', value: String((sub?.data || sub)?.plan || '(未返回)') }],
      windows,
      details: [],
    };
  },
};
