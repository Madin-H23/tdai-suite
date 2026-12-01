import { request } from './util.mjs';

// xAI (Grok)：Management API 余额+近30天用量（CodexBar xai.md 实证）。
// 需要 Management Key（console.x.ai → Settings → Management Keys）+ Team ID。
export default {
  id: 'grok',
  name: 'xAI (Grok)',
  fields: [
    { key: 'mgmtKey', label: 'Management API Key', type: 'password', required: true, placeholder: 'xai-...（Management Keys 创建）' },
    { key: 'teamId', label: 'Team ID', type: 'text', required: true, placeholder: 'console.x.ai 团队页可见' },
  ],

  async query(creds) {
    const key = (creds.mgmtKey || '').trim();
    const teamId = (creds.teamId || '').trim();
    if (!key) throw new Error('缺少 Management API Key');
    if (!teamId) throw new Error('缺少 Team ID');
    const hdrs = { Authorization: `Bearer ${key}` };
    const base = 'https://management-api.x.ai/v1';

    const bal = await request(`${base}/billing/teams/${encodeURIComponent(teamId)}/prepaid/balance`, { headers: hdrs })
      .catch((e) => { throw new Error('xAI balance 失败: ' + e.message); });

    const windows = [];
    const pick = (o, ...keys) => { for (const k of keys) { const v = Number(o?.[k]); if (Number.isFinite(v)) return v; } return null; };
    const balBody = bal?.data || bal || {};
    const credits = pick(balBody, 'credits', 'balance', 'available', 'amount');
    if (credits !== null) {
      windows.push({ label: '预付余额', total: null, used: null, remaining: credits, percentage: null, unit: 'USD' });
    } else {
      // 形状未知时把原始字段带出来帮助定位
      throw new Error('xAI 余额响应未识别: ' + JSON.stringify(balBody).slice(0, 200));
    }

    // 近30天用量（best-effort，失败不拖垮）
    try {
      const now = Math.floor(Date.now() / 1000);
      const usage = await request(`${base}/billing/teams/${encodeURIComponent(teamId)}/usage`, {
        method: 'POST',
        headers: { ...hdrs, 'Content-Type': 'application/json' },
        body: JSON.stringify({ start_time: now - 30 * 86400, end_time: now, granularity: 'day' }),
      });
      const uBody = usage?.data || usage || {};
      const spend = pick(uBody, 'total_cost', 'spend', 'total_spend', 'cost');
      if (spend !== null) {
        windows.push({ label: '近30天花费', total: null, used: spend, remaining: null, percentage: null, unit: 'USD' });
      }
    } catch { /* best-effort */ }

    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      summary: [{ label: 'Team', value: teamId }],
      windows,
      details: [],
    };
  },
};
