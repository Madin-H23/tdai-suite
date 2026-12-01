/**
 * T16 golden 对齐官方 setup-proxy.sh(issue #16, M4 收口)。
 *
 * 取证 b26cd24 agents/setup-proxy.sh:各 harness 写入键 + 备份命名 + 损坏配置覆盖处理。
 * 语义等价判据:只比较「路由核心键」(决定代理路由是否一致),凭据形态/附加 model 键/备份命名/损坏处理列豁免。
 * 判断类:等价是"sandbox 取证候选",给 needsConfirm,不替用户拍板——golden 对齐不能因豁免清单而假绿。
 */
export interface GoldenPair {
  harness: string;
  official: Record<string, string>;
  ours: Record<string, string>;
}

export interface GoldenExemption {
  id: string;
  reason: string;
  evidence: string;
}

/** 豁免清单(结构化,每条有取证理由,不能凭空豁免)。 */
export const EXEMPTIONS: readonly GoldenExemption[] = [
  {
    id: "corrupted-config-handling",
    reason: "官方 setup-proxy.sh 对损坏配置「不是合法 JSON 将覆盖写入」;本项目 T02 损坏配置拒绝写入(保护用户配置),处理策略不同但不影响新写入的路由语义",
    evidence: "b26cd24 agents/setup-proxy.sh L739-744 + T02 config-writer 损坏不覆盖",
  },
  {
    id: "bak-naming",
    reason: "官方备份命名 ${file}.bak.$(date +%Y%m%d_%H%M%S);本项目 .bak-<tool>-<ts>,命名不同但备份语义一致",
    evidence: "b26cd24 agents/setup-proxy.sh L68-72 + T03 ledger 备份命名",
  },
  {
    id: "credential-shape",
    reason: "官方写 ANTHROPIC_AUTH_TOKEN 明文;本项目按 Q12 分档写 ANTHROPIC_CUSTOM_HEADERS(凭据由用户填),凭据形态不同但路由一致",
    evidence: "b26cd24 agents/setup-proxy.sh L730 + descriptor claude-code.ts credentialNote",
  },
  {
    id: "extra-model-keys",
    reason: "官方额外写 DEFAULT_HAIKU/SONNET/OPUS/SUBAGENT_MODEL;本项目只写核心 model 或不写(由官方默认),附加键不影响代理路由",
    evidence: "b26cd24 agents/setup-proxy.sh L731-736",
  },
  {
    id: "codex-top-level-model-provider",
    reason: "官方 setup-proxy.sh 写顶层 model_provider=team-proxy;本项目 codex descriptor 模板只写 [model_providers.team-proxy] 段,顶层键由用户按 hardNotes 必填、工具不写——不纳入工具写入等价比对",
    evidence: "b26cd24 agents/setup-proxy.sh L843/L867 + descriptor codex.ts hardNotes",
  },
];

/**
 * 路由核心键(决定代理路由语义,必须严格一致,不能豁免)。取证 b26cd24:agents/setup-proxy.sh 写入函数 + 本项目 descriptor。
 * 两侧键名可能不同(官方 codebuddy/workbuddy 写 url,本项目 descriptor 写 baseURL)——分别列明,
 * 不能用单一键名同时取 official/ours 两栏(否则一侧 undefined 造成假红或假绿)。
 * 官方 AGENTS 仅 7 家(claude-code/codebuddy/codex/workbuddy/dsh/hermes/openclaw);
 * opencode/qwen-code/zcode 无官方 golden,antigravity-cli 为 stdio MCP 不写路由键 → 空数组显式不可比(不假绿)。
 */
export interface GoldenRouteKey {
  /** 官方 setup-proxy.sh 写入键 */
  official: string;
  /** 本项目 descriptor 写入键 */
  ours: string;
}

const ROUTE_KEYS: Record<string, GoldenRouteKey[]> = {
  "claude-code": [{ official: "ANTHROPIC_BASE_URL", ours: "ANTHROPIC_BASE_URL" }],
  codebuddy: [{ official: "url", ours: "baseURL" }],
  workbuddy: [{ official: "url", ours: "baseURL" }],
  codex: [
    { official: "base_url", ours: "base_url" },
    { official: "wire_api", ours: "wire_api" },
  ],
  dsh: [{ official: "baseURL", ours: "baseURL" }],
  hermes: [{ official: "base_url", ours: "base_url" }],
  openclaw: [{ official: "baseUrl", ours: "baseUrl" }],
  opencode: [], // 官方 setup-proxy.sh 未覆盖
  "qwen-code": [], // 官方未覆盖
  zcode: [], // 官方未覆盖
  "antigravity-cli": [], // stdio MCP:只注册 command/args,不写 url
};

/** goldenKeySet:该 harness 本项目写入的路由核心键(无漂移路径)。 */
export function goldenKeySet(harness: string): string[] {
  return (ROUTE_KEYS[harness] ?? []).map((k) => k.ours);
}

/** 语义等价判定:比较路由核心键,值一致则等价。差异不能靠豁免蒙混。 */
export function compareGolden(pair: GoldenPair): {
  equivalent: boolean;
  needsConfirm: boolean;
  exemptionsApplied: string[];
  differences: string[];
} {
  const routes = ROUTE_KEYS[pair.harness] ?? [];
  const differences: string[] = [];
  if (routes.length === 0) {
    differences.push(
      `${pair.harness}: 无可对齐的路由核心键(官方 setup-proxy.sh 仅覆盖 claude-code/codebuddy/codex/workbuddy/dsh/hermes/openclaw;或本项目为 stdio MCP 不写路由键)——golden 对齐不适用,需人工取证,不判等价`,
    );
  }
  for (const { official: ok, ours: nk } of routes) {
    const ov = pair.official[ok];
    const nv = pair.ours[nk];
    if (ov === undefined && nv === undefined) {
      differences.push(`${pair.harness}.${ok}/${nk}: 官方与本项目均未写入该路由键,无可比数据(不按 undefined===undefined 判等价)`);
      continue;
    }
    if (ov === undefined || nv === undefined) {
      differences.push(`${pair.harness}: 路由键单侧缺失 official.${ok}=${JSON.stringify(ov)} ours.${nk}=${JSON.stringify(nv)}`);
      continue;
    }
    if (ov !== nv) {
      differences.push(`${pair.harness}.${ok}/${nk}: official=${JSON.stringify(ov)} ours=${JSON.stringify(nv)}`);
    }
  }
  // 豁免项:仅在路由核心键全一致时,列出「已识别差异类别」(供人工确认,不用来抹平核心差异)
  const exemptionsApplied = differences.length === 0
    ? EXEMPTIONS.map((e) => e.id)
    : [];
  return {
    equivalent: differences.length === 0,
    needsConfirm: true, // 判断类:等价是候选,不替用户拍板
    exemptionsApplied,
    differences,
  };
}
