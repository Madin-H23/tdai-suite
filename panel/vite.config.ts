import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: "127.0.0.1",
    proxy: {
      "/api": "http://127.0.0.1:8460",
    },
  },
  test: {
    // 双环境分流：服务端/纯函数测试默认 node；组件测试（*.test.tsx）用文件头
    // `// @vitest-environment jsdom` docblock 声明（vitest 5 起 environmentMatchGlobs 已移除，
    // docblock 是跨版本稳定机制——P6 2026-10-30）
    setupFiles: ["./tests/setup.tsx"],
  },
});
