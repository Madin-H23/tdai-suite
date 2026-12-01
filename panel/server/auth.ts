// 控制台角色认证：admin Token 登录 → 长效会话；无会话 = 游客（只读白名单）。
// 存储 ~/.zcode/console-auth.json：adminTokenSha256（登录口令的 sha256，原值永不落盘）
// + sessions（长效会话表，90 天过期）。缺省自动生成随机 admin 口令并写入
// ~/.zcode/console-admin-token.txt（0600，仅本机管理员可读）；env CONSOLE_ADMIN_TOKEN 优先。
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface AuthState {
  adminTokenSha256?: string;
  sessions: Record<string, { expires: string }>;
}

const SESSION_TTL_MS = 90 * 24 * 3600 * 1000;

export function sha256(v: string): string {
  return createHash("sha256").update(v).digest("hex");
}

export class ConsoleAuth {
  private path: string;
  // roleOf 在每个请求的门禁上都会调用：按 mtime+size 缓存解析结果，
  // 文件被外部修改（含本类 write 后 mtime 变化）即自动失效
  private cache: { sig: string; state: AuthState } | null = null;

  constructor(path: string) {
    this.path = path;
    this.bootstrap();
  }

  private read(): AuthState {
    try {
      const st = statSync(this.path);
      const sig = `${st.mtimeMs}:${st.size}`;
      if (this.cache && this.cache.sig === sig) return this.cache.state;
      const d = JSON.parse(readFileSync(this.path, "utf-8")) as AuthState;
      const state = { adminTokenSha256: d.adminTokenSha256, sessions: d.sessions ?? {} };
      this.cache = { sig, state };
      return state;
    } catch {
      this.cache = null;
      return { sessions: {} };
    }
  }

  private write(state: AuthState): void {
    writeFileSync(this.path, JSON.stringify(state, null, 2), "utf-8");
  }

  private bootstrap(): void {
    if (this.read().adminTokenSha256) return;
    if (process.env.CONSOLE_ADMIN_TOKEN) {
      this.write({ adminTokenSha256: sha256(process.env.CONSOLE_ADMIN_TOKEN), sessions: {} });
      return;
    }
    // 无任何已配置口令：生成随机口令，哈希入 auth.json，原值写独立文件（0600）
    const token = randomBytes(18).toString("hex");
    this.write({ adminTokenSha256: sha256(token), sessions: {} });
    const tokenFile = join(dirname(this.path), "console-admin-token.txt");
    writeFileSync(tokenFile, token, "utf-8");
    try {
      chmodSync(tokenFile, 0o600);
    } catch {
      /* Windows 下 chmod 语义不同，忽略 */
    }
  }

  // 登录校验：通过则创建长效会话并返回会话 id；失败返回 null
  login(token: string): string | null {
    const trimmed = (token ?? "").trim();
    if (!trimmed) return null;
    const state = this.read();
    if (sha256(trimmed) !== state.adminTokenSha256) return null;
    const sid = randomBytes(24).toString("hex");
    const expires = new Date(Date.now() + SESSION_TTL_MS).toISOString();
    state.sessions = { ...(state.sessions ?? {}), [sid]: { expires } };
    // 清理过期会话
    const now = Date.now();
    for (const [id, s] of Object.entries(state.sessions)) {
      if (new Date(s.expires).getTime() < now) delete state.sessions[id];
    }
    this.write(state);
    return sid;
  }

  // 会话校验：返回 'admin'（有效）或 'guest'
  roleOf(sessionId: string | undefined | null): "admin" | "guest" {
    if (!sessionId) return "guest";
    const state = this.read();
    const s = state.sessions?.[sessionId];
    if (!s) return "guest";
    if (new Date(s.expires).getTime() < Date.now()) return "guest";
    return "admin";
  }

  // 修改管理口令：更新哈希并同步口令文件；既有会话保留（当前设备不被登出）
  setAdminToken(token: string): void {
    const trimmed = token.trim();
    this.write({ ...this.read(), adminTokenSha256: sha256(trimmed) });
    const tokenFile = join(dirname(this.path), "console-admin-token.txt");
    writeFileSync(tokenFile, trimmed, "utf-8");
    try {
      chmodSync(tokenFile, 0o600);
    } catch {
      /* Windows 下忽略 */
    }
  }

  logout(sessionId: string): boolean {
    const state = this.read();
    if (!state.sessions?.[sessionId]) return false;
    delete state.sessions[sessionId];
    this.write(state);
    return true;
  }
}

export function createAuth(path: string): ConsoleAuth {
  return new ConsoleAuth(path);
}
