import { parse as parseToml, stringify as stringifyToml } from "smol-toml";
import { parseDocument } from "yaml";

/**
 * T02 配置写入器:纯「文本→文本」合并,不落盘(落盘与备份由 T03 账本/调用方负责)。
 * GWT 按格式分流(方案 §8.1):
 *   JSON=重解析深比较+未知字段键序保留;TOML=键值语义等价;
 *   YAML=注释逐字保留(Document API,递归深合并);env=键值文本手术。
 * 损坏配置一律 throw,不产出文本;受保护键(guardKeys)值不同抛冲突含两端取值。
 * 安全(T02 审查 P0):拒绝 __proto__/constructor/prototype 危险键,防原型污染。
 * 已知局限(审查 P1-4 裁决):JSON 数字类键与字符串键混排时,JS 对象会把整数类键
 *   前移——只承诺语义等价(深比较),不承诺混排原文键序;序保留解析器延后立票。
 * guardKeys 语义:仅保护叶子键(精确匹配、自根绝对路径);子树保护需逐键列出;
 *   键不存在时 guard 静默写入(漂移检测,非只读保护)——T03 账本须按叶子键记录。
 */
export type ConfigFormat = "json" | "toml" | "yaml" | "env";

export interface MergeOptions {
  /** 合并锚点:patch 写入该路径之下(点分路径,如 "model_providers.tdai");缺省写顶层 */
  anchor?: string;
  /**
   * 受保护键(点分路径,精确匹配、自根绝对路径、仅叶子键):已存在且 patch 值不同 →
   * 抛冲突(两端取值),用于「上次接入写入的键被外部改动」的人工确认场景(方案 §6.1);
   * 未声明的键按正常更新处理。子树保护需逐键列出;键不存在时静默写入。
   */
  guardKeys?: string[];
}

export class ConfigParseError extends Error {
  constructor(format: string, detail: string) {
    super(`配置损坏(${format}): ${detail}`);
    this.name = "ConfigParseError";
  }
}

export class ConfigConflictError extends Error {
  constructor(
    public readonly key: string,
    public readonly originalValue: unknown,
    public readonly patchValue: unknown,
  ) {
    super(
      `字段冲突: ${key} 原值=${JSON.stringify(originalValue)} 新值=${JSON.stringify(patchValue)}(人工确认前不覆盖)`,
    );
    this.name = "ConfigConflictError";
  }
}

/** T02 审查 P0:原型污染防护——这些键在任何写入路径都拒绝。 */
export class ConfigUnsafeKeyError extends Error {
  constructor(key: string) {
    super(`禁止写入危险键 ${key}(原型污染防护,拒绝执行)`);
    this.name = "ConfigUnsafeKeyError";
  }
}

const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function assertSafeKey(key: string): void {
  if (DANGEROUS_KEYS.has(key)) throw new ConfigUnsafeKeyError(key);
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * 结构相等(T11 P1 根因修):数组 patch 经 JSON 解析后是新引用,`existing === value` 恒 false,
 * 导致受保护键二次 apply 抛假冲突。改为逐元素递归比较;标量严格相等。
 */
function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => valuesEqual(v, b[i]));
  }
  // 对象(含数组元素内的对象):键集与逐值比较
  if (isObj(a) && isObj(b)) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => k in b && valuesEqual(a[k], b[k]));
  }
  return false;
}

/** 点分路径下钻,缺失段创建空对象(在原对象上就地修改);撞标量=结构冲突。 */
function resolveAnchor(root: Obj, anchor?: string, format = "json"): Obj {
  if (!anchor) return root;
  let cur: Obj = root;
  for (const seg of anchor.split(".")) {
    assertSafeKey(seg);
    const next = cur[seg];
    if (next === undefined) {
      const created: Obj = {};
      cur[seg] = created;
      cur = created;
    } else if (isObj(next)) {
      cur = next;
    } else {
      throw new ConfigConflictError(
        anchor,
        next,
        "(结构冲突:锚点路径途经标量,无法在其下创建对象)",
      );
    }
    void format;
  }
  return cur;
}

/** 把 patch 合入 target:受保护键值不同报冲突;其余正常更新;新键追加尾部(键序保留)。 */
function applyPatch(
  target: Obj,
  patch: Obj,
  path: string,
  guarded: Set<string>,
): void {
  for (const [key, value] of Object.entries(patch)) {
    assertSafeKey(key);
    const fullKey = path ? `${path}.${key}` : key;
    const existing = target[key];
    const isGuarded = guarded.has(fullKey);
    if (isObj(value)) {
      if (existing === undefined) {
        target[key] = structuredClone(value);
      } else if (isObj(existing)) {
        applyPatch(existing, value, fullKey, guarded);
      } else {
        throw new ConfigConflictError(fullKey, existing, value);
      }
    } else if (existing !== undefined && !isObj(existing)) {
      if (valuesEqual(existing, value)) continue; // 幂等:结构相等不重写(数组按元素比,修 T11 P1 假冲突)
      if (isGuarded) throw new ConfigConflictError(fullKey, existing, value);
      target[key] = value; // 正常更新
    } else if (isObj(existing)) {
      // patch 标量落在原对象上:结构冲突
      throw new ConfigConflictError(fullKey, existing, value);
    } else {
      target[key] = value;
    }
  }
}

function mergeJson(original: string, patch: Obj, opts: MergeOptions): string {
  let root: Obj;
  try {
    root = JSON.parse(original) as Obj;
  } catch (e) {
    throw new ConfigParseError("json", e instanceof Error ? e.message : String(e));
  }
  if (!isObj(root)) throw new ConfigParseError("json", "顶层不是对象");
  applyPatch(resolveAnchor(root, opts.anchor, "json"), patch, opts.anchor ?? "", new Set(opts.guardKeys ?? []));
  return `${JSON.stringify(root, null, 2)}\n`;
}

function mergeToml(original: string, patch: Obj, opts: MergeOptions): string {
  let root: Obj;
  try {
    root = parseToml(original) as Obj;
  } catch (e) {
    throw new ConfigParseError("toml", e instanceof Error ? e.message : String(e));
  }
  applyPatch(resolveAnchor(root, opts.anchor, "toml"), patch, opts.anchor ?? "", new Set(opts.guardKeys ?? []));
  return stringifyToml(root);
}

/**
 * YAML:在 Document 上递归应用 patch(与 applyPatch 同一套冲突/guard 语义),
 * setIn 走 yaml 自有节点模型,注释逐字保留。
 */
function applyPatchYaml(
  doc: ReturnType<typeof parseDocument>,
  patch: Obj,
  prefix: string[],
  guarded: Set<string>,
): void {
  for (const [key, value] of Object.entries(patch)) {
    assertSafeKey(key);
    const path = [...prefix, key];
    const fullKey = path.join(".");
    const existing = doc.getIn(path);
    if (isObj(value)) {
      if (isObj(existing)) {
        applyPatchYaml(doc, value, path, guarded); // 递归深合并,保住兄弟键与注释
      } else if (existing !== undefined && existing !== null) {
        // 标量覆盖已有对象:结构冲突(与 JSON/TOML 一致)
        throw new ConfigConflictError(fullKey, existing, value);
      } else {
        doc.setIn(path, structuredClone(value));
      }
    } else {
      if (existing !== undefined && existing !== null && !isObj(existing)) {
        if (valuesEqual(existing, value)) continue; // 幂等(数组按元素比较,与 JSON 路径一致)
        if (guarded.has(fullKey)) throw new ConfigConflictError(fullKey, existing, value);
      } else if (isObj(existing)) {
        throw new ConfigConflictError(fullKey, existing, value);
      }
      doc.setIn(path, value);
    }
  }
}

function mergeYaml(original: string, patch: Obj, opts: MergeOptions): string {
  const doc = parseDocument(original);
  if (doc.errors.length > 0) {
    throw new ConfigParseError("yaml", doc.errors.map(String).join("; "));
  }
  const prefix = opts.anchor ? opts.anchor.split(".") : [];
  for (const seg of prefix) assertSafeKey(seg);
  applyPatchYaml(doc, patch, prefix, new Set(opts.guardKeys ?? []));
  return String(doc);
}

function mergeEnv(original: string, patch: Obj): string {
  // 审查 P1-2:兼容 CRLF 输入(\r\n 与 \n 混合仓),按原 EOL 风格回写
  const eol = original.includes("\r\n") ? "\r\n" : "\n";
  const lines = original.split(/\r?\n/);
  const pending = new Map(Object.entries(patch));
  const keyRe = /^([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;
  const outLines = lines.map((line) => {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) return line;
    const m = keyRe.exec(line);
    if (!m) throw new ConfigParseError("env", `非法行(缺少 =): ${line}`);
    const key = m[1];
    if (pending.has(key)) {
      pending.delete(key);
      return `${key}=${String(patch[key])}`;
    }
    return line;
  });
  for (const [key, value] of pending) {
    assertSafeKey(key);
    outLines.push(`${key}=${String(value)}`);
  }
  return outLines.join(eol);
}

/** 统一入口:按格式合并,返回新文本(不落盘)。 */
export function mergeConfig(
  format: ConfigFormat,
  original: string,
  patch: Obj,
  opts: MergeOptions = {},
): string {
  switch (format) {
    case "json":
      return mergeJson(original, patch, opts);
    case "toml":
      return mergeToml(original, patch, opts);
    case "yaml":
      return mergeYaml(original, patch, opts);
    case "env":
      return mergeEnv(original, patch);
  }
}
