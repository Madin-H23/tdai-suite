import { request } from './util.mjs';

// Poe：点数余额 + 近期消耗（CodexBar poe.md 实证 /usage/current_balance 与 /usage/points_history）。
export default {
  id: 'poe',
  name: 'Poe',
  fields: [
    { key: 'apiKey', label: 'API Key', type: 'password', required: true, placeholder: 'poe.com/api/keys 创建' },
  ],

  async query(creds) {
    const key = (creds.apiKey || '').trim();
    if (!key) throw new Error('缺少 API Key');
    const hdrs = { Authorization: `Bearer ${key}` };

    const bal = await request('https://api.poe.com/usage/current_balance', { headers: hdrs })
      .catch((e) => { throw new Error('Poe balance 失败: ' + e.message); });
    const points = Number(bal?.total_points ?? bal?.points ?? bal?.balance ?? (bal?.data?.total_points));
    if (!Number.isFinite(points)) throw new Error('Poe 余额未识别: ' + JSON.stringify(bal).slice(0, 200));

    const windows = [{ label: '点数余额', total: null, used: null, remaining: points, percentage: null, unit: 'points' }];

    // 近30天点数历史（best-effort，取总消耗）
    try {
      const h = await request('https://api.poe.com/usage/points_history', { headers: hdrs });
      const rows = Array.isArray(h?.data?.rows) ? h.data.rows : (Array.isArray(h?.rows) ? h.rows : []);
      const cutoff = Date.now() - 30 * 86400 * 1000;
      let used = 0;
      for (const r of rows) {
        const ts = Number(r.timestamp ?? r.created_at ?? 0);
        if (ts < cutoff) continue;
        used += Number(r.points ?? r.point_cost ?? 0) || 0;
      }
      if (used > 0) {
        windows.push({ label: '近30天消耗', total: null, used, remaining: null, percentage: null, unit: 'points' });
      }
    } catch { /* best-effort */ }

    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      summary: [{ label: '口径', value: '点数余额 + 近30天消耗' }],
      windows,
      details: [],
    };
  },
};
