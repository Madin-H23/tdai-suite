// 中转服务管理路由测试：netstat/spawn/kill 全部注入假实现，绝不触碰真实 relay 进程
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import supertest from "supertest";
import type { Express } from "express";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, type PanelDeps } from "../server/app.js";
import { createRelayManager, parseListeningPids, type RelayOps } from "../server/relays/relayManager.js";

let dir: string;
let servicesPath: string;

const NETSTAT_BOTH = `
  TCP    127.0.0.1:8787         0.0.0.0:0              LISTENING       111
  TCP    127.0.0.1:8789         0.0.0.0:0              LISTENING       222
`;
const NETSTAT_BAI_ONLY = `
  TCP    127.0.0.1:8789         0.0.0.0:0              LISTENING       222
`;

let servicesFixture: { services: Array<Record<string, unknown>> };

// 假 ops 工厂：killTree 委托 kill 保持既有断言语义；parentInfo 缺省无父（单进程模型）
function makeFakeOps(overrides: Partial<RelayOps> = {}): RelayOps {
  return {
    netstat: async () => "",
    kill: () => {},
    killTree: (pid) => overrides.kill?.(pid) ?? undefined,
    parentInfo: async () => null,
    spawnDetached: () => {},
    ...overrides,
  };
}

function buildApp(): Express {
  const deps: PanelDeps = {
    yamlPath: join(dir, "tdai-gateway.yaml"),
    dataDir: join(dir, "data"),
    logOutPath: join(dir, "out.log"),
    gatewayBaseUrl: "http://127.0.0.1:1",
    relayServicesPath: servicesPath,
  };
  return createApp(deps);
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "relay-test-"));
  servicesFixture = {
    services: [
      { id: "gmi", name: "GMI 免费中转", port: 8787, workdir: dir, command: "python.exe", args: ["gmi_relay.py"], env: {}, logFile: join(dir, "relay.log") },
      { id: "bai", name: "B.ai 免费中转", port: 8789, workdir: dir, command: "python.exe", args: ["gmi_relay.py"], env: { GMI_RELAY_PORT: "8789" }, logFile: join(dir, "bai.log") },
    ],
  };
  servicesPath = join(dir, "relay-services.json");
  writeFileSync(servicesPath, JSON.stringify(servicesFixture), "utf-8");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("GET /api/relays（真实 netstat，只验形状）", () => {
  it("返回配置的服务清单，带 running/pids 字段", async () => {
    const res = await supertest(buildApp()).get("/api/relays");
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.services).toHaveLength(2);
    for (const s of res.body.services) {
      expect(typeof s.running).toBe("boolean");
      expect(Array.isArray(s.pids)).toBe(true);
    }
  });
});

describe("parseListeningPids 解析", () => {
  it("只取对应端口的 LISTENING PID", () => {
    expect(parseListeningPids(NETSTAT_BOTH, 8787)).toEqual([111]);
    expect(parseListeningPids(NETSTAT_BOTH, 8789)).toEqual([222]);
    expect(parseListeningPids(NETSTAT_BOTH, 9999)).toEqual([]);
  });
  it("TIME_WAIT 等非 LISTENING 状态不计入", () => {
    expect(parseListeningPids("  TCP 127.0.0.1:8787  1.2.3.4:999  TIME_WAIT  111", 8787)).toEqual([]);
  });
});

describe("manager start/stop（假 ops 注入）", () => {
  it("start：杀旧监听 → 拉起 → 探活成功", async () => {
    let phase = 0; // 0=启动前(旧进程在), ≥1=启动后(新进程 444 在)
    const ops = makeFakeOps({
      netstat: async () => (phase === 0 ? NETSTAT_BOTH : "  TCP    127.0.0.1:8787    0.0.0.0:0    LISTENING    444"),
      spawnDetached: () => void phase++,
    });
    const mgr = createRelayManager(servicesPath, ops);
    const r = await mgr.start("gmi");
    expect(r.ok).toBe(true);
    expect(r.running).toBe(true);
  });

  it("start 前会清掉旧监听进程（SO_REUSEADDR 重复绑定防护）", async () => {
    const killed: number[] = [];
    let phase = 0;
    const ops = makeFakeOps({
      // phase≥1 模拟新进程已绑定 8787（新 PID 444）
      netstat: async () => (phase === 0 ? NETSTAT_BOTH : "  TCP    127.0.0.1:8787    0.0.0.0:0    LISTENING    444"),
      kill: (pid) => void killed.push(pid),
      spawnDetached: () => void phase++,
    });
    const mgr = createRelayManager(servicesPath, ops);
    await mgr.start("gmi");
    expect(killed).toContain(111); // 8787 旧 PID 被清（经 killTree 终止）
    expect(killed).not.toContain(222); // 8789 无关端口不动
  });

  it("stop：清空该端口全部监听", async () => {
    const killed: number[] = [];
    // 有状态假 netstat：kill 后进程从监听表中消失（模拟真实终止）
    const listening = new Set([111, 222]);
    const ops = makeFakeOps({
      netstat: async () =>
        [...listening].map((pid) => `  TCP    127.0.0.1:${pid === 111 ? 8787 : 8789}    0.0.0.0:0    LISTENING    ${pid}`).join("\n"),
      kill: (pid) => {
        killed.push(pid);
        listening.delete(pid);
      },
    });
    const mgr = createRelayManager(servicesPath, ops);
    const r = await mgr.stop("gmi");
    expect(r.ok).toBe(true);
    expect(r.running).toBe(false);
    expect(killed).toContain(111);
    expect(killed).not.toContain(222); // 只清 gmi 端口，不碰 bai
  });

  it("未配置的服务 id 返回友好错误", async () => {
    const mgr = createRelayManager(servicesPath, makeFakeOps());
    const r = await mgr.start("no-such");
    expect(r.ok).toBe(false);
    expect(r.error).toContain("未配置");
  });

  it("stop 对 supervisor 型服务连父终止（OmniRoute worker 重生缺陷回归）", async () => {
    const trees: number[] = [];
    const listening = new Set([555]); // 555=server worker，监听 20128
    const ops = makeFakeOps({
      netstat: async () =>
        [...listening].map((pid) => `  TCP    127.0.0.1:20128    0.0.0.0:0    LISTENING    ${pid}`).join("\n"),
      killTree: (pid) => {
        trees.push(pid);
        listening.delete(pid); // 杀 worker 即从监听表消失
      },
      // 父进程 666 与 command 同名（node.exe）=会重生 worker 的 supervisor
      parentInfo: async (pid) => (pid === 555 ? { ppid: 666, name: "node.exe" } : null),
    });
    const svcWithSupervisor = {
      services: [
        { id: "omni", name: "OmniRoute 网关", port: 20128, workdir: dir, command: String.raw`C:\Program Files\nodejs\node.exe`, args: ["bin/omniroute.mjs", "serve"], env: {} },
      ],
    };
    const omniPath = join(dir, "relay-omni.json");
    writeFileSync(omniPath, JSON.stringify(svcWithSupervisor), "utf-8");
    const mgr = createRelayManager(omniPath, ops);
    const r = await mgr.stop("omni");
    expect(r.ok).toBe(true);
    expect(trees).toContain(555); // worker 树被终止
    expect(trees).toContain(666); // 同名 supervisor 父进程连坐终止
  });

  it("stop 对父进程不同名的服务不追杀（防误杀）", async () => {
    const trees: number[] = [];
    const ops = makeFakeOps({
      netstat: async () => "  TCP    127.0.0.1:8787    0.0.0.0:0    LISTENING    111",
      killTree: (pid) => void trees.push(pid),
      // 父是 explorer（非 command 同名）=不是 supervisor，不得追杀
      parentInfo: async (pid) => (pid === 111 ? { ppid: 999, name: "explorer.exe" } : null),
    });
    const mgr = createRelayManager(servicesPath, ops);
    await mgr.stop("gmi");
    expect(trees).toContain(111);
    expect(trees).not.toContain(999); // 无关父进程不碰
  });
});

describe("同服务并发 start/stop 去重（A2：per-id in-flight 锁）", () => {
  it("并发 start 同一服务：spawnDetached 只调用一次，后到者复用同一 Promise", async () => {
    let spawns = 0;
    let calls = 0;
    const ops = makeFakeOps({
      netstat: async () => {
        calls++;
        // 第 1 次（start 前探测）无监听；其后视为已监听（settle 立即成功）
        return calls === 1 ? "" : NETSTAT_BOTH;
      },
      spawnDetached: () => {
        spawns++;
      },
    });
    const mgr = createRelayManager(servicesPath, ops);
    const p1 = mgr.start("gmi");
    const p2 = mgr.start("gmi"); // 同步跟进：此时 p1 的 in-flight 已登记
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(spawns).toBe(1); // 无锁时会杀旧+拉起两轮，spawns=2 且互杀
    expect(r1.ok).toBe(true);
    expect(r2).toBe(r1);
  });

  it("并发 stop 同一服务：killTree 只杀一轮（不会二次互杀）", async () => {
    const kills: number[] = [];
    let calls = 0;
    const ops = makeFakeOps({
      netstat: async () => {
        calls++;
        return calls === 1 ? NETSTAT_BOTH : ""; // 首次有监听，其后已停
      },
      kill: (pid) => {
        kills.push(pid);
      },
    });
    const mgr = createRelayManager(servicesPath, ops);
    const p1 = mgr.stop("gmi");
    const p2 = mgr.stop("gmi");
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(kills).toEqual([111]);
    expect(r1.ok).toBe(true);
    expect(r2).toBe(r1);
  });

  it("不同服务互不阻塞（锁的粒度是 per-id）", async () => {
    const spawned: number[] = [];
    const ops = makeFakeOps({
      netstat: async () => NETSTAT_BOTH,
      spawnDetached: () => {
        spawned.push(1);
      },
    });
    const mgr = createRelayManager(servicesPath, ops);
    const [rg, rb] = await Promise.all([mgr.start("gmi"), mgr.start("bai")]);
    expect(spawned).toHaveLength(2); // 两个 id 各自执行
    expect(rg.ok).toBe(true);
    expect(rb.ok).toBe(true);
  });

  it("任务结束后锁释放（可再次启动）", async () => {
    let spawns = 0;
    const ops = makeFakeOps({
      netstat: async () => NETSTAT_BOTH,
      spawnDetached: () => {
        spawns++;
      },
    });
    const mgr = createRelayManager(servicesPath, ops);
    await mgr.start("gmi");
    await mgr.start("gmi"); // 第一次已终态，应真正再执行一次
    expect(spawns).toBe(2);
  });
});
