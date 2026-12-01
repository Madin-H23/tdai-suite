import { request } from './util.mjs';

// 阿里云百炼 Token Plan（补充 bailian 已有实现之外的新版订阅接口探索位）：
// 百炼订阅版额度（qwen token-plan 家族）。CodexBar docs/alibaba-token-plan.md 记录了
// cookie 抓取路径，无公开 API-key 端点 —— 此适配器仅做「API-key 模式」占位与显式报错，
// 避免 404 静默。真正订阅版用户继续用 bailian（管理端点）。
export default {
  id: 'qwencloud',
  name: 'Qwen Token Plan',
  fields: [
    {
      key: 'note', label: '说明', type: 'text', required: false,
      placeholder: '此厂商暂无公开 API-key 额度端点',
    },
  ],

  async query() {
    throw new Error(
      'Qwen/百炼 Token Plan（订阅版）需要浏览器 Cookie（home.qwencloud.com 会话），服务端暂不支持。' +
      '阿里云百炼 API 余额请用「阿里云百炼 Token Plan」厂商（bailian）。',
    );
  },
};
