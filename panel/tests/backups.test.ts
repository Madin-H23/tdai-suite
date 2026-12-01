import { describe, it, expect, beforeEach, afterEach } from "vitest";
import supertest from "supertest";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, readdirSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../server/app.js";

let dir: string;

function buildApp() {
  return supertest(
    createApp({
      yamlPath: join(dir, "tdai-gateway.yaml"),
      dataDir: dir,
      logOutPath: join(dir, "gateway.out"),
      gatewayBaseUrl: "http://127.0.0.1:8420",
    }),
  );
}

function mkBak(ts: number, content = "backup") {
  const p = join(dir, `tdai-gateway.yaml.bak-${ts}`);
  writeFileSync(p, content, "utf-8");
  // 显式错开的 mtime（同毫秒并列会让 mtime 排序不确定）
  const d = new Date(Date.UTC(2026, 0, 1) + ts * 1000);
  utimesSync(p, d, d);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tdai-bak-"));
  writeFileSync(join(dir, "tdai-gateway.yaml"), "llm: {}", "utf-8");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("GET /api/backups（备份列表）", () => {
  it("列出数字后缀与语义标签备份（白名单字符集），排除含点/其他文件，按 mtime 倒序", async () => {
    mkBak(100);
    mkBak(300);
    // 2026-10-19 巡检⑬：语义标签备份（bak-20261015-layers 类）曾不可见不可清理
    writeFileSync(join(dir, "tdai-gateway.yaml.bak-20261015-layers"), "x", "utf-8");
    { const p = join(dir, "tdai-gateway.yaml.bak-20261015-layers"); const d = new Date(Date.UTC(2026, 0, 1) + 400 * 1000); utimesSync(p, d, d); }
    writeFileSync(join(dir, "tdai-gateway.yaml.bak-not..digit"), "x", "utf-8"); // 含点→拒（防路径穿越）
    writeFileSync(join(dir, "other-file.txt"), "x", "utf-8");

    const res = await buildApp().get("/api/backups").expect(200);
    const names = res.body.backups.map((b: { name: string }) => b.name);
    expect(names).toHaveLength(3);
    expect(names).toContain("tdai-gateway.yaml.bak-20261015-layers");
    expect(names).toContain("tdai-gateway.yaml.bak-300");
    expect(names).toContain("tdai-gateway.yaml.bak-100");
    expect(names).not.toContain("tdai-gateway.yaml.bak-not..digit");
    // mtime 倒序（显式 mtime：语义标签 400s > 300 > 100）
    expect(names).toEqual(["tdai-gateway.yaml.bak-20261015-layers", "tdai-gateway.yaml.bak-300", "tdai-gateway.yaml.bak-100"]);
    expect(res.body.backups[1]).toMatchObject({ size: 6 });
  });

  it("无备份时返回空数组", async () => {
    const res = await buildApp().get("/api/backups").expect(200);
    expect(res.body.backups).toEqual([]);
  });
});

describe("DELETE /api/backups（清理，保留最近 N 个）", () => {
  it("默认保留最近 3 个，删其余", async () => {
    for (const ts of [1, 2, 3, 4, 5]) mkBak(ts);
    const res = await buildApp().delete("/api/backups").expect(200);
    expect(res.body.removed).toHaveLength(2);
    expect(res.body.kept).toBe(3);
    const files = readdirSync(dir).filter((f) => f.includes(".bak-")).sort();
    expect(files).toEqual(["tdai-gateway.yaml.bak-3", "tdai-gateway.yaml.bak-4", "tdai-gateway.yaml.bak-5"]);
  });

  it("keep 参数可指定保留数量；少于 keep 时零删除", async () => {
    mkBak(1);
    mkBak(2);
    const res = await buildApp().delete("/api/backups?keep=5").expect(200);
    expect(res.body.removed).toHaveLength(0);
    expect(readdirSync(dir).filter((f) => f.includes(".bak-"))).toHaveLength(2);
  });
});

describe("DELETE /api/backups/:name（删单个）", () => {
  it("合法文件名（数字与语义标签）删除成功", async () => {
    mkBak(123);
    writeFileSync(join(dir, "tdai-gateway.yaml.bak-20261015-layers"), "x", "utf-8");
    await buildApp().delete("/api/backups/tdai-gateway.yaml.bak-123").expect(200);
    await buildApp().delete("/api/backups/tdai-gateway.yaml.bak-20261015-layers").expect(200);
    expect(readdirSync(dir).filter((f) => f.includes(".bak-"))).toHaveLength(0);
  });

  it("非法文件名（路径注入/非 bak 形态）→ 400 不落盘", async () => {
    writeFileSync(join(dir, "evil.txt"), "x", "utf-8");
    await buildApp().delete(`/api/backups/${encodeURIComponent("../evil.txt")}`).expect(400);
    await buildApp().delete("/api/backups/tdai-gateway.yaml").expect(400);
    expect(readdirSync(dir)).toContain("evil.txt");
    expect(readdirSync(dir)).toContain("tdai-gateway.yaml");
  });
});
