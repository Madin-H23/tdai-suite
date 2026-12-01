// 单元测试（2026-11-05 新增功能）：L2 场景块排序纯函数 sortScenes。
// 覆盖六个键 + 非默认路径：缺失 META 沉底且保持原序、同值稳定、非法值、
// 中文文件名拼音序、字符口径大小、filter 前后组合语义（调用侧职责，此处只测函数）。
import { describe, it, expect } from "vitest";
import { sortScenes, parseSceneSortKey, SCENE_SORT_LABELS, filterScenesByKind, parseSceneKindFilter, SCENE_KIND_LABELS, isArchiveSceneFile, countScenesByKind } from "../src/lib/sceneSort.js";

function scene(file: string, meta: Record<string, string> = {}, body = "正文") {
  const lines = Object.entries(meta).map(([k, v]) => `${k}: ${v}`);
  const content = lines.length
    ? `-----META-START-----\n${lines.join("\n")}\n-----META-END-----\n${body}`
    : body;
  return { profile: "p", file, content, mtime: "2026-11-05T00:00:00Z" };
}

describe("sortScenes 六键排序", () => {
  const rows = [
    scene("b-中等.md", { heat: "100", created: "2026-08-01T00:00:00Z", updated: "2026-10-01T00:00:00Z" }, "x".repeat(100)),
    scene("a-最热.md", { heat: "253", created: "2026-06-01T00:00:00Z", updated: "2026-11-02T21:48:19Z" }, "x".repeat(300)),
    scene("c-无元数据.md"),
    scene("d-最新创建.md", { heat: "50", created: "2026-11-04T00:00:00Z", updated: "2026-09-01T00:00:00Z" }, "x".repeat(50)),
    scene("e-半缺失.md", { heat: "abc", updated: "not-a-date" }), // 非法值等同缺失
  ];

  it("default：原序不动", () => {
    expect(sortScenes(rows, "default").map((r) => r.file)).toEqual(rows.map((r) => r.file));
  });

  it("heat：降序，非法/缺失沉底且保持原序", () => {
    const out = sortScenes(rows, "heat").map((r) => r.file);
    expect(out).toEqual(["a-最热.md", "b-中等.md", "d-最新创建.md", "c-无元数据.md", "e-半缺失.md"]);
  });

  it("updated：降序，缺失沉底", () => {
    const out = sortScenes(rows, "updated").map((r) => r.file);
    expect(out[0]).toBe("a-最热.md"); // 11-02 最新
    expect(out[1]).toBe("b-中等.md");
    expect(out[2]).toBe("d-最新创建.md");
    expect(out.slice(3)).toEqual(["c-无元数据.md", "e-半缺失.md"]);
  });

  it("created：降序", () => {
    const out = sortScenes(rows, "created").map((r) => r.file);
    expect(out[0]).toBe("d-最新创建.md"); // 11-04 创建
    expect(out[1]).toBe("b-中等.md");
    expect(out[2]).toBe("a-最热.md");
    expect(out.slice(3)).toEqual(["c-无元数据.md", "e-半缺失.md"]);
  });

  it("size：按 content.length 降序（含 META 头；无 META 的纯正文最短）", () => {
    // 各文件 content.length：a=300+头 > b=100+头 > d=50+头 > e=头+正文 > c=纯"正文"
    const out = sortScenes(rows, "size").map((r) => r.file);
    expect(out).toEqual(["a-最热.md", "b-中等.md", "d-最新创建.md", "e-半缺失.md", "c-无元数据.md"]);
  });

  it("name：ASCII 文件名按 locale 升序（确定性）", () => {
    const ascii = [scene("beta.md"), scene("Alpha.md"), scene("gamma.md")];
    expect(sortScenes(ascii, "name").map((r) => r.file)).toEqual(["Alpha.md", "beta.md", "gamma.md"]);
  });

  it("name：中文文件名按拼音序且排序幂等", () => {
    const zh = [scene("技术研究-tdai.md"), scene("职业发展-秋招.md"), scene("生活与健康管理.md")];
    const once = sortScenes(zh, "name").map((r) => r.file);
    // zh-Hans-CN 拼音序：技(ji) < 生(sheng) < 职(zhi)
    expect(once).toEqual(["技术研究-tdai.md", "生活与健康管理.md", "职业发展-秋招.md"]);
    // 幂等：再排一次不变
    expect(sortScenes(sortScenes(zh, "name"), "name").map((r) => r.file)).toEqual(once);
  });

  it("同值稳定：两个 heat=100 保持原相对序", () => {
    const tie = [scene("x.md", { heat: "100" }), scene("y.md", { heat: "100" }), scene("z.md", { heat: "200" })];
    expect(sortScenes(tie, "heat").map((r) => r.file)).toEqual(["z.md", "x.md", "y.md"]);
  });

  it("META 键重复取最后一个值", () => {
    const dup = scene("dup.md", {});
    dup.content = `-----META-START-----\nheat: 10\nheat: 99\n-----META-END-----\n正文`;
    expect(sortScenes([dup, scene("other.md", { heat: "50" })], "heat").map((r) => r.file)).toEqual(["dup.md", "other.md"]);
  });

  it("空数组不炸", () => {
    expect(sortScenes([], "heat")).toEqual([]);
  });

  it("不修改入参（纯函数）", () => {
    const input = [scene("a.md", { heat: "1" }), scene("b.md", { heat: "2" })];
    const snapshot = input.map((r) => r.file);
    sortScenes(input, "heat");
    expect(input.map((r) => r.file)).toEqual(snapshot);
  });
});

describe("parseSceneSortKey 防御性解析", () => {
  it("合法键原样返回", () => {
    for (const o of SCENE_SORT_LABELS) expect(parseSceneSortKey(o.key)).toBe(o.key);
  });
  it("null/非法值回落 default", () => {
    expect(parseSceneSortKey(null)).toBe("default");
    expect(parseSceneSortKey("bogus")).toBe("default");
    expect(parseSceneSortKey("")).toBe("default");
  });
});

describe("filterScenesByKind（分类筛选，与排序正交）", () => {
  const rows = [
    scene("a-活动.md", { heat: "10" }),
    scene("b-归档-archive.md", { heat: "90" }),
    scene("c-活动.md", { heat: "50" }),
    scene("D-归档-ARCHIVE.MD", { heat: "30" }), // 大写后缀也要识别
  ];

  it("isArchiveSceneFile：文件名 -archive.md 后缀（大小写不敏感），活动文件不命中", () => {
    expect(isArchiveSceneFile("b-归档-archive.md")).toBe(true);
    expect(isArchiveSceneFile("D-归档-ARCHIVE.MD")).toBe(true);
    expect(isArchiveSceneFile("a-活动.md")).toBe(false);
  });

  it("all 原样返回（同引用，纯函数）", () => {
    expect(filterScenesByKind(rows, "all")).toBe(rows);
  });

  it("active 仅活动、archive 仅归档，保持原序", () => {
    expect(filterScenesByKind(rows, "active").map((r) => r.file)).toEqual(["a-活动.md", "c-活动.md"]);
    expect(filterScenesByKind(rows, "archive").map((r) => r.file)).toEqual(["b-归档-archive.md", "D-归档-ARCHIVE.MD"]);
  });

  it("与排序叠加：先分类再排序，热度降序在子集内生效", () => {
    const archived = filterScenesByKind(rows, "archive");
    expect(sortScenes(archived, "heat").map((r) => r.file)).toEqual(["b-归档-archive.md", "D-归档-ARCHIVE.MD"]); // 90 > 30
    const active = filterScenesByKind(rows, "active");
    expect(sortScenes(active, "heat").map((r) => r.file)).toEqual(["c-活动.md", "a-活动.md"]); // 50 > 10
  });

  it("空数组 / 非默认边界：各分类都返回空，不改入参", () => {
    expect(filterScenesByKind([], "archive")).toEqual([]);
    const snapshot = rows.map((r) => r.file);
    filterScenesByKind(rows, "active");
    expect(rows.map((r) => r.file)).toEqual(snapshot);
  });
});

describe("parseSceneKindFilter 防御性解析", () => {
  it("合法键原样返回 + null/非法值回落 all", () => {
    for (const o of SCENE_KIND_LABELS) expect(parseSceneKindFilter(o.key)).toBe(o.key);
    expect(parseSceneKindFilter(null)).toBe("all");
    expect(parseSceneKindFilter("bogus")).toBe("all");
    expect(parseSceneKindFilter("")).toBe("all");
  });
});

// 分类数量显示（2026-11-20 用户需求）：按当前列表统计各分类数，供「全部/活动/归档」按钮显示徽标。
describe("countScenesByKind 分类计数", () => {
  it("空数组：三类全 0", () => {
    expect(countScenesByKind([])).toEqual({ all: 0, active: 0, archive: 0 });
  });
  it("混合活动/归档：all=active+archive，判据与 isArchiveSceneFile 同口径", () => {
    const rows = [scene("a-活动.md"), scene("b-归档-archive.md"), scene("c-活动.md"), scene("D-归档-ARCHIVE.MD")];
    expect(countScenesByKind(rows)).toEqual({ all: 4, active: 2, archive: 2 });
  });
  it("全活动（非默认归档分支）：archive=0", () => {
    expect(countScenesByKind([scene("a.md"), scene("b.md")])).toEqual({ all: 2, active: 2, archive: 0 });
  });
  it("全归档（非默认活动分支）：active=0", () => {
    expect(countScenesByKind([scene("a-archive.md")])).toEqual({ all: 1, active: 0, archive: 1 });
  });
  it("大小写不敏感后缀：ARCHIVE.MD 计入归档", () => {
    expect(countScenesByKind([scene("x-ARCHIVE.MD"), scene("y-archive.md")])).toEqual({ all: 2, active: 0, archive: 2 });
  });
  it("归档字样在中部不算归档（严格后缀判据）", () => {
    expect(countScenesByKind([scene("archive-notes-活动.md")])).toEqual({ all: 1, active: 1, archive: 0 });
  });
  it("不修改入参（纯函数）", () => {
    const rows = [scene("a.md"), scene("b-archive.md")];
    const snap = rows.map((r) => r.file);
    countScenesByKind(rows);
    expect(rows.map((r) => r.file)).toEqual(snap);
  });
});
