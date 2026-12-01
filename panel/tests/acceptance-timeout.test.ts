// P1-2：切厂商验收 /capture fetch 无超时——网关挂起致 switchRuns 永久 running。
// TDD 红：注入永不 resolve 的 fetchImpl，验证 runAcceptance 在 captureTimeoutMs 内
// 有界返回超时错误；并钉 signal 被传入 fetch（AbortSignal）。
import { describe, it, expect } from "vitest";
import { runAcceptance } from "../server/acceptance.js";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function emptyDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "acc-timeout-"));
  mkdirSync(join(dir, ".metadata"), { recursive: true });
  writeFileSync(join(dir, ".metadata", "checkpoint.json"), JSON.stringify({ total_memories_extracted: 0, runner_states: {} }));
  return dir;
}

describe("runAcceptance · capture 阶段超时（P1-2）", () => {
  it("网关挂起（fetch 永不 resolve）→ 有界返回超时错误，不永久 running", async () => {
    const neverResolves = () => new Promise<Response>(() => { /* 故意永不 settle */ });
    const start = Date.now();
    const result = await runAcceptance("http://127.0.0.1:9", emptyDataDir(), {
      captureTimeoutMs: 120, // 短超时，测试快
      pollMs: 10,
      timeoutMs: 1000,
      fetchImpl: neverResolves as unknown as typeof fetch,
    });
    const elapsed = Date.now() - start;
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/超时|abort|无响应/i);
    expect(elapsed).toBeLessThan(1500); // 必须在 capture 超时内有界返回，而非挂到 OS TCP timeout
  });

  it("capture fetch 收到 AbortSignal（可被网关挂起时中断）", async () => {
    let seenSignal: AbortSignal | undefined;
    const captureOk: typeof fetch = (_url, init) => {
      seenSignal = (init as RequestInit | undefined)?.signal as AbortSignal | undefined;
      return Promise.resolve(new Response("{}", { status: 200 }));
    };
    await runAcceptance("http://127.0.0.1:9", emptyDataDir(), {
      captureTimeoutMs: 500,
      pollMs: 10,
      timeoutMs: 120, // 让轮询阶段快速超时，测试快
      fetchImpl: captureOk,
    });
    expect(seenSignal).toBeDefined();
    expect(seenSignal).toBeInstanceOf(AbortSignal);
  });

  it("正常 capture（网关及时 200）→ 不误判超时，沿用既有轮询语义", async () => {
    const okFetch: typeof fetch = () => Promise.resolve(new Response("{}", { status: 200 }));
    const result = await runAcceptance("http://127.0.0.1:9", emptyDataDir(), {
      captureTimeoutMs: 500,
      pollMs: 10,
      timeoutMs: 120,
      fetchImpl: okFetch,
    });
    expect(result.ok).toBe(false); // 无蒸馏轮 → 超时失败是预期（非 capture 超时）
    expect(result.error).toMatch(/蒸馏|cursor/i); // 失败原因是等待蒸馏，不是 capture 挂起
  });
});
