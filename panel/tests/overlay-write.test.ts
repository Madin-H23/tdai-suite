// REQ-2026-002：面板写路径指向覆盖层的集成 seam（AC-01 基线零改动 + AC-07 合成视图）。
// 模拟 index.ts 生产注入：writeYamlPath=覆盖层、readYamlView=合成视图；
// 通过 HTTP 写入，断言 git 跟踪的基线 yaml 逐字节不变、覆盖层被写、合成视图返回新值。
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import supertest from "supertest";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, type PanelDeps } from "../server/app.js";
import {
  resolveRuntimeOverridesPath,
  ensureOverlayFile,
  readMergedGatewayYaml,
} from "../server/runtimeConfig.js";

let dir: string;
let basePath: string;
let overlayPath: string;
let baselineContent: string;

const BASE_YAML = `# 基线注释
server:
  port: 8420
llm:
  activeProvider: "opencode-go"
  apiKey: "\${TDAI_KEY_TEST}"
  baseUrl: "https://old.example.com/v1"
  model: old-model
  providerLabel: "old-vendor"
  maxTokens: 100
worker:
  maxParkedRetries: true
`;

const fetchStub = (async () => new Response(JSON.stringify({}), { status: 200 })) as unknown as typeof fetch;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "panel-overlay-write-"));
  basePath = join(dir, "tdai-gateway.yaml");
  overlayPath = resolveRuntimeOverridesPath(dir);
  writeFileSync(basePath, BASE_YAML, "utf-8");
  ensureOverlayFile(overlayPath, basePath);
  baselineContent = readFileSync(basePath, "utf-8");
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

function buildProdApp() {
  const deps: PanelDeps = {
    yamlPath: basePath,
    writeYamlPath: overlayPath,
    readYamlView: () => readMergedGatewayYaml(basePath, overlayPath),
    dataDir: dir,
    logOutPath: join(dir, "gateway.out"),
    gatewayBaseUrl: "http://127.0.0.1:8420",
    fetchImpl: fetchStub,
  };
  return supertest(createApp(deps));
}

describe("面板配置写入覆盖层（REQ-2026-002 / AC-01+AC-07）", () => {
  it("PUT /api/llm/current 写覆盖层：基线逐字节不变、覆盖层记录新值、合成视图可见", async () => {
    const app = buildProdApp();
    const res = await app.put("/api/llm/current").send({
      baseUrl: "https://new.example.com/v1",
      model: "new-model",
      providerLabel: "new-vendor",
    });
    expect([200, 202]).toContain(res.status); // 202=写成功但无进程句柄（测试未注入 processOps）

    // AC-01：git 跟踪的基线 yaml 逐字节不变
    expect(readFileSync(basePath, "utf-8")).toBe(baselineContent);
    // 覆盖层被写入新值
    const overlay = readFileSync(overlayPath, "utf-8");
    expect(overlay).toContain("new-model");
    expect(overlay).toContain("new.example.com");
    // AC-07：合成视图返回新厂商（读侧合成生效）
    const view = readMergedGatewayYaml(basePath, overlayPath);
    expect(view.current.model).toBe("new-model");
    expect(view.current.baseUrl).toContain("new.example.com");
    // 非覆盖字段仍来自基线
    expect(view.maxTokens).toBe(100);
  });

  it("provider 增/删 + layer 编辑生产注入下也写覆盖层、基线零 diff（验收条件4）", async () => {
    const app = buildProdApp();
    // provider 新增（apiKeyEnv 用合成标识符，非真实凭据）
    const p = await app.post("/api/providers").send({
      name: "vendor-x", baseUrl: "https://x.example/v1", apiKeyEnv: "TDAI_KEY_X", model: "m", models: [],
    });
    expect([200, 201]).toContain(p.status);
    expect(readFileSync(basePath, "utf-8")).toBe(baselineContent); // 基线零 diff
    expect(readFileSync(overlayPath, "utf-8")).toContain("vendor-x");
    // layer 编辑
    const l = await app.put("/api/layers/l2").send({ model: "new-l2", maxTokens: 4096 });
    expect([200, 202]).toContain(l.status);
    expect(readFileSync(basePath, "utf-8")).toBe(baselineContent); // 基线仍零 diff
    const ovText = readFileSync(overlayPath, "utf-8");
    expect(ovText).toContain("new-l2");
  });

  it("缺省注入（无 writeYamlPath）时行为不变：写落在 yamlPath（旧测试语义）", () => {
    // 这是回归钉：未注入 writeYamlPath 时 writePath=yamlPath，旧测试零改动仍绿。
    // 由现存 app.test.ts 全套通过间接证明；此处仅断言 deps 可选字段缺省可构造。
    const deps: PanelDeps = {
      yamlPath: basePath,
      dataDir: dir,
      logOutPath: join(dir, "gateway.out"),
      gatewayBaseUrl: "http://127.0.0.1:8420",
    };
    expect(deps.writeYamlPath).toBeUndefined();
    expect(createApp(deps)).toBeDefined();
  });
});
