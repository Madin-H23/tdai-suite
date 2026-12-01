// AI 基建控制台壳：顶栏 + 分组侧栏 + 模块页切换（keep-alive）。
// 双角色：admin（Token 登录一次→90 天免登）/ guest（免登只读白名单视图，API 层脱敏）。
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import MemoryOpsPage from "./pages/MemoryOpsPage.js";
import MemoryPage from "./pages/MemoryPage.js";
import OverviewPage from "./pages/OverviewPage.js";
import QuotaVendorsPage from "./pages/QuotaVendorsPage.js";
import LocalUsagePage from "./pages/LocalUsagePage.js";
import RelayPage from "./pages/RelayPage.js";

type Page = "overview" | "memory" | "memory-ops" | "quota-vendors" | "quota-local" | "relays";
type Role = "unknown" | "admin" | "guest";

const ALL_PAGES: Page[] = ["overview", "memory", "memory-ops", "quota-vendors", "quota-local", "relays"];

function initialPage(): Page {
  const v = localStorage.getItem("console_page");
  return (ALL_PAGES as string[]).includes(v ?? "") ? (v as Page) : "overview";
}

const NAV_ALL: Array<{ group: string; items: Array<{ id: Page; label: string; icon: string; adminOnly?: boolean }> }> = [
  { group: "总览", items: [{ id: "overview", label: "基建总览", icon: "▦" }] },
  { group: "记忆运维", items: [
    { id: "memory", label: "记忆面板", icon: "◉", adminOnly: true },
    { id: "memory-ops", label: "记忆观测台", icon: " ⛁ ", adminOnly: true },
  ] },
  {
    group: "额度监控",
    items: [
      { id: "quota-vendors", label: "厂商额度", icon: "◱", adminOnly: true },
      { id: "quota-local", label: "本地用量", icon: "▤" },
    ],
  },
  { group: "中转服务", items: [{ id: "relays", label: "免费中转", icon: "⇄", adminOnly: true }] },
];

export default function App() {
  const [page, setPage] = useState<Page>(initialPage);
  // 厂商跳转焦点：{ id, n } 复合值——n 每次跳转自增，重复跳同一厂商也能触发
  // 厂商页的 focus effect（纯 id 时同值不重跑 → 不重选不查询，2026-10-30 用户报障）
  const [vendorFocus, setVendorFocus] = useState<{ id: string; n: number } | undefined>(undefined);
  const [role, setRole] = useState<Role>("unknown");
  const [loginOpen, setLoginOpen] = useState(false);
  const [loginToken, setLoginToken] = useState("");
  const [loginError, setLoginError] = useState<string | null>(null);
  const [pwdOpen, setPwdOpen] = useState(false);
  const [pwd1, setPwd1] = useState("");
  const [pwd2, setPwd2] = useState("");
  const [pwdMsg, setPwdMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));

  // 角色探测：admin=有效会话（90 天免登）；无会话=游客（只读白名单）
  useEffect(() => {
    fetch("/api/auth/me")
      .then((r) => r.json())
      .then((d) => setRole(d.role === "admin" ? "admin" : "guest"))
      .catch(() => setRole("guest"));
  }, []);

  // 每页滚动位存档：keep-alive 页共用 window 滚动位，切页时「离开页存档、进入页恢复」，
  // 无存档（首次访问）回顶部；恢复放在 layout effect 里——等新页 display 切换后再 scrollTo，
  // 否则文档高度还是旧页的，会被钳到错误位置（2026-10-30 用户反馈）
  const scrollMem = useRef(new Map<Page, number>());

  function navigate(next: Page, opts?: { vendorId?: string }) {
    if (opts?.vendorId) setVendorFocus((f) => ({ id: opts.vendorId!, n: (f?.n ?? 0) + 1 }));
    scrollMem.current.set(page, window.scrollY);
    localStorage.setItem("console_page", next);
    setPage(next);
  }

  useLayoutEffect(() => {
    window.scrollTo(0, scrollMem.current.get(page) ?? 0);
  }, [page]);

  function toggleTheme() {
    const next = !dark;
    setDark(next);
    document.documentElement.classList.toggle("dark", next);
    localStorage.setItem("tdai-theme", next ? "dark" : "light");
  }

  async function login() {
    setLoginError(null);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: loginToken }),
      });
      const body = await res.json();
      if (body.ok) {
        setRole("admin");
        setLoginOpen(false);
        setLoginToken("");
      } else {
        setLoginError(body.error ?? "登录失败");
      }
    } catch (e) {
      setLoginError(String(e));
    }
  }

  async function changePwd() {
    setPwdMsg(null);
    if (pwd1.length < 6) return setPwdMsg({ text: "新口令至少 6 位", ok: false });
    if (pwd1 !== pwd2) return setPwdMsg({ text: "两次输入不一致", ok: false });
    try {
      const res = await fetch("/api/auth/token", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ newToken: pwd1 }),
      });
      const body = await res.json();
      setPwdMsg(body.ok ? { text: "✓ 口令已更新", ok: true } : { text: body.error ?? "修改失败", ok: false });
      if (body.ok) {
        setPwd1("");
        setPwd2("");
      }
    } catch (e) {
      setPwdMsg({ text: String(e), ok: false });
    }
  }

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    setRole("guest");
  }

  return (
    <div className="min-h-screen bg-bg text-ink-hi">
      {/* 顶栏 */}
      <header className="sticky top-0 z-40 border-b border-line bg-panel/90 backdrop-blur">
        <div className="mx-auto flex max-w-[1600px] items-center gap-3 px-4 py-2">
          <h1 className="font-mono text-base font-bold tracking-tight">
            AI 基建控制台<span className="text-phos">_</span>
          </h1>
          <span className="hidden font-mono text-[10px] uppercase tracking-[0.25em] text-ink-lo md:inline">
            Local Ops · {window.location.host || "127.0.0.1"}
          </span>
          <span className="flex-1" />
          <span className="font-mono text-[11px] text-ink-lo">{PAGE_TITLES[page]}</span>
          {role === "guest" && (
            <button
              onClick={() => setLoginOpen(true)}
              className="rounded-md px-2 py-1 font-mono text-xs text-ink ring-1 ring-line hover:bg-panel-2 focus-visible:ring-2 focus-visible:ring-phos focus-visible:outline-none"
              title="管理员登录"
            >
              🔑 登录
            </button>
          )}
          {role === "admin" && (
            <button
              onClick={() => {
                setPwdOpen(true);
                setPwdMsg(null);
                setPwd1("");
                setPwd2("");
              }}
              className="rounded-md px-2 py-1 font-mono text-xs text-ink ring-1 ring-line hover:bg-panel-2 focus-visible:ring-2 focus-visible:ring-phos focus-visible:outline-none"
              title="修改管理口令"
            >
              改口令
            </button>
          )}
          {role === "admin" && (
            <button
              onClick={() => void logout()}
              className="rounded-md px-2 py-1 font-mono text-xs text-ink ring-1 ring-line hover:bg-panel-2 focus-visible:ring-2 focus-visible:ring-phos focus-visible:outline-none"
              title="退出管理员"
            >
              退出
            </button>
          )}
          <button
            onClick={toggleTheme}
            className="rounded-md px-2 py-1 font-mono text-xs text-ink ring-1 ring-line hover:bg-panel-2 focus-visible:ring-2 focus-visible:ring-phos focus-visible:outline-none"
            title="切换深浅色"
          >
            {dark ? "☀" : "☾"}
          </button>
        </div>
      </header>

      {/* 分组侧栏：宽屏纵列（208px，dense 规格 200-240 浅底 tint），窄屏横向滚动；游客只见白名单组。
          窄屏先堆叠（flex-col）再并列（md:flex-row）——nav 宽度只在中屏生效，
          窄屏下 nav 无宽约束且 shrink-0，max-content 会把 main 挤成 0 宽（2026-10-30 宽度体检发现） */}
      <div className="mx-auto flex max-w-[1600px] flex-col gap-4 px-4 py-4 md:flex-row">
        <nav className="md:w-52 md:shrink-0">
          <div className="flex gap-1 overflow-x-auto md:flex-col md:overflow-visible md:sticky md:top-16 md:rounded-lg md:bg-panel-2/40 md:p-1">
            {NAV_ALL.filter((g) => role === "admin" || g.items.some((i) => !i.adminOnly)).map((group) => (
              <div key={group.group} className="min-w-28 shrink-0 md:mb-3">
                <div className="mb-1 hidden px-2 font-mono text-[10px] uppercase tracking-[0.2em] text-ink-lo md:block">
                  {group.group}
                </div>
                {group.items
                  .filter((item) => role === "admin" || !item.adminOnly)
                  .map((item) => (
                    <button
                      key={item.id}
                      onClick={() => navigate(item.id)}
                      className={`mb-1 flex w-full items-center gap-2 whitespace-nowrap rounded-lg border-l-2 px-2 py-2 text-left text-sm transition-colors duration-[80ms] focus-visible:ring-1 focus-visible:ring-phos focus-visible:outline-none ${
                        page === item.id
                          ? "border-phos bg-phos/6 font-medium text-ink-hi ring-1 ring-phos/40"
                          : "border-transparent text-ink hover:bg-panel-2"
                      }`}
                    >
                      <span className={`font-mono text-xs ${page === item.id ? "text-phos" : "text-ink-lo"}`}>{item.icon}</span>
                      {item.label}
                    </button>
                  ))}
              </div>
            ))}
          </div>
        </nav>

        {/* 模块内容：keep-alive——常驻只切显隐；admin 模块对游客显示权限提示 */}
        <main className="min-w-0 flex-1">
          {(["overview", "memory", "memory-ops", "quota-vendors", "quota-local", "relays"] as Page[]).map((p) => (
            <div key={p} style={{ display: page === p ? undefined : "none" }}>
              {p === "overview" && <OverviewPage onNavigate={navigate} active={page === p} />}
              {p === "memory" && role === "admin" && <MemoryPage active={page === p} />}
              {p === "memory-ops" && role === "admin" && <MemoryOpsPage active={page === p} />}
              {p === "quota-vendors" && role === "admin" && <QuotaVendorsPage focus={vendorFocus} active={page === p} />}
              {p === "quota-local" && <LocalUsagePage role={role === "admin" ? "admin" : "guest"} />}
              {p === "relays" && role === "admin" && <RelayPage active={page === p} />}
              {/* role 未定（探测中）不渲染权限提示，避免 admin 刷新非总览页时闪现 */}
              {p !== "overview" && role === "guest" && (
                <div className="rounded-lg bg-panel ring-1 ring-line p-6 text-center text-sm text-ink-lo">
                  该模块需要管理员权限——右上角 🔑 登录后可用。
                </div>
              )}
            </div>
          ))}
        </main>
      </div>

      {/* 改口令弹层 */}
      {pwdOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={() => setPwdOpen(false)}>
          <div className="mx-4 w-full max-w-sm rounded-lg bg-panel ring-1 ring-line p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-bold">修改管理口令</h3>
            <p className="mt-2 text-xs text-ink-lo">新口令至少 6 位；修改后其他已登录设备仍有效，如需全部下线请逐台退出。</p>
            <input
              type="password"
              value={pwd1}
              onChange={(e) => setPwd1(e.target.value)}
              placeholder="新口令"
              className="mt-3 w-full rounded-lg bg-input px-3 py-2 text-sm ring-1 ring-line focus:ring-phos focus:outline-none text-ink-hi"
            />
            <input
              type="password"
              value={pwd2}
              onChange={(e) => setPwd2(e.target.value)}
              placeholder="确认新口令"
              className="mt-2 w-full rounded-lg bg-input px-3 py-2 text-sm ring-1 ring-line focus:ring-phos focus:outline-none text-ink-hi"
            />
            {pwdMsg && <div className={`mt-2 text-xs ${pwdMsg.ok ? "text-phos" : "text-alert"}`}>{pwdMsg.text}</div>}
            <div className="mt-4 flex justify-end gap-2">
              <button onClick={() => setPwdOpen(false)} className="rounded-lg px-3 py-1.5 text-xs ring-1 ring-line text-ink hover:bg-panel-2">取消</button>
              <button onClick={() => void changePwd()} className="rounded-lg bg-phos px-4 py-1.5 text-xs font-medium text-bg hover:opacity-90">确认修改</button>
            </div>
          </div>
        </div>
      )}

      {/* 登录弹层（admin Token，一次登录 90 天免登） */}
      {loginOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={() => setLoginOpen(false)}>
          <div className="mx-4 w-full max-w-sm rounded-lg bg-panel ring-1 ring-line p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-bold">管理员登录</h3>
            <p className="mt-2 text-xs text-ink-lo">输入访问口令；本机浏览器记住登录 90 天。</p>
            <input
              type="password"
              value={loginToken}
              onChange={(e) => setLoginToken(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void login()}
              placeholder="访问口令"
              className="mt-3 w-full rounded-lg bg-input px-3 py-2 text-sm ring-1 ring-line focus:ring-phos focus:outline-none text-ink-hi"
            />
            {loginError && <div className="mt-2 text-xs text-alert">{loginError}</div>}
            <div className="mt-4 flex justify-end gap-2">
              <button onClick={() => setLoginOpen(false)} className="rounded-lg px-3 py-1.5 text-xs ring-1 ring-line text-ink hover:bg-panel-2">
                取消
              </button>
              <button onClick={() => void login()} className="rounded-lg bg-phos px-4 py-1.5 text-xs font-medium text-bg hover:opacity-90">
                登录
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const PAGE_TITLES: Record<Page, string> = {
  overview: "总览",
  memory: "记忆运维",
  "memory-ops": "记忆观测台",
  "quota-vendors": "厂商额度",
  "quota-local": "本地用量",
  relays: "免费中转",
};
