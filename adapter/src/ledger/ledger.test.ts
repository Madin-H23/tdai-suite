import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync, mkdirSync, unlinkSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  recordChange,
  rollback,
  readLedger,
  LedgerCorruptedError,
  LedgerUnknownTxError,
  LedgerAlreadyRolledBackError,
  LedgerFileDriftedError,
} from "./ledger.js";

/**
 * T03 事务账本与备份回滚(GWT,issue #3):
 * - apply 后 rollback → 目标文件与原文件逐字节一致
 * - 账本损坏 → 读取明示降级且不崩
 * - 连续两次 apply+rollback → 顺序回滚正确
 * 纪律:回滚不删除账本条目(可审计,标记 rolledBack);新建文件的回滚=删除该文件。
 */

let dir: string;
let ledgerPath: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tdai-ledger-test-"));
  ledgerPath = join(dir, "state.json");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("T03 账本与回滚", () => {
  it("GWT: Given apply 后 rollback Then 目标文件与原文件逐字节一致(含中文与 CRLF)", () => {
    const file = join(dir, "settings.json");
    const original = '{\r\n  "name": "原始配置",\r\n  "keep": true\r\n}\r\n';
    writeFileSync(file, original, "utf-8");

    const tx = recordChange(file, '{"name":"新配置"}', { ledgerPath, tool: "T03-test" });
    expect(readFileSync(file, "utf-8")).toBe('{"name":"新配置"}');
    // 备份文件存在且与原文一致
    expect(existsSync(tx.backupPath)).toBe(true);
    expect(readFileSync(tx.backupPath, "utf-8")).toBe(original);

    rollback(tx.txId, { ledgerPath });
    expect(readFileSync(file, "utf-8")).toBe(original); // 逐字节一致
  });

  it("GWT: Given 连续两次 apply+顺序回滚 Then 先回 tx2 再回 tx1 语义正确", () => {
    const file = join(dir, "config.json");
    writeFileSync(file, "v0", "utf-8");
    const tx1 = recordChange(file, "v1", { ledgerPath, tool: "T03-test" });
    const tx2 = recordChange(file, "v2", { ledgerPath, tool: "T03-test" });
    expect(readFileSync(file, "utf-8")).toBe("v2");

    rollback(tx2.txId, { ledgerPath });
    expect(readFileSync(file, "utf-8")).toBe("v1"); // 回到 tx1 后状态
    rollback(tx1.txId, { ledgerPath });
    expect(readFileSync(file, "utf-8")).toBe("v0"); // 回到最初
  });

  it("GWT: Given 账本损坏 When 读取 Then 明示降级且不崩", () => {
    writeFileSync(ledgerPath, "{ corrupted!!", "utf-8");
    const state = readLedger({ ledgerPath });
    expect(state.corrupted).toBe(true);
    expect(state.entries).toEqual([]);
    // 回滚在账本损坏时明确报错(不能静默假装成功)
    expect(() => rollback("any-tx", { ledgerPath })).toThrow(LedgerCorruptedError);
  });

  it("GWT: Given 回滚过的 tx 再次 rollback Then 报已回滚(防重复回滚)", () => {
    const file = join(dir, "f.txt");
    writeFileSync(file, "a", "utf-8");
    const tx = recordChange(file, "b", { ledgerPath, tool: "T03-test" });
    rollback(tx.txId, { ledgerPath });
    expect(() => rollback(tx.txId, { ledgerPath })).toThrow(LedgerAlreadyRolledBackError);
    expect(readFileSync(file, "utf-8")).toBe("a");
  });

  it("GWT: Given 未知 txId When rollback Then 报未知事务", () => {
    expect(() => rollback("no-such-tx", { ledgerPath })).toThrow(LedgerUnknownTxError);
  });

  it("语义: 新建文件的回滚=删除该文件(恢复「不存在」状态)", () => {
    const file = join(dir, "created.json");
    const tx = recordChange(file, '{"fresh":true}', { ledgerPath, tool: "T03-test" });
    expect(existsSync(file)).toBe(true);
    rollback(tx.txId, { ledgerPath });
    expect(existsSync(file)).toBe(false);
  });

  it("审计: 回滚后账本条目仍在且标记 rolledBack(不删除条目)", () => {
    const file = join(dir, "f.txt");
    writeFileSync(file, "a", "utf-8");
    const tx = recordChange(file, "b", { ledgerPath, tool: "T03-test" });
    rollback(tx.txId, { ledgerPath });
    const state = readLedger({ ledgerPath });
    expect(state.corrupted).toBe(false);
    const entry = state.entries.find((e) => e.txId === tx.txId);
    expect(entry?.rolledBack).toBe(true);
  });

  it("GWT(非默认输入): 中文文件名+嵌套目录+备份命名含工具标识", () => {
    const file = join(dir, "子目录", "配置.yaml");
    const tx = recordChange(file, "内容: 新", { ledgerPath, tool: "t02-config-writer" });
    expect(tx.backupPath).toContain(".bak-");
    expect(tx.backupPath).toContain("t02-config-writer");
    rollback(tx.txId, { ledgerPath });
    expect(existsSync(file)).toBe(false); // 原本不存在 → 回滚后删除
  });
});

describe("T03 审查修复(四件套闭环)", () => {
  it("P0: recordChange 带 keys → 账本条目按叶子键记录(T02 交接,供 guardKeys)", () => {
    const file = join(dir, "settings.json");
    writeFileSync(file, "{}", "utf-8");
    const tx = recordChange(file, '{"model":"m1"}', {
      ledgerPath,
      tool: "T03-test",
      keys: ["model", "provider.baseUrl"],
    });
    const state = readLedger({ ledgerPath });
    const entry = state.entries.find((e) => e.txId === tx.txId);
    expect(entry?.keys).toEqual(["model", "provider.baseUrl"]);
    // 回滚后条目与 keys 仍保留(审计)
    rollback(tx.txId, { ledgerPath });
    const after = readLedger({ ledgerPath });
    expect(after.entries.find((e) => e.txId === tx.txId)?.keys).toEqual([
      "model",
      "provider.baseUrl",
    ]);
  });

  it("P1: 账本条目结构半损坏(缺 file 字段)→ 读取明示降级,rollback 拒绝不硬抛", () => {
    writeFileSync(
      ledgerPath,
      JSON.stringify({
        version: 1,
        entries: [{ txId: "broken", rolledBack: false }], // 缺 file/backupPath 等
      }),
      "utf-8",
    );
    const state = readLedger({ ledgerPath });
    expect(state.corrupted).toBe(true);
    expect(() => rollback("broken", { ledgerPath })).toThrow(LedgerCorruptedError);
  });

  it("P1: apply 后文件被外部改动 → rollback 抛 LedgerFileDriftedError(不静默覆盖)", () => {
    const file = join(dir, "f.txt");
    writeFileSync(file, "a", "utf-8");
    const tx = recordChange(file, "b", { ledgerPath, tool: "T03-test" });
    writeFileSync(file, "USER-EDIT", "utf-8"); // 外部改动
    expect(() => rollback(tx.txId, { ledgerPath })).toThrow(LedgerFileDriftedError);
    expect(readFileSync(file, "utf-8")).toBe("USER-EDIT"); // 用户改动保留
  });

  it("P1: 新建文件被外部改动 → rollback 拒绝;被外部删除 → 直接标记 rolledBack", () => {
    const f1 = join(dir, "created1.json");
    const t1 = recordChange(f1, '{"new":1}', { ledgerPath, tool: "T03-test" });
    writeFileSync(f1, "USER-EDIT", "utf-8");
    expect(() => rollback(t1.txId, { ledgerPath })).toThrow(LedgerFileDriftedError);

    const f2 = join(dir, "created2.json");
    const t2 = recordChange(f2, '{"new":2}', { ledgerPath, tool: "T03-test" });
    rmSync(f2); // 用户删除了新建文件 → 已是目标状态
    rollback(t2.txId, { ledgerPath });
    const state = readLedger({ ledgerPath });
    expect(state.entries.find((e) => e.txId === t2.txId)?.rolledBack).toBe(true);
  });

  it("P1: 账本损坏时 recordChange 拒绝记录(防覆盖历史)", () => {
    writeFileSync(ledgerPath, "{ corrupted!!", "utf-8");
    const file = join(dir, "f.txt");
    writeFileSync(file, "a", "utf-8");
    expect(() =>
      recordChange(file, "b", { ledgerPath, tool: "T03-test" }),
    ).toThrow(LedgerCorruptedError);
    expect(readFileSync(file, "utf-8")).toBe("a"); // 未被写入
  });

  it("P2: tool 含非法字符 / file 非绝对路径 → 前置拒绝", () => {
    const file = join(dir, "f.txt");
    expect(() =>
      recordChange(file, "x", { ledgerPath, tool: "../escape" }),
    ).toThrow(/tool/);
    expect(() =>
      recordChange("relative/f.txt", "x", { ledgerPath, tool: "ok" }),
    ).toThrow(/绝对路径/);
  });

  // T12 审查 P1-3:同 txId 多 entry 聚合回滚 + 备份缺失预检(阶段一全只读,不动任何文件)
  it("T12: 同 txId 三文件聚合回滚(单事务一次还原)", () => {
    const f1 = join(dir, "agg1.txt");
    const f2 = join(dir, "agg2.txt");
    const f3 = join(dir, "agg3.txt");
    writeFileSync(f1, "a1", "utf-8"); // beforeExisted=true
    writeFileSync(f2, "a2", "utf-8");
    const tx = recordChange(f1, "b1", { ledgerPath, tool: "T12-test" });
    recordChange(f2, "b2", { ledgerPath, tool: "T12-test", txId: tx.txId });
    recordChange(f3, "b3", { ledgerPath, tool: "T12-test", txId: tx.txId }); // 新建文件
    rollback(tx.txId, { ledgerPath });
    expect(readFileSync(f1, "utf-8")).toBe("a1");
    expect(readFileSync(f2, "utf-8")).toBe("a2");
    expect(existsSync(f3)).toBe(false); // 新建回滚=删除
    const state = readLedger({ ledgerPath });
    expect(state.entries.filter((e) => e.txId === tx.txId).every((e) => e.rolledBack)).toBe(true);
  });

  it("T12: 多 entry 中一条漂移→全体不还原(阶段一短路)", () => {
    const f1 = join(dir, "dr1.txt");
    const f2 = join(dir, "dr2.txt");
    writeFileSync(f1, "a1", "utf-8");
    writeFileSync(f2, "a2", "utf-8");
    const tx = recordChange(f1, "b1", { ledgerPath, tool: "T12-test" });
    recordChange(f2, "b2", { ledgerPath, tool: "T12-test", txId: tx.txId });
    writeFileSync(f1, "external-edit", "utf-8"); // f1 漂移
    expect(() => rollback(tx.txId, { ledgerPath })).toThrow(LedgerFileDriftedError);
    expect(readFileSync(f2, "utf-8")).toBe("b2"); // f2 未被还原(阶段一短路)
  });

  it("T12: 备份缺失→阶段一中止且不动任何文件(消除半还原态)", () => {
    const f1 = join(dir, "bk1.txt");
    const f2 = join(dir, "bk2.txt");
    writeFileSync(f1, "a1", "utf-8");
    writeFileSync(f2, "a2", "utf-8");
    const tx = recordChange(f1, "b1", { ledgerPath, tool: "T12-test" });
    const second = recordChange(f2, "b2", { ledgerPath, tool: "T12-test", txId: tx.txId });
    rmSync(second.backupPath); // 删 f2 备份
    expect(() => rollback(tx.txId, { ledgerPath })).toThrow(LedgerCorruptedError);
    expect(readFileSync(f1, "utf-8")).toBe("b1"); // f1 未被还原(半还原态消除)
    expect(readFileSync(f2, "utf-8")).toBe("b2");
  });
});

/** T16 GWT③ 覆盖率≥90%:补账本异常分支(账本不可读/schema 不符/原子写失败/文件外部删除/备份缺失)。 */
describe("T16 账本异常分支(覆盖率补齐)", () => {
  it("账本路径指向目录(不可读)→ LedgerCorruptedError 中文错", () => {
    mkdirSync(ledgerPath); // 目录当账本
    expect(() => readLedger({ ledgerPath })).toThrow(LedgerCorruptedError);
    expect(() => readLedger({ ledgerPath })).toThrow(/不可读|权限/);
  });

  it("账本 schema 不符(version≠1)→ corrupted=true", () => {
    writeFileSync(ledgerPath, JSON.stringify({ version: 2, entries: [] }), "utf-8");
    expect(readLedger({ ledgerPath }).corrupted).toBe(true);
  });

  it("账本 entries 非数组 → corrupted=true", () => {
    writeFileSync(ledgerPath, JSON.stringify({ version: 1, entries: "nope" }), "utf-8");
    expect(readLedger({ ledgerPath }).corrupted).toBe(true);
  });

  it("原子写 recordChange 成功路径 → 无 .tmp 残留(原子 rename 后清理)", () => {
    const f = join(dir, "target.txt");
    writeFileSync(f, "v1", "utf-8");
    const tx = recordChange(f, "v2", { ledgerPath, tool: "t16" });
    expect(tx.txId).toBeTruthy();
    // rename 成功 → 不应残留 .tmp-* 文件
    const leftovers = readdirSync(dir).filter((n) => /\.tmp-/.test(n));
    expect(leftovers.length).toBe(0);
  });

  it("rollback:beforeExisted=true 的文件被外部删除 → LedgerFileDriftedError", () => {
    const f = join(dir, "external-del.txt");
    writeFileSync(f, "orig", "utf-8");
    const tx = recordChange(f, "new", { ledgerPath, tool: "t16" });
    unlinkSync(f); // 外部删除本事务写入的文件
    expect(() => rollback(tx.txId, { ledgerPath })).toThrow(LedgerFileDriftedError);
  });

  it("rollback:beforeExisted=true 且备份文件缺失 → LedgerCorruptedError", () => {
    const f = join(dir, "bak-missing.txt");
    writeFileSync(f, "orig", "utf-8");
    const tx = recordChange(f, "new", { ledgerPath, tool: "t16" });
    const entries = JSON.parse(readFileSync(ledgerPath, "utf-8")).entries;
    const bak = entries.find((e: { txId: string }) => e.txId === tx.txId).backupPath;
    unlinkSync(bak); // 删备份
    expect(() => rollback(tx.txId, { ledgerPath })).toThrow(LedgerCorruptedError);
  });
});
