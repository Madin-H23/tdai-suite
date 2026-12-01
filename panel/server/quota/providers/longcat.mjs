import { request } from './util.mjs';

// LongCat（Meituan）：token-pack 配额（CodexBar longcat.md 实证三端点链）。
// /api/v1/user-current（会话校验+账户名）→ /api/pay/quota/metering/token-packs/summary（主配额）
// → /api/lc-platform/v1/tokenUsage（仅 fallback，#2670 会报陈旧 0）。
export default {
  id: 'longcat',
  name: 'LongCat',
  fields: [
    { key: 'cookie', label: '会话 Cookie', type: 'password', required: true, placeholder: 'longcat 平台登录后的 Cookie 串' },
    {
      key: 'base', label: '站点', type: 'select', required: false,
      options: [
        { value: 'https://longcat.ai', label: 'longcat.ai' },
      ],
    },
  ],

  async query(creds) {
    const cookie = (creds.cookie || '').trim();
    if (!cookie) throw new Error('缺少 Cookie');
    const base = (creds.base || 'https://longcat.ai').replace(/\/+$/, '');
    const hdrs = { Cookie: cookie, Accept: 'application/json', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Gecko/20100101 Firefox/148.0' };

    const me = await request(`${base}/api/v1/user-current`, { headers: hdrs })
      .catch((e) => { throw new Error('LongCat 会话校验失败(检查 Cookie): ' + e.message); });
    const name = me?.data?.name || me?.data?.username || me?.name || '(未知账户)';

    let windows = [];
    try {
      const s = await request(`${base}/api/pay/quota/metering/token-packs/summary`, { headers: hdrs });
      const packs = s?.data?.active_lots || s?.data?.lots || s?.data?.token_packs || [];
      for (const p of (Array.isArray(packs) ? packs : [])) {
        const total = Number(p.total ?? p.original_amount);
        const used = Number(p.used ?? p.consumed_amount);
        if (!Number.isFinite(total) || total <= 0) continue;
        const pct = Number.isFinite(used) ? (used / total) * 100 : null;
        windows.push({
          label: String(p.name || p.pack_name || 'token-pack').slice(0, 24),
          total, used: Number.isFinite(used) ? used : null,
          remaining: Number.isFinite(used) ? total - used : null,
          percentage: pct, resetAt: p.expire_at ?? p.expire_time ?? null, unit: 'tokens',
        });
      }
    } catch { /* 主通道失败时走 fallback */ }

    if (!windows.length) {
      // fallback：legacy tokenUsage（可能报陈旧 0，仅兜底）
      const t = await request(`${base}/api/lc-platform/v1/tokenUsage`, { headers: hdrs })
        .catch((e) => { throw new Error('LongCat tokenUsage 失败: ' + e.message); });
      const td = t?.data || t || {};
      const total = Number(td.total ?? td.total_quota);
      const used = Number(td.used ?? td.used_quota);
      if (Number.isFinite(total) && total > 0) {
        windows.push({ label: '累计额度(legacy)', total, used: Number.isFinite(used) ? used : null, remaining: Number.isFinite(used) ? total - used : null, percentage: Number.isFinite(used) ? (used / total) * 100 : null, resetAt: null, unit: 'tokens' });
      } else {
        throw new Error('LongCat 未解析到配额: ' + JSON.stringify(td).slice(0, 180));
      }
    }

    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      summary: [{ label: '账户', value: String(name) }],
      windows,
      details: [],
    };
  },
};
