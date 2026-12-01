// 会话 id → 标题映射（L0 多线程治理可见性配套，2026-10-10）。
// 读本机 ZCode 库 session 表；fixture sqlite 注入，绝不触碰本机真实库。
import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { loadSessionTitles } from "../server/sessionTitles.js";

let dir: string;
const newDir = () => (dir = mkdtempSync(join(tmpdir(), "session-titles-test-")));
const cleanup = () => rmSync(dir, { recursive: true, force: true });

function makeDb(path: string) {
  const db = new DatabaseSync(path);
  db.exec("create table session (id text primary key, title text, directory text, parent_id text)");
  return db;
}

describe("loadSessionTitles（id→会话名，只读容错）", () => {
  it("正常映射；空标题/纯空白标题跳过（前端退回裸 id）", () => {
    newDir();
    try {
      const p = join(dir, "db.sqlite");
      const db = makeDb(p);
      db.prepare("insert into session (id, title) values (?, ?)").run("sess-a", "L0 治理实施会话");
      db.prepare("insert into session (id, title) values (?, ?)").run("sess-b", "PR 战役 S1 轮");
      db.prepare("insert into session (id, title) values (?, ?)").run("sess-empty", "");
      db.prepare("insert into session (id, title) values (?, ?)").run("sess-blank", "   ");
      db.close();
      const m = loadSessionTitles(p);
      expect(m.size).toBe(2);
      expect(m.get("sess-a")).toBe("L0 治理实施会话");
      expect(m.get("sess-b")).toBe("PR 战役 S1 轮");
      expect(m.has("sess-empty")).toBe(false);
      expect(m.has("sess-blank")).toBe(false);
    } finally {
      cleanup();
    }
  });

  it("库文件不存在 → 空映射不抛", () => {
    newDir();
    try {
      expect(loadSessionTitles(join(dir, "no-such.sqlite")).size).toBe(0);
    } finally {
      cleanup();
    }
  });

  it("非 sqlite 垃圾文件 → 空映射不抛", () => {
    newDir();
    try {
      const p = join(dir, "junk.sqlite");
      writeFileSync(p, "this is not a database", "utf-8");
      expect(loadSessionTitles(p).size).toBe(0);
    } finally {
      cleanup();
    }
  });

  it("有库无 session 表 → 空映射不抛", () => {
    newDir();
    try {
      const p = join(dir, "notable.sqlite");
      const db = new DatabaseSync(p);
      db.exec("create table other (id integer)");
      db.close();
      expect(loadSessionTitles(p).size).toBe(0);
    } finally {
      cleanup();
    }
  });
});
