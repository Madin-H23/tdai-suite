import { request } from './util.mjs';

// OpenRouter：API key 额度上限 + 账户余额（官方 /api/v1/key 与 /api/v1/credits，CodexBar openrouter.md 实证）。
// 口径：/key 给 key 级 usage/limit（百分比）；/credits 给 total_credits/total_usage → 余额。
export default {
  id: 'openrouter',
  name: 'OpenRouter',
  fields: [
    {
      key: 'apiKey', label: 'API Key', type: 'password', required: true,
      placeholder: 'sk-or-v1-...',
      help: 'openrouter.ai/settings/keys 创建。普通 key 与 Management key 均可（Management 可多查 Activity）。',
    },
  ],

  async query(creds) {
    const key = (creds.apiKey || '').trim();
    if (!key) throw new Error('缺少 API Key');
    const hdrs = { Authorization: `Bearer ${key}` };

    const keyInfo = await request('https://openrouter.ai/api/v1/key', { headers: hdrs })
      .catch((e) => { throw new Error('OpenRouter /key 失败: ' + e.message); });
    const k = keyInfo?.data || {};

    const windows = [];
    const limit = Number(k.limit);
    const usage = Number(k.usage);
    if (Number.isFinite(limit) && Number.isFinite(usage) && limit > 0) {
      const pct = Math.max(0, Math.min(100, (usage / limit) * 100));
      let resetAt = null;
      if (Number.isFinite(Number(k.limit_reset)) && k.limit_reset !== null) {
        // limit_reset 可能是周期字符串（monthly/weekly），无具体时间
        resetAt = typeof k.limit_reset === 'string' && !/^\d+$/.test(k.limit_reset) ? null : new Date(Number(k.limit_reset) * 1000).toISOString();
      }
      windows.push({
        label: 'Key 额度', total: limit, used: Math.round(usage * 100) / 100,
        remaining: Math.round((limit - usage) * 100) / 100, percentage: pct,
        resetAt, unit: 'USD',
      });
    }

    // 余额是可选富化：失败不拖垮主结果
    let balance = null;
    let balanceErr = '';
    try {
      const cr = await request('https://openrouter.ai/api/v1/credits', { headers: hdrs });
      const d = cr?.data || {};
      const totalCredits = Number(d.total_credits);
      const totalUsage = Number(d.total_usage);
      if (Number.isFinite(totalCredits) && Number.isFinite(totalUsage)) {
        balance = Math.round((totalCredits - totalUsage) * 10000) / 10000;
      }
    } catch (e) {
      balanceErr = e.message;
    }

    if (!windows.length && balance === null) throw new Error('OpenRouter 未解析到额度/余额数据');

    if (balance !== null) {
      windows.push({ label: '账户余额', total: null, used: null, remaining: balance, percentage: null, unit: 'USD' });
    }

    const isFreeTier = k.is_free_tier === true;
    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      summary: [
        { label: '账户', value: k.email || k.name || '(未提供)' },
        { label: '免费档', value: isFreeTier ? '是（50 次/天）' : '否（充过 $10 → 1000 次/天）' },
        ...(balanceErr ? [{ label: '余额查询', value: '失败: ' + balanceErr.slice(0, 60) }] : []),
      ],
      windows,
      details: [{
        title: 'Key 明细', cols: ['字段', '值'],
        rows: [
          ['key 短名', String(k.name || '')],
          ['limit', String(k.limit ?? '(无上限)')],
          ['usage', String(k.usage ?? '')],
          ['is_free_tier', String(k.is_free_tier ?? '')],
        ],
      }],
    };
  },
};
