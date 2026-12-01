/**
 * T04 既有接入扫描(GWT,issue #4):按声明顺序遍历各家 harness 配置,
 * URL 反解 proxy/instance;**首中即停**(对齐官方 setup-proxy.sh 优先级语义:
 * claude→codex→dsh… 找到首个已接入即不再读后续家);无任何已接入时返回
 * 全部未接入项(供用户看到扫描覆盖面)。
 * 各家配置路径与读取逻辑在 M2 各 adapter 中以 read 闭包注入,反解统一走
 * parseProxyUrl 内核(避免每家重复写正则漂移——T04 审查 P1-2)。
 * 契约注意:返回为双态(有已接入=仅返回首个已接入项;无=返回全部未接入项),
 * 调用方(status 矩阵)复用前须按此区分,不宜直接取 [0].proxyBase。
 */

export interface ParsedProxyUrl {
  proxyBase: string;
  client: string;
  instance: string;
}

/**
 * 反解接入 URL(统一形态 `<proxyBase>/<client>/<instance>[/…]`,Q8):
 * proxyBase = scheme://host[:port],client/instance 为路径前两段。
 * 非该形态返回 null(调用方按未接入处理)。
 */
export function parseProxyUrl(url: string): ParsedProxyUrl | null {
  const m = /^(https?:\/\/[^/]+)\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)(?:\/.*)?$/.exec(
    url.trim(),
  );
  if (!m) return null;
  return { proxyBase: m[1], client: m[2], instance: m[3] };
}

export interface ScanConfig {
  name: string;
  exists: () => boolean;
  /** 返回 found=true 表示该配置已指向 Memory Proxy(含反解出的 proxyBase/instance/model) */
  read: () => {
    found: boolean;
    proxyBase?: string;
    instance?: string;
    model?: string;
  };
}

export interface ScanResultItem {
  name: string;
  connected: boolean;
  proxyBase?: string;
  instance?: string;
  model?: string;
}

export function scanExistingConfigs(opts: { configs: ScanConfig[] }): ScanResultItem[] {
  const connected: ScanResultItem[] = [];
  const notConnected: ScanResultItem[] = [];
  for (const c of opts.configs) {
    if (!c.exists()) {
      notConnected.push({ name: c.name, connected: false });
      continue;
    }
    const r = c.read();
    if (r.found) {
      connected.push({
        name: c.name,
        connected: true,
        proxyBase: r.proxyBase,
        instance: r.instance,
        model: r.model,
      });
      break; // 首中即停
    }
    notConnected.push({ name: c.name, connected: false });
  }
  return connected.length > 0 ? connected : notConnected;
}
