# TDAI

分层 LLM 记忆系统：L0 原始对话 → L1 原子事实 → L2 场景块 → L3 用户画像。
本仓把三个组件整理为一个可阅读、可部署的 monorepo 快照。

> 3 个组件 · 1685 个文件 · 测试：网关 1700+ / 面板 680+ / 适配器 318 项

## 组件

| 目录 | 职责 | 技术栈 |
|---|---|---|
| `gateway/` | 记忆网关：抽取、去重、场景蒸馏、召回、运维端点 | TypeScript monorepo（MemoryCore / MemoryKnowledge / MemoryProxy / sdk / adapters），Vitest + Zod |
| `panel/` | 本地运维面板：配置编辑、记忆观测、运行状态 | Express 5 + `node:sqlite` / React 19 + Vite + Tailwind |
| `adapter/` | 多 Harness 接入：YAML 声明式配置 + MCP Server | TypeScript CLI，Vitest |

## 组件来源

| 目录 | 来源 | 说明 |
|---|---|---|
| `gateway/` | 基于 [TencentCloud/TencentDB-Agent-Memory](https://github.com/TencentCloud/TencentDB-Agent-Memory)（MIT）二次开发 | 记忆管线、场景合并、死信可观测与评测体系；个人开发分支为私有仓，本目录为其在役版本快照 |
| `panel/` | 独立开发 | 运维面板，代码与测试完整；本快照已移除个人数据与截图 |
| `adapter/` | 独立开发，[Madin-H23/tdai-connect](https://github.com/Madin-H23/tdai-connect)（MIT） | 保留完整提交历史与测试，可独立使用 |

## 架构链路

```
对话/文档输入
   └─ L0 原始记录（写入侧凭据掩码）
        └─ L1 原子事实（LLM 抽取 → 去重 → store/skip/update/merge）
             └─ L2 场景块（蒸馏、合并、归档）
                  └─ L3 用户画像
召回：embedding + 全文检索，阈值过滤后注入上下文
```

网关默认监听 `8420`，面板默认 `8460`。

## 快速开始

各组件保留独立的 `README.md` / `INSTALL.md`，按其说明安装与启动。仓库根目录不做统一脚本封装，避免与各组件的构建方式耦合。

## 数据与隐私

本仓是代码快照，以下内容**不随仓发布**（见 `.gitignore`）：

- 评测金标 `m1-dedup-golden.json`（含真实个人记忆原文）
- 生产部署记录与迁移记录
- 生产配置文件 `tdai-gateway.yaml`
- 依赖本机数据的生成脚本

依赖真实金标的用例已标记 `skip`；在本地自备数据后可去掉 skip 恢复。

## 许可

- `gateway/`：衍生自 TencentCloud/TencentDB-Agent-Memory（MIT），原始许可见 `gateway/LICENSE`
- `adapter/`：MIT，见 `adapter/LICENSE`
- `panel/`：MIT，见仓库根 `LICENSE`
