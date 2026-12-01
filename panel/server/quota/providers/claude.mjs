import { request } from './util.mjs';

// Claude（Anthropic Console）：OAuth/Session key 读组织用量报告（CodexBar claude.md 实证端点族）。
// sessionKey 形如 sk-ant-sid01-...（浏览器 claude.ai 会话）；adminKey 形如 sk-ant-admin01-...。
// 两种都探测组织列表 → usage_report。订阅 5h/周窗口无公开 API，此处只出组织级用量与额度余量。
export default {
  id: 'claude',
  name: 'Claude (Anthropic)',
  fields: [
    {
      key: 'sessionKey', label: 'Session Key（claude.ai）', type: 'password', required: false,
      placeholder: 'sk-ant-sid01-...',
      help: 'claude.ai → F12 → Application → Cookies → sessionKey。用于订阅账户的组织用量报告。',
    },
    {
      key: 'adminKey', label: 'Admin API Key（可选）', type: 'password', required: false,
      placeholder: 'sk-ant-admin01-...',
      help: 'console.anthropic.com → API Keys（选 Admin 角色）。用于 API 组织侧用量。二选一。',
    },
  ],

  async query(creds) {
    const sessionKey = (creds.sessionKey || '').trim();
    const adminKey = (creds.adminKey || '').trim();
    if (!sessionKey && !adminKey) throw new Error('缺少 sessionKey 或 adminKey（至少一项）');

    const results = [];
    const errors = [];

    if (sessionKey) {
      try {
        const orgs = await request('https://claude.ai/api/organizations', {
          headers: { Authorization: `Bearer ${sessionKey}`, 'anthropic-client-version': 'claude-cli' },
        });
        const list = Array.isArray(orgs) ? orgs : [];
        if (!list.length) throw new Error('组织列表为空');
        for (const org of list.slice(0, 3)) {
          const name = org.name || org.display_name || org.uuid;
          try {
            const rep = await request(
              `https://api.anthropic.com/v1/organizations/${org.uuid}/usage_report`,
              { headers: { Authorization: `Bearer ${sessionKey}`, 'anthropic-version': '2023-06-01' } },
            );
            results.push(normalizeOrg(name, rep));
          } catch (e) {
            errors.push(`[${name}] usage_report: ${e.message}`);
          }
        }
      } catch (e) {
        errors.push(`sessionKey: ${e.message}`);
      }
    }

    if (adminKey) {
      try {
        const orgs = await request('https://api.anthropic.com/v1/organizations', {
          headers: { 'x-api-key': adminKey, 'anthropic-version': '2023-06-01' },
        });
        for (const org of (orgs?.data || []).slice(0, 3)) {
          const name = org.name || org.id;
          try {
            const rep = await request(
              `https://api.anthropic.com/v1/organizations/${org.id}/usage_report`,
              { headers: { 'x-api-key': adminKey, 'anthropic-version': '2023-06-01' } },
            );
            results.push(normalizeOrg(name, rep));
          } catch (e) {
            errors.push(`[admin:${name}] usage_report: ${e.message}`);
          }
        }
      } catch (e) {
        errors.push(`adminKey: ${e.message}`);
      }
    }

    if (!results.length) {
      throw new Error('Claude 用量获取失败：' + (errors.join('；') || '未知原因'));
    }
    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      summary: [{ label: '口径', value: '组织级 usage_report（订阅 5h/周窗口无公开 API）' }],
      windows: results.flatMap((r) => r.windows),
      details: errors.length
        ? [{ title: '部分失败（诊断）', cols: ['来源', '错误'], rows: errors.map((e) => [e.slice(0, 60), e.slice(60, 180) || '']) }]
        : [],
    };
  },
};

function normalizeOrg(name, rep) {
  const now = Date.now();
  const windows = [];
  // usage_report 的常见形状：{ five_hour: {utilization, resets_at}, seven_day: {...} } 或 data[] 逐日
  for (const [key, label] of [['five_hour', '5h'], ['seven_day', '7天'], ['weekly', '周'], ['thirty_day', '30天'], ['monthly', '月']]) {
    const w = rep?.[key];
    if (!w) continue;
    let pct = Number(w.utilization ?? w.usage_percent ?? w.percentage);
    if (!Number.isFinite(pct)) continue;
    if (pct > 0 && pct <= 1) pct *= 100; // 0..1 小数制归一
    pct = Math.max(0, Math.min(100, pct));
    let resetAt = null;
    const r = w.resets_at ?? w.reset_at ?? w.resetAt;
    if (typeof r === 'string' && !Number.isNaN(Date.parse(r))) resetAt = new Date(r).toISOString();
    else if (Number.isFinite(Number(r)) && Number(r) > 0) resetAt = new Date(Number(r) * (Number(r) > 1e12 ? 1 : 1000)).toISOString();
    windows.push({ label: `${label}(${String(name).slice(0, 12)})`, total: 100, used: pct, remaining: 100 - pct, percentage: pct, resetAt, unit: '%' });
  }
  return { windows };
}
