// 层错误行的归属信息拆分（2026-10-21 用户反馈「超出的信息写到第二行」）。
//
// 旧实现把「会话标题 · 来源 · (厂商: 模型)」拼成**一个** truncate 的 span：
// 标题一长，整串被 CSS 裁掉——被裁的不只是标题，紧跟其后的 (厂商: 模型)
// 也一起丢（截图里 `minimax…` 就是被切掉的尾巴），归属信息静默缺失。
//
// 现约定（行形态）：
//   第一行 = 会话 · 来源                       + 时间 · 重试 N   （标题过长则自然换行，不裁切）
//   第二行 = (厂商: 模型) 整段  +  错误正文（红）
// 即：原先溢出被裁的那段归属信息，整段挪到第二行；厂商:模型永远完整。

export interface LayerErrorEntryLike {
  sessionTitle?: string;
  sid?: string;
  session?: string;
  sourceLabel?: string;
  provider?: string;
  model?: string;
}

export interface LayerErrorAttribution {
  /** 第一行：会话 · 来源（无会话无来源时为空串，调用方显示占位） */
  who: string;
  /** 第二行：厂商:模型（完整，不截断；无厂商或无模型时为空串） */
  model: string;
}

/**
 * 把一条层错误条目的归属信息拆成「首行身份」与「第二行厂商:模型」。
 * 厂商:模型**不进首行**——首行放不下时它被整段裁掉，这是旧实现的缺陷。
 */
export function layerErrorAttribution(e: LayerErrorEntryLike): LayerErrorAttribution {
  // 会话＝出错的那条会话（网关失败消息后缀里的 session=）；有标题用标题，否则用 id。
  const sessionText = e.sessionTitle ?? e.sid ?? e.session ?? "";
  const who = [sessionText, e.sourceLabel].filter(Boolean).join(" · ");
  const model = e.provider && e.model ? `(${e.provider}: ${e.model})` : "";
  return { who, model };
}
