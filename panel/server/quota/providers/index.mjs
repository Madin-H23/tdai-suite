import zhipu from './zhipu.mjs';
import opencode from './opencode.mjs';
import bailian from './bailian.mjs';
import volcano from './volcano.mjs';
import deepseek from './deepseek.mjs';
import stepfun from './stepfun.mjs';
import commandcode from './commandcode.mjs';
// ── 2026-10-07 扩容（端点口径参考 steipete/CodexBar docs/providers，服务端 node 直连）──
import openai from './openai.mjs';
import claude from './claude.mjs';
import openrouter from './openrouter.mjs';
import moonshot from './moonshot.mjs';
import kimi from './kimi.mjs';
import minimax from './minimax.mjs';
import grok from './grok.mjs';
import chutes from './chutes.mjs';
import deepinfra from './deepinfra.mjs';
import poe from './poe.mjs';
import elevenlabs from './elevenlabs.mjs';
import fireworks from './fireworks.mjs';
import vercel from './vercel.mjs';
import synthetic from './synthetic.mjs';
import zenmux from './zenmux.mjs';
import longcat from './longcat.mjs';
import qwencloud from './qwencloud.mjs';

// 20 个内置厂商。qwencloud 为显式占位（订阅版需浏览器 Cookie，服务端不可探测，
// query() 返回明确指引而非 404 静默）。
const REGISTRY = [
  zhipu, opencode, bailian, volcano, deepseek, stepfun, commandcode,
  openai, claude, openrouter, moonshot, kimi, minimax, grok,
  chutes, deepinfra, poe, elevenlabs, fireworks, vercel,
  synthetic, zenmux, longcat, qwencloud,
];

/** 返回各厂家元数据（不含可执行逻辑），供前端动态渲染表单 */
export function list() {
  return REGISTRY.map((p) => ({ id: p.id, name: p.name, fields: p.fields }));
}

/** 执行某厂家的额度查询，返回规范化结果；失败抛 Error */
export async function run(id, creds) {
  const p = REGISTRY.find((x) => x.id === id);
  if (!p) throw new Error('未知厂家: ' + id);
  return p.query(creds || {});
}