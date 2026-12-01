// 蒸馏空产出原因标签（上游 v2.0.2+ 的 l1-empty 契约）→ 中文说明与严重度判定。
// 共享给「最近蒸馏」页（DataTabs）与「Last Distill」读数卡（MemoryPage）。
// 未知标签原样展示——上游新增原因值时面板不崩、不猜。

export const EMPTY_REASON_CN: Record<string, string> = {
  llm_error: "上游调用失败",
  empty_response: "上游返回空内容（瞬态，已延后重试）",
  no_json: "模型未返回 JSON 数组",
  parse_fail: "返回内容解析失败",
  not_array: "返回结构非数组",
  empty_scenes: "模型判定无新记忆可记",
  normalized_all_dropped: "全部条目未通过类型校验",
  quality_gate_filtered_all: "全部消息被质量门过滤",
};

export function emptyReasonLabel(reason: string): string {
  return EMPTY_REASON_CN[reason] ?? reason;
}

// 失败类原因：不应显示为「合法空产出」（正常空轮与失败轮对用户是两种事）
const FAILURE_REASONS = new Set(["llm_error", "empty_response", "no_json", "parse_fail", "not_array"]);

export function isEmptyFailure(reason: string | undefined): boolean {
  return !!reason && FAILURE_REASONS.has(reason);
}

// ── 死信错误信息中文化（2026-10-09）：网关/上游原文 → 用户可读中文。
// 未命中模式的原文保留（上游新增错误形态时面板不猜、不崩）。
// 文案可为函数（接收 match）：用于提取捕获组（如 ENOTFOUND 的域名）。
const DEAD_ERROR_CN: Array<[RegExp, string | ((m: RegExpMatchArray) => string)]> = [
  // DNS 解析失败带域名：须排在通用连接失败之前（原文同时含两者特征）
  [/getaddrinfo ENOTFOUND\s+(\S+)/i, (m) => `域名解析失败（${m[1]}）——无法连接上游`],
  // 2026-10-15 补（v3 在役后新现身的三族），具体模式须排在通用族之前：
  [/concurrency reached, current: (\d+), limit: (\d+)/i, (m) => `厂商并发限额已满（当前 ${m[1]}/${m[2]}）——请求被拒，退避后自动重试`],
  [/aborted during LLM call/i, "LLM 调用被中止（打满超时硬期限；厂商侧可能仍继续推理数分钟）"],
  [/structural garbage \((\w+)\)/i, (m) => `模型输出结构垃圾（${m[1] === "no_json" ? "未返回 JSON" : m[1] === "parse_fail" ? "解析失败" : m[1] === "not_array" ? "非数组" : m[1]}），整批延后重试`],
  [/cannot connect to api/i, "上游连接失败（网络不可达或端点异常）"],
  [/no JSON array/i, "模型响应中未找到 JSON 数组（未按契约输出）"],
  [/Endpoint is unavailable/i, "上游端点不可用（凭证/额度/服务异常）"],
  [/速率限制|rate.?limit|Too Many Requests|访问量过大/i, "触发上游速率限制"],
  [/exceeded overall deadline|timeout|超时/i, "调用超时（上游无响应）"],
  [/Unauthorized|401|403|认证失败/i, "认证失败（凭证无效或已过期）"],
  [/ECONNRESET|ECONNREFUSED|socket hang up/i, "网络连接失败"],
  // L3 包装文案兜底（2026-10-22）：网关侧 L3 失败消息此后会带原因尾串（命中上面
  // 的原因族则按原因翻译），但历史消息/无原因族消息只剩层包装——至少把层与动作
  // 译出来。**必须放最后**：含已知原因族的 L3 消息优先按原因翻译，不被本条遮住。
  [/persona generation failed/i, "L3 画像生成失败"],
];

export function deadErrorLabel(msg: string): string {
  const s = String(msg ?? "");
  for (const [re, cn] of DEAD_ERROR_CN) {
    const m = s.match(re);
    if (m) return typeof cn === "function" ? cn(m) : cn;
  }
  return s;
}
