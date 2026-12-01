import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * T16 npm 打包配置(issue #16, M4 收口):方案 v1.6 L70/L234 分发信任策略。
 * scoped 包名(防抢注)/禁 postinstall/provenance/CHANGELOG 永不外发配置内容声明。
 * 注意:这是「发包准备」(配置),不是真正 npm publish(不可逆,留用户裁决)。
 */

const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf-8"));

describe("T16 npm 打包配置(方案 L70/L234 分发信任策略)", () => {
  it("scoped 包名(防抢注):name 以 @ 开头且含 /", () => {
    expect(pkg.name, "包名须 scoped(防抢注)").toMatch(/^@[a-z0-9-]+\/[a-z0-9-]+$/);
  });

  it("禁 postinstall 脚本(方案硬约束):无 postinstall/preinstall/install 脚本", () => {
    const scripts = pkg.scripts ?? {};
    for (const hook of ["postinstall", "preinstall", "install"]) {
      expect(scripts[hook], `不得有 ${hook} 脚本`).toBeUndefined();
    }
  });

  it("provenance 签名:publishConfig.provenance=true", () => {
    expect(pkg.publishConfig?.provenance).toBe(true);
  });

  it("files 白名单:只分发 dist + README + LICENSE + CHANGELOG,并排除测试编译产物", () => {
    expect(Array.isArray(pkg.files)).toBe(true);
    expect(pkg.files).toContain("dist");
    expect(pkg.files).toContain("CHANGELOG.md");
    expect(pkg.files).toContain("README.md");
    expect(pkg.files).toContain("LICENSE");
    // 不打包源码目录
    expect(pkg.files.some((f: string) => f === "src" || f === "__tests__")).toBe(false);
    // 排除 dist 内的测试编译产物(tsconfig include src 会把 *.test.ts 编译进 dist)
    expect(pkg.files.some((f: string) => /!dist.*\.test/.test(f))).toBe(true);
  });

  it("bin 入口指向 dist/cli.js,build 脚本存在(发包前置)", () => {
    expect(pkg.bin?.["tdai-connect"]).toMatch(/dist\/cli\.js/);
    expect(pkg.scripts?.build).toBeTruthy();
  });

  it("bin 入口 shebang:src/cli.ts 首行 #!/usr/bin/env node(删掉则 POSIX 全局安装后 npx ENOEXEC)", () => {
    const src = readFileSync(join(process.cwd(), "src", "cli.ts"), "utf-8");
    expect(src.split(/\r?\n/)[0]).toBe("#!/usr/bin/env node"); // CRLF/LF 行尾兼容
  });

  it("CHANGELOG 含「永不外发配置内容」声明(方案 L70)", () => {
    const changelog = readFileSync(join(process.cwd(), "CHANGELOG.md"), "utf-8");
    expect(changelog).toMatch(/永不外发|不外发|不上传|不收集/);
    expect(changelog).toMatch(/配置|config/);
  });
});
