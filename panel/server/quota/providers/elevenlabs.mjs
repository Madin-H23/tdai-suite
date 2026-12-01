import { request } from './util.mjs';

// ElevenLabs：订阅字符额度（CodexBar elevenlabs.md 实证 GET /v1/user/subscription，xi-api-key）。
export default {
  id: 'elevenlabs',
  name: 'ElevenLabs',
  fields: [
    { key: 'apiKey', label: 'API Key', type: 'password', required: true, placeholder: 'elevenlabs.io → Profile → API Keys' },
  ],

  async query(creds) {
    const key = (creds.apiKey || '').trim();
    if (!key) throw new Error('缺少 API Key');
    const sub = await request('https://api.elevenlabs.io/v1/user/subscription', { headers: { 'xi-api-key': key } })
      .catch((e) => { throw new Error('ElevenLabs subscription 失败: ' + e.message); });

    const used = Number(sub?.character_count);
    const limit = Number(sub?.character_limit);
    if (!Number.isFinite(used) || !Number.isFinite(limit) || limit <= 0) {
      throw new Error('ElevenLabs 响应未识别: ' + JSON.stringify(sub).slice(0, 200));
    }
    const pct = Math.max(0, Math.min(100, (used / limit) * 100));
    let resetAt = null;
    if (sub?.next_character_count_reset_unix && Number(sub.next_character_count_reset_unix) > 0) {
      resetAt = new Date(Number(sub.next_character_count_reset_unix) * 1000).toISOString();
    }
    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      summary: [
        { label: '套餐', value: String(sub?.tier || '(未返回)') },
        { label: '口径', value: '字符额度（订阅周期）' },
      ],
      windows: [{
        label: '字符额度', total: limit, used, remaining: limit - used, percentage: pct, resetAt, unit: 'chars',
      }],
      details: [],
    };
  },
};
