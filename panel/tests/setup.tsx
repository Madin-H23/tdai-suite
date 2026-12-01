// 组件测试公共 setup（P6 2026-10-30）：jest-dom 匹配器 + RTL 自动清理 + React act 环境。
// 该文件对所有测试文件生效（含 node 环境的服务端测试）——jest-dom 的 expect 扩展在 node 下无害。
import "@testing-library/jest-dom/vitest";
import { afterEach, vi } from "vitest";
import { cleanup } from "@testing-library/react";

// vitest 未开 globals，RTL 的自动清理不会注册——显式挂，防止 30s 轮询 interval 跨用例泄漏
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// React 19 act 环境标记（RTL 渲染/交互依赖）
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
