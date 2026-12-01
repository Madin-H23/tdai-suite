// 认证失败兜底：浏览器本机保存的凭证副本失效（key 轮换/过期）时，
// 它会盖住服务端 keyStore 里存的那份（mergeCreds 语义=本机/表单提交的非空值优先），
// 于是点「查询额度」报认证失败（401/403），而服务端其实有可用凭证。
// 改用服务端已存凭证重试一次，并把「哪些字段该丢弃」告诉前端，让前端清掉本机失效副本。
//
// 触发条件必须同时满足（否则不重试，避免把真错误盖掉）：
//   ① 错误是**认证类**（401 / 403 且错误体指向 key 失效，不是额度/风控/地域限制）；
//   ② 服务端存着该字段且与本次提交值不同。
//
// 2026-10-20 修正：此前把**任何** HTTP 403 都当认证失败——上游额度耗尽/风控/地域
// 限制也常回 403，兜底重试会成功并把**别的账号/套餐**的额度显示出来（且被写进快照）。
// 现改为：401 一律算认证类；403 只有错误体明确指向 key/凭据失效时才算。

/** 错误体里出现这些词 → 确实是"凭据失效"类（而非额度/风控/地域） */
const KEY_FAILURE_RE =
  /(api[\s_-]?key|apikey|credential|authorization|bearer|token)[\s\S]{0,40}?(invalid|expired|not\s*found|revoked|missing|unauthorized|无效|过期|失效|不存在)|(invalid|expired|revoked)[\s\S]{0,20}?(api[\s_-]?key|apikey|credential|token)|(认证失败|鉴权失败|口令错误|密钥无效|key\s+expired)/i;

/**
 * 错误文案是否属于认证失败类。
 * - 401：一律算（凭据无效的标准码）
 * - 403：仅当错误体明确指向 key/凭据失效时算（额度耗尽/风控 403 不算）
 * - 其它文案里的"认证失败 (HTTP 403)"等中文提示按同样的关键词判定
 */
export function isAuthFailure(msg: string): boolean {
  const s = String(msg ?? "");
  if (!s) return false;
  if (/HTTP\s*401|status[=:\s]*401|\b401\b/.test(s)) return true;
  if (/HTTP\s*403|status[=:\s]*403|\b403\b/.test(s)) return KEY_FAILURE_RE.test(s);
  return KEY_FAILURE_RE.test(s);
}

/**
 * 需要用服务端已存凭证重试的字段名列表。
 * 只取「服务端有值 且 与本次提交不同」的字段——相同则重试无意义。
 */
export function authFallbackFields(
  stored: Record<string, string> | undefined,
  submitted: Record<string, string> | undefined,
): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(stored ?? {})) {
    const s = String(v ?? "").trim();
    if (!s) continue;
    const sub = String((submitted ?? {})[k] ?? "").trim();
    if (sub && sub !== s) out.push(k);
  }
  return out;
}
