/**
 * WP-29 Thin ReAct 流式暂扣缓冲：
 * 工具轮次的旁白（如“我先查一下工具…”）先暂扣，只有最终答案才允许 flush；
 * 若本轮没有显式最终答案（例如需要用户确认工具草稿），则回退释放旁白，避免用户空等。
 */
export class ToolTurnBuffer {
  private readonly narrations: string[] = [];
  private finalText: string | null = null;
  private released = false;

  /** 工具轮次旁白进入暂扣区，不立即输出给前端。 */
  holdNarration(text: string): void {
    if (!text || this.finalText !== null) return;
    this.narrations.push(text);
  }

  /** 写入最终答案：丢弃已暂扣旁白，之后只输出最终答案。 */
  setFinal(text: string): void {
    this.finalText = text;
  }

  get hasFinal(): boolean {
    return this.finalText !== null;
  }

  get heldCount(): number {
    return this.narrations.length;
  }

  get heldText(): string {
    return this.narrations.join('');
  }

  /** 只 flush 最终答案；没有最终答案时释放暂扣旁白兜底。 */
  flush(): string {
    if (this.released) return '';
    this.released = true;
    return this.finalText !== null ? this.finalText : this.narrations.join('');
  }

  get wasNarrationWithheld(): boolean {
    return this.finalText !== null && this.narrations.length > 0;
  }
}

/** 纯函数：从自然语言中抽取用于外部工具按需发现的检索关键词。 */
export function extractToolKeywords(content: string): string {
  const cleaned = content
    .toLowerCase()
    .replace(/[，。！？、,.!?;；:：]/g, ' ')
    .replace(/帮我|帮忙|麻烦|请|查一下|查询一下|查查|看看|查询|查看|搜索|找一下|查找|调用|用一下|使用|外部工具|工具/g, ' ')
    .replace(/一下|吧|吗|呢|谢谢/g, ' ')
    .replace(/数据|信息|记录|列表|内容|资料|的/g, ' ');
  const tokens = new Set<string>();
  for (const raw of cleaned.split(/\s+/)) {
    const part = raw.trim();
    if (!part) continue;
    for (const latin of part.match(/[a-z][a-z0-9_.:-]*|\d+/g) ?? []) {
      tokens.add(latin);
    }
    const chinese = part.replace(/[a-z0-9_.:-]+/g, '').replace(/[查找看]/g, '');
    if (chinese.length >= 2) tokens.add(chinese.slice(0, 10));
  }
  return [...tokens].slice(0, 6).join(' ');
}