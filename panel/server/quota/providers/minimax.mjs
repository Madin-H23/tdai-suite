import { request } from './util.mjs';

// MiniMax Coding Plan：/v1/api/openplatform/coding_plan/remains（CodexBar minimax.md 实证端点）。
// API token（sk-cp-... 或平台 token）走 platform.minimax.io；Cookie 方式留 manual 兜底。
export default {
  id: 'minimax',
  name: 'MiniMax',
  fields: [
    { key: 'token', label: 'Coding Plan Token', type: 'password', required: true, placeholder: 'sk-cp-... 或平台 API token' },
    {
      key: 'base', label: '站点', type: 'select', required: false,
      options: [
        { value: 'https://platform.minimax.io', label: '国际 (platform.minimax.io)' },
        { value: 'https://platform.minimaxi.com', label: '中国 (platform.minimaxi.com)' },
      ],
    },
  ],

  async query(creds) {
    const token = (creds.token || '').trim();
    if (!token) throw new Error('缺少 Token');
    const base = (creds.base || 'https://platform.minimax.io').replace(/\/+$/, '');
    const r = await request(`${base}/v1/api/openplatform/coding_plan/remains`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    }).catch(async (e1) => {
      // 部分部署用 Cookie 语义的鉴权头；再试一次 Authorization 直传 token
      return await request(`${base}/v1/api/openplatform/coding_plan/remains`, {
        headers: { Authorization: token, Accept: 'application/json' },
      }).catch((e2) => { throw new Error('MiniMax remains 失败: ' + (e2.message || e1.message)); });
    });

    const d = r?.data || r || {};
    const windows = [];
    const models = Array.isArray(d.models) ? d.models : (d.model_usages || []);
    for (const m of models) {
      const used = Number(m.current_window?.usage_percent ?? m.usage_percent ?? m.percent);
      if (!Number.isFinite(used)) continue;
      const pct = used > 0 && used <= 1 ? used * 100 : used;
      windows.push({
        label: String(m.model || m.name || 'default'), total: 100,
        used: Math.min(100, Math.max(0, pct)), remaining: 100 - Math.min(100, Math.max(0, pct)),
        percentage: pct, resetAt: m.current_window?.reset_at ?? null, unit: '%',
      });
    }
    // 单窗口形状兜底
    if (!windows.length) {
      const single = Number(d.usage_percent ?? d.remain_percent === undefined ? d.usage_percent : (100 - d.remain_percent));
      if (Number.isFinite(single)) {
        const pct = single > 0 && single <= 1 ? single * 100 : single;
        windows.push({ label: '套餐用量', total: 100, used: pct, remaining: 100 - pct, percentage: pct, resetAt: null, unit: '%' });
      }
    }
    if (!windows.length) throw new Error('MiniMax 响应未解析到用量: ' + JSON.stringify(d).slice(0, 200));

    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      summary: [{ label: '套餐', value: String(d.plan_name || d.plan || '(未返回)') }],
      windows,
      details: [],
    };
  },
};
