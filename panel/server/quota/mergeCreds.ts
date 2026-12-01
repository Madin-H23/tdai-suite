// 查询凭证合并：服务端已存凭证打底，表单提交的非空值覆盖。
// 非字符串与纯空白值一律忽略（防表单误提交清空服务端凭证）。
export function mergeCreds(
  stored: Record<string, string>,
  submitted: Record<string, unknown>,
): Record<string, string> {
  const out = { ...stored };
  for (const [k, v] of Object.entries(submitted ?? {})) {
    if (typeof v === "string" && v.trim() !== "") out[k] = v;
  }
  return out;
}
