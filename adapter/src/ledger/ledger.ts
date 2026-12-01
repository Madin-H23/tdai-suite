import { createHash, randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute } from "node:path";

/**
 * T03 事务账本与备份回滚(GWT,issue #3):
 * - recordChange:备份原文件(.bak-<tool>-<ts>-<txId短缀> 逐字节快照)→ 原子写新内容
 *   (temp+rename,失败原文件不动)→ 账本追加条目(原子写,临时文件+rename)
 * - rollback:按账本从备份逐字节还原;新建文件的回滚=删除(恢复「不存在」状态);
 *   回滚前校验文件未被外部改动(afterHash 漂移检测,与 T02 guard 冲突语义一致——
 *   外部改动抛错人工确认,不静默覆盖);回滚后条目保留并标记 rolledBack(审计不删账)
 * - 账本损坏(含条目结构半损坏):读取明示降级;record/rollback 拒绝执行(防覆盖历史)
 * - keys 字段(T02 审查交接):按叶子键记录本次写入的键(点分自根绝对路径),
 *   供 T05 描述文件引擎 guardKeys 漂移检测使用
 * 已知局限(文档化):多进程并发为 lost-update(单进程 CLI 场景可接受);
 *   备份不保留源文件 ACL/mode(平台限制);新建文件回滚后的空目录不清理。
 */
export interface LedgerOptions {
  /** 账本文件路径(如 ~/.tdai-connect/state.json,须绝对路径);测试注入临时目录 */
  ledgerPath: string;
}

export interface LedgerEntry {
  version: 1;
  txId: string;
  timestamp: string;
  tool: string;
  /** 受影响文件绝对路径 */
  file: string;
  /** 备份文件路径(原文件逐字节快照;新建文件事务时为约定的备份位置但文件不存在) */
  backupPath: string;
  /** 原文件是否存在(不存在=新建事务,回滚=删除) */
  beforeExisted: boolean;
  /** 新内容 sha256——rollback 前校验当前文件未被外部改动(漂移检测) */
  afterHash: string;
  /** 本次写入的叶子键(点分自根绝对路径,供 T05 guardKeys 漂移检测;T02 审查交接) */
  keys?: string[];
  rolledBack: boolean;
}

export interface TxResult {
  txId: string;
  /** 备份文件路径;新建文件事务(beforeExisted=false)时该文件不存在——此字段仅在
   *  beforeExisted=true 时指向真实快照(JSDoc 契约明示,审查 P2-8) */
  backupPath: string;
}

export class LedgerCorruptedError extends Error {
  constructor(detail: string) {
    // 审查 P1:不诱导"删除账本重建"——账本是历史 backupPath/afterHash 索引,
    // 删除后备份虽在但无索引,历史变更永久无法回滚。改为先备份再修复的中文指引。
    super(`账本损坏: ${detail}(拒绝执行,防止覆盖历史;请勿删除账本,建议先备份账本文件后人工修复 JSON,或联系支持)`);
    this.name = "LedgerCorruptedError";
  }
}

export class LedgerUnknownTxError extends Error {
  constructor(txId: string) {
    super(`未知事务: ${txId}(账本中不存在该 txId)`);
    this.name = "LedgerUnknownTxError";
  }
}

export class LedgerAlreadyRolledBackError extends Error {
  constructor(txId: string) {
    super(`事务已回滚: ${txId}(防重复回滚)`);
    this.name = "LedgerAlreadyRolledBackError";
  }
}

/** 文件在 apply 后被外部改动(T03 语义与 T02 guard 一致:人工确认,不静默覆盖) */
export class LedgerFileDriftedError extends Error {
  constructor(file: string, detail: string) {
    super(`文件已被外部改动,拒绝回滚: ${file}(${detail};请人工确认后处理)`);
    this.name = "LedgerFileDriftedError";
  }
}

const sha256 = (content: string): string =>
  createHash("sha256").update(content, "utf-8").digest("hex");

const DANGEROUS_TOOL_CHARS = /[^A-Za-z0-9._-]/;

function assertValidInputs(file: string, ledgerPath: string, tool: string): void {
  if (!isAbsolute(file)) throw new Error(`file 须为绝对路径: ${file}`);
  if (!isAbsolute(ledgerPath)) throw new Error(`ledgerPath 须为绝对路径: ${ledgerPath}`);
  if (DANGEROUS_TOOL_CHARS.test(tool)) {
    throw new Error(`tool 含非法字符(仅允许 A-Za-z0-9._-): ${tool}`);
  }
}

interface LedgerFile {
  version: 1;
  entries: LedgerEntry[];
}

/** 条目级结构校验(T03 审查 P1-2:JSON 合法但字段缺失/类型不符 = 损坏,明示降级) */
function isValidEntry(e: unknown): e is LedgerEntry {
  if (typeof e !== "object" || e === null) return false;
  const o = e as Record<string, unknown>;
  return (
    typeof o.txId === "string" &&
    typeof o.file === "string" &&
    typeof o.backupPath === "string" &&
    typeof o.beforeExisted === "boolean" &&
    typeof o.afterHash === "string" &&
    typeof o.rolledBack === "boolean" &&
    typeof o.timestamp === "string" &&
    typeof o.tool === "string"
  );
}

function readLedgerRaw(ledgerPath: string): {
  entries: LedgerEntry[];
  corrupted: boolean;
} {
  if (!existsSync(ledgerPath)) return { entries: [], corrupted: false };
  let raw: string;
  try {
    raw = readFileSync(ledgerPath, "utf-8");
  } catch {
    // 审查 P2:英文系统错(EISDIR/EACCES)不穿透中文出口——固定中文描述,底层细节不外显
    throw new LedgerCorruptedError("账本文件不可读(可能是路径指向目录或权限不足)");
  }
  try {
    const obj = JSON.parse(raw) as LedgerFile;
    if (obj.version !== 1 || !Array.isArray(obj.entries)) {
      throw new Error("schema 不符(version/entries)");
    }
    if (!obj.entries.every(isValidEntry)) {
      throw new Error("条目结构半损坏(字段缺失或类型不符)");
    }
    return { entries: obj.entries, corrupted: false };
  } catch {
    return { entries: [], corrupted: true };
  }
}

/** 原子写账本(T03 审查 P1-4:temp+rename,中途失败不留半截 JSON)。 */
function writeLedger(ledgerPath: string, entries: LedgerEntry[]): void {
  mkdirSync(dirname(ledgerPath), { recursive: true });
  const tmp = `${ledgerPath}.tmp`;
  writeFileSync(
    tmp,
    JSON.stringify({ version: 1, entries } satisfies LedgerFile, null, 2),
    "utf-8",
  );
  renameSync(tmp, ledgerPath);
}

export function readLedger(opts: LedgerOptions): {
  entries: LedgerEntry[];
  corrupted: boolean;
} {
  return readLedgerRaw(opts.ledgerPath);
}

/**
 * 备份原文件 → 原子写新内容(temp+rename,失败原文件不动)→ 账本追加。
 * keys:本次写入的叶子键(T02 审查交接,供 guardKeys)。
 */
export function recordChange(
  file: string,
  newContent: string,
  opts: LedgerOptions & { tool: string; keys?: string[]; txId?: string },
): TxResult {
  assertValidInputs(file, opts.ledgerPath, opts.tool);
  const { entries, corrupted } = readLedgerRaw(opts.ledgerPath);
  if (corrupted) throw new LedgerCorruptedError("记录前检测到账本损坏");
  const existed = existsSync(file);
  // txId 可选注入(T12):同一次逻辑事务涉及多文件时,调用方用首个 recordChange 返回的
  // txId 续写其余文件;rollback 聚合回滚同 txId 的全部条目。缺省仍每文件独立 txId
  // (T01-T11 单 entry 事务行为完全不变)。
  const txId = opts.txId ?? randomUUID();
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const txShort = txId.slice(0, 8); // 审查 P2-6:防同毫秒碰撞
  const backupPath = `${file}.bak-${opts.tool}-${ts}-${txShort}`;
  if (existed) {
    mkdirSync(dirname(backupPath), { recursive: true });
    copyFileSync(file, backupPath); // 原文件逐字节快照
  }
  // 原子写新文件(temp+rename):失败时原文件未动,清理备份后原样抛错
  const tmpFile = `${file}.tmp-${txShort}`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(tmpFile, newContent, "utf-8");
    renameSync(tmpFile, file);
  } catch (e) {
    if (existsSync(tmpFile)) rmSync(tmpFile, { force: true });
    if (existed) rmSync(backupPath, { force: true }); // 无账本指向的孤儿备份不留
    throw e;
  }
  const entry: LedgerEntry = {
    version: 1,
    txId,
    timestamp: new Date().toISOString(),
    tool: opts.tool,
    file,
    backupPath,
    beforeExisted: existed,
    afterHash: sha256(newContent),
    ...(opts.keys ? { keys: [...opts.keys] } : {}),
    rolledBack: false,
  };
  writeLedger(opts.ledgerPath, [...entries, entry]);
  return { txId, backupPath };
}

/** 单条漂移检测(审查 P1-3):apply 后文件被外部改动 → 拒绝回滚,人工确认。 */
function assertNotDrifted(entry: LedgerEntry): void {
  const fileExists = existsSync(entry.file);
  if (fileExists) {
    const currentHash = sha256(readFileSync(entry.file, "utf-8"));
    if (currentHash !== entry.afterHash) {
      throw new LedgerFileDriftedError(
        entry.file,
        "当前内容与本事务写入内容不一致(afterHash 不符)",
      );
    }
  } else if (entry.beforeExisted) {
    throw new LedgerFileDriftedError(entry.file, "文件已被外部删除");
  }
  // beforeExisted=false 且文件已不存在 → 已是目标状态,直接标记 rolledBack
}

/** 单条逐字节还原(或删除新建文件),调用前须已过 assertNotDrifted。 */
function restoreEntry(entry: LedgerEntry): void {
  const fileExists = existsSync(entry.file);
  if (entry.beforeExisted) {
    if (!existsSync(entry.backupPath)) {
      throw new LedgerCorruptedError(`备份文件缺失: ${entry.backupPath}`);
    }
    copyFileSync(entry.backupPath, entry.file); // 逐字节还原
  } else if (fileExists) {
    rmSync(entry.file, { force: true }); // 新建文件回滚=删除(仍存在时)
  }
  entry.rolledBack = true;
}

/**
 * 按账本回滚:漂移检测(afterHash)→ 逐字节还原(或删除新建文件);条目标记 rolledBack。
 * T12 扩展:同一 txId 可对应多条 entry(逻辑事务涉及多文件,如 hook 安装=config+两脚本),
 * 回滚聚合该 txId 下全部未回滚条目。两阶段(先全体漂移检测、再全体还原)避免中途
 * 部分文件已还原而其余漂移抛错导致的不一致。单 entry 事务行为与 T01-T11 完全一致。
 */
export function rollback(txId: string, opts: LedgerOptions): void {
  const { entries, corrupted } = readLedgerRaw(opts.ledgerPath);
  if (corrupted) throw new LedgerCorruptedError("回滚前检测到账本损坏");
  const matched = entries.filter((e) => e.txId === txId);
  if (matched.length === 0) throw new LedgerUnknownTxError(txId);
  const pending = matched.filter((e) => !e.rolledBack);
  if (pending.length === 0) throw new LedgerAlreadyRolledBackError(txId);

  // 阶段一(全只读):全体漂移检测 + 备份存在预检——把可预见的失败前移到动手还原之前,
  //   避免「还原 f1 后 f2 因备份缺失抛错」的半还原态(审查 P1-3 实证探针 A)。
  for (const entry of pending) {
    assertNotDrifted(entry);
    if (entry.beforeExisted && !existsSync(entry.backupPath)) {
      throw new LedgerCorruptedError(`备份文件缺失,回滚中止(未改动任何文件): ${entry.backupPath}`);
    }
  }
  for (const entry of pending) restoreEntry(entry); // 阶段二:全体还原
  writeLedger(opts.ledgerPath, entries);
}
