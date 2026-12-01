// 服务端测试（2026-11-05 新增）：getLocalUsage 的 models 模型粒度口径。
// 背景：厂商额度页「按模型用量」消费该数组；新增 cacheRead/cacheWrite 两列
// （真实库 model_usage 有 cache_read_input_tokens / cache_creation_input_tokens）。
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { getLocalUsage } from "../server/quota/localUsage.js";

let dir = "";
let dbPath = "";

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "lu-models-"));
  dbPath = join(dir, "fixture.sqlite");
  const db = new DatabaseSync(dbPath);
  db.exec(`
    create table model_usage (id integer primary key, session_id text, turn_id text, status text,
      query_source text, provider_id text, model_id text, input_tokens integer, output_tokens integer,
      computed_total_tokens integer, cache_read_input_tokens integer,
      cache_creation_input_tokens integer, duration_ms integer,
      first_token_at integer, completed_at integer, started_at integer);
    create table session (id text primary key, title text, directory text, parent_id text);
    create table tool_usage (id integer primary key, tool_name text, status text, started_at integer, duration_ms integer);
    create table turn_usage (session_id text, turn_id text, status text, time_to_first_token_ms integer);
  `);
  const now = Date.now();
  const day = 86400e3;
  const ins = db.prepare(
    `insert into model_usage (id, session_id, turn_id, status, query_source, provider_id, model_id,
       input_tokens, output_tokens, computed_total_tokens, cache_read_input_tokens,
       cache_creation_input_tokens, duration_ms, first_token_at, completed_at, started_at)
     values (?, ?, ?, 'completed', 'main_turn', ?, ?, ?, ?, ?, ?, ?, 1000, ?, ?, ?)`,
  );
  // 模型 A：3 行——今日 / 2 天前 / 40 天前（窗外，须被 7 天窗排除）
  ins.run(1, "s", "t", "opencode", "deepseek-v4.1-flash", 100, 10, 110, 60, 5, now, now, now);
  ins.run(2, "s", "t", "opencode", "deepseek-v4.1-flash", 200, 20, 220, 30, 0, now - 2 * day, now - 2 * day, now - 2 * day);
  ins.run(3, "s", "t", "opencode", "deepseek-v4.1-flash", 50, 5, 55, 10, 15, now - 40 * day, now - 40 * day, now - 40 * day);
  // 模型 B：1 行（3 天前）；total 小于 A 的 7 天窗合计（330 > 130）确保排序可判
  ins.run(4, "s", "t", "bigmodel", "GLM-5.3-Flash", 100, 30, 130, 12, 0, now - 3 * day, now - 3 * day, now - 3 * day);
  // 模型 C：失败态行不计入（status 过滤）
  ins.run(5, "s", "t", "opencode", "failed-model", 999, 999, 1998, 999, 999, now - day, now - day, now - day);
  db.exec(`update model_usage set status='error' where id=5`);
  db.close();
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("getLocalUsage models 模型粒度", () => {
  it("7 天窗：两模型聚合正确，cacheRead/cacheWrite 分列求和，按 total 降序", () => {
    const r = getLocalUsage(7, dbPath);
    expect(r.ok).toBe(true);
    const models = r.models ?? [];
    expect(models.map((m) => m.model)).toEqual(["deepseek-v4.1-flash", "GLM-5.3-Flash"]);

    const a = models[0];
    expect(a?.requests).toBe(2); // 窗外 40 天前行被排除
    expect(a?.input).toBe(300);
    expect(a?.output).toBe(30);
    expect(a?.cacheRead).toBe(90); // 60 + 30
    expect(a?.cacheWrite).toBe(5); // 5 + 0
    expect(a?.total).toBe(330);
    expect(a?.provider).toBe("opencode");

    const b = models[1];
    expect(b?.requests).toBe(1);
    expect(b?.input).toBe(100);
    expect(b?.total).toBe(130);
    expect(b?.cacheWrite).toBe(0);
    // 失败态模型不入列
    expect(models.some((m) => m.model === "failed-model")).toBe(false);
  });

  it("当日窗：只含今日行", () => {
    const r = getLocalUsage(1, dbPath);
    const models = r.models ?? [];
    expect(models).toHaveLength(1);
    expect(models[0]?.model).toBe("deepseek-v4.1-flash");
    expect(models[0]?.requests).toBe(1);
    expect(models[0]?.cacheRead).toBe(60);
    expect(models[0]?.cacheWrite).toBe(5);
  });

  it("全期窗：cacheWrite 跨行求和含窗外行", () => {
    const r = getLocalUsage(3650, dbPath);
    const a = (r.models ?? []).find((m) => m.model === "deepseek-v4.1-flash");
    expect(a?.requests).toBe(3);
    expect(a?.cacheWrite).toBe(20); // 5 + 0 + 15
  });
});
