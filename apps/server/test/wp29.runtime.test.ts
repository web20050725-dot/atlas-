import { describe, expect, it } from 'vitest';
import { ToolTurnBuffer, extractToolKeywords } from '../src/modules/agent/tool-turn-buffer';
import { MODEL_PRESETS } from '../src/modules/agent/model.types';

describe('WP-29 运行时纯逻辑', () => {
  it('ToolTurnBuffer：工具轮次旁白暂扣，写入最终答案后只 flush 最终答案', () => {
    const buffer = new ToolTurnBuffer();
    buffer.holdNarration('我先查一下可用工具…');
    buffer.holdNarration('找到一个 CRM 工具，正在核对参数…');
    expect(buffer.heldCount).toBe(2);
    expect(buffer.hasFinal).toBe(false);

    buffer.setFinal('已为你查到 3 位客户。');
    expect(buffer.wasNarrationWithheld).toBe(true);
    expect(buffer.flush()).toBe('已为你查到 3 位客户。');
    expect(buffer.flush()).toBe('');
    expect(buffer.heldText).toContain('CRM 工具');
  });

  it('ToolTurnBuffer：没有最终答案时兜底释放旁白，避免用户空等', () => {
    const buffer = new ToolTurnBuffer();
    buffer.holdNarration('工具需要你确认后才会执行。');
    expect(buffer.flush()).toBe('工具需要你确认后才会执行。');
  });

  it('extractToolKeywords：从自然语言中清洗出外部工具检索关键词', () => {
    const keywords = extractToolKeywords('帮我查一下 CRM 客户数据');
    expect(keywords).toContain('crm');
    expect(keywords).toContain('客户');
    expect(keywords).not.toContain('帮我');
    expect(keywords).not.toContain('数据');
  });

  it('内置主流模型预设均为 OpenAI 兼容网关且不包含任何密钥', () => {
    const ids = MODEL_PRESETS.map((preset) => preset.id);
    expect(ids).toEqual(expect.arrayContaining(['deepseek', 'qwen', 'openai', 'zhipu', 'custom']));
    for (const preset of MODEL_PRESETS) {
      if (preset.id !== 'custom') {
        expect(preset.baseUrl).toMatch(/^https:\/\//);
        expect(preset.chatModel.length).toBeGreaterThan(0);
      }
    }
    expect(JSON.stringify(MODEL_PRESETS)).not.toMatch(/sk-/);
  });
});