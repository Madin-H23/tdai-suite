# Changelog

All notable changes to this project will be documented in this file.

## 隐私与信任声明(分发信任策略)

**tdai-connect 永不外发用户的配置内容。** 本工具在 `connect`/`adapt`/`status`/`doctor` 各命令中仅**在本地**读取、校验、写入 harness 配置文件：

- 不上传、不收集、不回传任何配置文件内容、凭据(token / session key / Authorization / Cookie)或用户路径；
- 凭据相关字段一律由用户自行填入，工具只在 plan 输出中给出占位文案(Q12 分档)，模板与测试中不含任何真实凭据字面量；
- `doctor` 体检只读取环境变量的存在性与 Node/harness 版本，不读取配置内容；
- 产物(diff / 清单 / 骨架)只写用户显式指定的 `--out` 目录，不自动修改官方源码或真实配置。

分发信任策略：scoped 包名(防抢注)、禁 postinstall/install 脚本、npm provenance 签名。

## [0.0.1] — 2026-11-20

### Added

- `connect`:声明式描述文件引擎,内置 harness 开箱即用,四级通道降级(proxy → hook+mcp → mcp → guide)。
- `adapt`:Proxy 侧适配脚手架(init / recon / scaffold / checklist / verify)。
- `status` / `doctor`:接入状态矩阵与端到端体检(Node 前置、版本/EOL、session-init 探测、环境检测)。
- `rollback`:按事务账本回滚配置变更。
- M4 脚本化 e2e:一条命令跑通 claude-code + codex + antigravity-cli 三沙箱。

> 本版本尚未发布到 npm(发包为不可逆对外操作,须用户明确授权)。
