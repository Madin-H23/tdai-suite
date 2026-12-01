// 服务端测试（2026-11-11 需求②）：阶跃星辰 StepFun provider 适配器。
// 覆盖：正常桶映射（label/百分比/单位/resetAt 优先级）、used_percent 缺失按余量推导、
//       401/空桶/非 JSON/缺 key 错误路径、subscription 桶标签带到期日。
import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("../server/quota/providers/util.mjs", () => ({
  request: vi.fn(),
  fmtDateTime: vi.fn(),
}));

const { request } = await import("../server/quota/providers/util.mjs");
const stepfun = (await import("../server/quota/providers/stepfun.mjs")).default;

const mockRequest = request as unknown as ReturnType<typeof vi.fn>;

/** 构造 raw 响应（provider 用 raw:true 形态） */
function rawRes(status: number, body: unknown) {
  return { status, headers: {}, body: typeof body === "string" ? body : JSON.stringify(body) };
}

const USAGE_BODY = {
  schema_version: 1,
  observed_at_ms: 1762800000000,
  scope: "personal_account",
  account: { id: "acc-123" },
  plan: { state: "active", family: "token", name: "Step Plan Pro", subscription: { id: "sub-1", expires_at_ms: 1765392000000 } },
  quota: {
    state: "allowed",
    allowed: true,
    reason: null,
    credit_buckets: [
      { type: "subscription", total: "1000", remaining: "640", used_percent: 36.0, resets_at_ms: 1762803600000, expires_at_ms: 1765392000000 },
      { type: "promotional", total: "200", remaining: "200", used_percent: 0, resets_at_ms: null, expires_at_ms: null },
    ],
  },
};

beforeEach(() => {
  mockRequest.mockReset();
});

describe("阶跃星辰 provider", () => {
  it("元数据：id/name/必填字段", () => {
    expect(stepfun.id).toBe("stepfun");
    expect(stepfun.name).toContain("阶跃星辰");
    expect(stepfun.fields[0]).toMatchObject({ key: "token", required: true });
  });

  it("缺 API Key 直接抛错（不发请求）", async () => {
    await expect(stepfun.query({})).rejects.toThrow("缺少 API Key");
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("正常：两桶映射为窗口（Credit 单位、百分比、resetAt ISO）", async () => {
    mockRequest.mockResolvedValue(rawRes(200, USAGE_BODY));
    const r = await stepfun.query({ token: "sk-test" });
    expect(r.ok).toBe(true);
    expect(mockRequest).toHaveBeenCalledWith(
      "https://api.stepfun.com/step_plan/v1/usage",
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer sk-test" }) }),
    );
    const ws = r.windows as Array<Record<string, unknown>>;
    expect(ws).toHaveLength(2);
    // subscription 桶：标签带套餐名+到期日；36%；Credit；resetAt 取 resets_at_ms
    expect(ws[0]?.label).toBe("Step Plan Pro（2025-12-10 到期）");
    expect(ws[0]?.percentage).toBe(36);
    expect(ws[0]?.unit).toBe("Credit");
    expect(ws[0]?.total).toBe(1000);
    expect(ws[0]?.remaining).toBe(640);
    expect(ws[0]?.used).toBe(360);
    expect(ws[0]?.resetAt).toBe("2025-11-10T19:40:00Z"); // 1762803600000ms 实测
    // promotional 桶：无 reset/expire → resetAt null；标签=桶类型
    expect(ws[1]?.label).toBe("promotional");
    expect(ws[1]?.percentage).toBe(0);
    expect(ws[1]?.resetAt).toBeNull();
    // summary 带套餐名与状态
    const sum = (r.summary as Array<{ label: string; value: string }>).map((s) => `${s.label}=${s.value}`);
    expect(sum).toContain("套餐=Step Plan Pro");
    expect(sum).toContain("套餐状态=active");
    expect(sum).toContain("额度状态=allowed");
    // 诊断明细在
    expect((r.details as unknown[]).length).toBe(2);
  });

  it("used_percent 缺失：按 (total-remaining)/total 推导", async () => {
    // 宽松类型重建（避开 delete 运算类型约束）：首桶去掉 used_percent
    const body = JSON.parse(JSON.stringify(USAGE_BODY)) as { quota: { credit_buckets: Array<Record<string, unknown>> } };
    delete body.quota.credit_buckets[0]?.used_percent;
    mockRequest.mockResolvedValue(rawRes(200, body));
    const r = await stepfun.query({ token: "sk-test" });
    const ws = r.windows as Array<Record<string, number>>;
    expect(ws[0]?.percentage).toBe(36); // (1000-640)/1000
  });

  it("401：认证失败", async () => {
    mockRequest.mockResolvedValue(rawRes(401, '{"error":{"type":"invalid_api_key"}}'));
    await expect(stepfun.query({ token: "bad" })).rejects.toThrow("认证失败 (HTTP 401)");
  });

  it("空 credit_buckets：报错带响应体片段", async () => {
    const body = structuredClone(USAGE_BODY);
    body.quota.credit_buckets = [];
    mockRequest.mockResolvedValue(rawRes(200, body));
    await expect(stepfun.query({ token: "sk-test" })).rejects.toThrow(/未解析到额度桶/);
  });

  it("非 JSON 响应：解析错误", async () => {
    mockRequest.mockResolvedValue(rawRes(200, "<html>gateway</html>"));
    await expect(stepfun.query({ token: "sk-test" })).rejects.toThrow("非 JSON");
  });

  it("HTTP 500：带状态码与体片段", async () => {
    mockRequest.mockResolvedValue(rawRes(500, "upstream boom"));
    await expect(stepfun.query({ token: "sk-test" })).rejects.toThrow("HTTP 500: upstream boom");
  });

  it("REGISTRY 注册：list() 含 stepfun 元数据", async () => {
    const { list } = await import("../server/quota/providers/index.mjs");
    const entry = list().find((p) => p.id === "stepfun");
    expect(entry).toBeTruthy();
    expect(entry?.name).toContain("阶跃星辰");
  });
});
