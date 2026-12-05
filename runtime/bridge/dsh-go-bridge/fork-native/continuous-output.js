
// 连续文本输出：模型单轮到输出上限后 1~3 秒内自动发起下一轮，
// 带着上轮记忆无缝续写，不截断、不丢上下文。写在官方轮次调度之上。
const LIMIT_HINTS = [/length/i, /max.?tokens/i, /output.?limit/i, /truncat/i, /finish_reason.*length/i];

export function isAtLimit(turn = {}) {
  const r = turn.finishReason ?? turn.finish_reason ?? '';
  if (/length/i.test(r)) return true;
  const t = String(turn.error ?? turn.message ?? '');
  return LIMIT_HINTS.some(re => re.test(t));
}

/** 压缩上轮记忆，作为下一轮的衔接上下文。 */
export function carryMemory(turn = {}, prev = null) {
  const text = String(turn.text ?? turn.content ?? '');
  const tail = text.slice(-1200);
  return {
    from: prev?.carry ?? null,
    summary: tail,
    position: text.length,
    createdAt: Date.now(),
  };
}

/** 1~3 秒内接上下一轮；返回给宿主调度器执行，不自己偷偷改对话。 */
export function planNext(turn = {}, prev = null) {
  if (!isAtLimit(turn)) return { needed: false };
  const delayMs = 1000 + Math.floor(Math.random() * 2000); // 1~3s
  return {
    needed: true, delayMs, carry: carryMemory(turn, prev),
    instruction: '继续上一段，从截断处无缝接着写，保持语气、事实与未完结的结构；不要重复已写内容，不要另起总结。',
    note: '由宿主在官方轮次调度里发起下一轮',
  };
}

export function record(history = [], plan = {}) {
  return [...history.slice(-49), { at: Date.now(), delayMs: plan.delayMs, position: plan.carry?.position ?? 0 }];
}
