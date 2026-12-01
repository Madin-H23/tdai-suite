import { describe, it, expect, beforeEach, afterEach } from "vitest";
import supertest from "supertest";
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseBatKeys, upsertBatKey, BatKeyStore } from "../server/keyStore.js";
import { createApp } from "../server/app.js";

let dir: string;
const BAT_FIXTURE = `@echo off
rem key 注入区
set "TDAI_KEY_OPENCODE=sk-existing"
set "TDAI_KEY_DEEPSEEK=sk-ds"

npx tsx server.ts
`;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tdai-keystore-"));
  writeFileSync(join(dir, "start-gateway-hidden.bat"), BAT_FIXTURE, "utf-8");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const batPath = () => join(dir, "start-gateway-hidden.bat");

describe("keyStore（读/写启动脚本 set 行）", () => {
  it("parseBatKeys 提取全部 set 行", () => {
    const m = parseBatKeys(batPath());
    expect(m.get("TDAI_KEY_OPENCODE")).toBe("sk-existing");
    expect(m.get("TDAI_KEY_DEEPSEEK")).toBe("sk-ds");
    expect(m.size).toBe(2);
  });

  it("upsert 替换既有变量并保留其余行与注释（CRLF）", () => {
    upsertBatKey(batPath(), "TDAI_KEY_OPENCODE", "sk-new");
    const text = readFileSync(batPath(), "utf-8");
    expect(text).toContain(`set "TDAI_KEY_OPENCODE=sk-new"`);
    expect(text).toContain("rem key 注入区");
    expect(text).toContain(`set "TDAI_KEY_DEEPSEEK=sk-ds"`);
    expect(text).toContain("npx tsx server.ts");
    expect(text).toContain("\r\n");
    expect(readdirSync(dir).filter((f) => f.startsWith("start-gateway-hidden.bat.bak-"))).toHaveLength(1);
  });

  it("upsert 追加新变量", () => {
    upsertBatKey(batPath(), "TDAI_KEY_ZHIPU", "sk-zp");
    expect(parseBatKeys(batPath()).get("TDAI_KEY_ZHIPU")).toBe("sk-zp");
  });

  it("非法变量名/空 key → 抛错不落盘", () => {
    expect(() => upsertBatKey(batPath(), "bad name!", "v")).toThrow(/非法环境变量名/);
    expect(() => upsertBatKey(batPath(), "TDAI_KEY_X", "")).toThrow(/不能为空/);
    expect(readdirSync(dir).filter((f) => f.includes(".bak-"))).toHaveLength(0);
  });

  it("BatKeyStore.get 进程 env 优先、set 同时落 bat 与内存", () => {
    const store = new BatKeyStore(batPath());
    expect(store.get("TDAI_KEY_OPENCODE")).toBe("sk-existing");
    store.set("TDAI_KEY_ZHIPU", "sk-zp");
    expect(store.get("TDAI_KEY_ZHIPU")).toBe("sk-zp"); // 内存立即生效（无需重启面板）
    expect(parseBatKeys(batPath()).get("TDAI_KEY_ZHIPU")).toBe("sk-zp"); // 已落 bat（供 Gateway 重启注入）
  });
});

describe("POST /api/keys + 测连通 resolve", () => {
  it("保存 key 后 models-fetch 立即用上（无需重启），响应不回显 key", async () => {
    let seenAuth = "";
    const spy = (async (url: unknown, init?: { headers?: Record<string, string> }) => {
      seenAuth = init?.headers?.Authorization ?? "";
      return { ok: true, status: 200, json: async () => ({ data: [{ id: "m1" }] }) };
    }) as unknown as typeof fetch;
    const app = supertest(
      createApp({
        yamlPath: join(dir, "tdai-gateway.yaml"),
        dataDir: dir,
        logOutPath: join(dir, "gateway.out"),
        gatewayBaseUrl: "http://127.0.0.1:8420",
        fetchImpl: spy,
        providerEnv: {},
        batPath: batPath(),
      }),
    );
    await app.post("/api/keys").send({ apiKeyEnv: "TDAI_KEY_NEWV", keyValue: "sk-secret" }).expect(200);
    const res = await app
      .post("/api/models/fetch")
      .send({ baseUrl: "https://api.n.com/v1", apiKeyEnv: "TDAI_KEY_NEWV" })
      .expect(200);
    expect(seenAuth).toBe("Bearer sk-secret");
    expect(JSON.stringify(res.body)).not.toContain("sk-secret");
  });

  it("空 key / 非法变量名 → 400", async () => {
    const app = supertest(
      createApp({
        yamlPath: join(dir, "tdai-gateway.yaml"),
        dataDir: dir,
        logOutPath: join(dir, "gateway.out"),
        gatewayBaseUrl: "http://127.0.0.1:8420",
        batPath: batPath(),
      }),
    );
    await app.post("/api/keys").send({ apiKeyEnv: "X", keyValue: "" }).expect(400);
    await app.post("/api/keys").send({ apiKeyEnv: "bad name", keyValue: "v" }).expect(400);
  });
});

describe("upsertBatKey 备份自清理（2026-10-19 巡检⑬：含明文 key 的备份只留最近 3 份）", () => {
  it("预置 4 份旧备份，upsert 后总数回落到 3 且最旧的被清", () => {
    for (let i = 1; i <= 4; i++) {
      const p = join(dir, `start-gateway-hidden.bat.bak-old${i}`);
      writeFileSync(p, "old", "utf-8");
      const d = new Date(2020, 0, i);
      utimesSync(p, d, d); // 显式旧 mtime，排序确定性
    }
    upsertBatKey(batPath(), "TDAI_KEY_OPENCODE", "sk-new");
    const left = readdirSync(dir).filter((f) => f.includes(".bak-")).sort();
    expect(left).toHaveLength(3);
    // 今天刚生成的备份（无 old 前缀）+ 两份较新旧份；最旧的 old1 被清
    expect(left.some((f) => !f.includes("old"))).toBe(true);
    expect(left.some((f) => f.endsWith("old4"))).toBe(true);
    expect(left.some((f) => f.endsWith("old1"))).toBe(false);
  });
});
