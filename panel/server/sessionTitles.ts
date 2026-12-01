// 会话 id → 标题映射（L0 多线程治理可见性配套，2026-10-10）。
// 读本机 ZCode 库 session 表（与 quota/localUsage 同一库，只读打开）；
// 任何失败（文件缺失/损坏/无表）回退空映射，调用方按裸 id 降级展示，绝不抛错。
import { DatabaseSync } from "node:sqlite";

export function loadSessionTitles(dbPath: string): Map<string, string> {
  const out = new Map<string, string>();
  try {
    const con = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const rows = con.prepare("select id, title from session").all() as Array<{ id: string; title: string | null }>;
      for (const r of rows) {
        if (r.id && r.title && r.title.trim()) out.set(r.id, r.title.trim());
      }
    } finally {
      con.close();
    }
  } catch {
    /* 库缺失/损坏/无表：空映射 */
  }
  return out;
}
