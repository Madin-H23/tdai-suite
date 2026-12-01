# tdai-connect

> 把记忆系统一键接入任意 AI harness —— `connect` 负责一键接入,`adapt` 负责接入新 harness 的适配脚手架。
> One-click integration of agent memory into any AI harness — `connect` wires an existing harness; `adapt` scaffolds support for a new one.

**状态 Status:16 票全部实现并合入(2026-11-20),M4 收口完成;npm 包尚未发布(发包须用户授权)。**
All 16 tickets implemented and merged (2026-11-20); M4 closeout done. npm package not yet published (publishing requires explicit user authorization).

- 需求与设计方案 Design spec:[docs/proposals/20261113-tdai-connect-v1.md](docs/proposals/20261113-tdai-connect-v1.md)(v1.6)
- 目标 Goal:接入新 harness 的边际成本 = 一份声明式描述文件;内置 harness 开箱即用。Marginal cost of a new harness = one declarative descriptor; built-ins work out of the box.
- 通道模型 Channel model:proxy → hook+mcp → mcp → guide 四级降级,按效果自动选择并明示得失。Four-tier fallback, selected by effect with trade-offs surfaced.
- 运行环境 Runtime:Node ≥ 22 (engines `>=22.16`),TypeScript,`npx` 分发 distribution。

## 用法 Usage

```bash
# 一键接入(默认只读 plan,--apply 才写入)
tdai-connect connect claude-code           # plan 只读预览 / read-only preview
tdai-connect connect claude-code --apply   # 写入配置(带事务账本,可 rollback)/ write with tx ledger

# 状态矩阵与体检 / status matrix & doctor
tdai-connect status                        # 所有 harness 接入状态 / all harness status
tdai-connect doctor claude-code            # 端到端体检 / end-to-end health check

# 回滚与列出 / rollback & list
tdai-connect rollback <txId>               # 按事务还原 / restore by transaction id
tdai-connect list                          # 支持的 harness 清单 / supported harness list

# 新 harness 适配脚手架 / adapt scaffolding
tdai-connect adapt init <client> --root <dir>
tdai-connect adapt recon <client> --fixtures <file> --root <dir>
tdai-connect adapt scaffold <client> --out <dir> --root <dir>
tdai-connect adapt checklist <client> --session-form <f>
tdai-connect adapt verify <client> --root <dir>
```

凭据纪律 Credential policy:CLI 不写入任何真实凭据。凭据由用户在配置文件中自行补填(如 `ANTHROPIC_CUSTOM_HEADERS`)。The CLI never writes real credentials; users fill them in themselves.

## 测试与 e2e / Tests & e2e

```bash
npm test        # 单元与集成测试 / unit & integration tests
npm run e2e     # M4 一条命令跑通 claude-code + codex + antigravity-cli 三沙箱
                # (plan/apply/rollback/沙箱隔离;每家独立临时 HOME,不碰真实配置)
```

Windows 双路径 Windows dual-path:各 harness 配置路径由 `os.homedir()` 运行时展开;在 Windows 上 `USERPROFILE` 与 `HOME` 均被识别(os.homedir 优先 USERPROFILE)。`status --home <dir>` 把内置配置路径的真实 home 前缀替换为注入目录(仅只读存在性检测,不读写真实配置),e2e 沙箱注入同理,两种来源下都解析到沙箱目录。Config paths resolve via `os.homedir()` at runtime; on Windows both `USERPROFILE` and `HOME` are honored (`USERPROFILE` preferred). `status --home <dir>` rewrites the real-home prefix of built-in config paths to the injected directory (read-only existence check); e2e sandbox injection behaves the same, under either source.

## 隐私与信任 Privacy & trust

**永不外发配置内容。** 工具仅在本地读写 harness 配置,不上传/收集任何配置内容、凭据或用户路径。详见 [CHANGELOG.md](CHANGELOG.md) 的隐私声明。Never exfiltrates config content. All config I/O is local; nothing is uploaded. See [CHANGELOG.md](CHANGELOG.md).

## 开发流程 Development process

GitHub issue + PR 流程:分支 `t<T票号>-<slug>`、commit 尾注 `TICKET T<票号> [REQ-20261113-tdai-connect]`、PR 标题 `[T<票号>] <标题>`;每票 TDD + 审查四件套,票 GWT 全过后合入 develop。
GitHub issue + PR flow: branch `t<ticket>-<slug>`, Chinese commit footer `TICKET T<ticket> [REQ-20261113-tdai-connect]`, TDD + four-piece review per ticket, merge to develop after all GWTs pass.
