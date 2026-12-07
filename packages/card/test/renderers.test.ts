import { describe, expect, it } from 'vitest';
import {
  renderCard,
  renderDingtalkCard,
  renderFeishuCard,
  renderWebCard,
  renderWecomCard,
  renderWechatText,
} from '../src/renderers';
import type { UnifiedCard } from '../src/types';

const card: UnifiedCard = {
  id: 'card-1',
  type: 'todo',
  title: '报销单待审批',
  subtitle: '张三提交',
  fields: [
    { label: '金额', value: '¥ 5,000.00' },
    { label: '类型', value: '差旅' },
  ],
  actions: [
    { key: 'approve', label: '同意', style: 'primary', kind: 'callback', replyHint: '1' },
    { key: 'reject', label: '驳回', style: 'danger', kind: 'callback' },
    {
      key: 'detail',
      label: '查看详情',
      style: 'default',
      kind: 'link',
      target: { type: 'task', id: 'task-1' },
    },
  ],
  footer: 'Atlas',
  detailUrl: 'https://atlas.example.com/t/1',
};

describe('web 卡片', () => {
  it('返回完整交互卡片', () => {
    const rendered = renderWebCard(card);
    expect(rendered.channel).toBe('web');
    expect(rendered.payload).toEqual({ card });
  });
});

describe('企业微信卡片', () => {
  it('映射模板卡片、按钮与详情链接', () => {
    const rendered = renderWecomCard(card, {
      linkResolver: () => 'https://atlas.example.com/a/task-1',
    });
    const payload = rendered.payload as {
      template_card: {
        main_title: { title: string; desc: string };
        horizontal_content_list: Array<{ keyname: string; value: string }>;
        button_list: Array<{ text: string; style: number; key: string }>;
        jump_list: Array<{ title: string; url: string }>;
        card_action: { url: string };
      };
    };
    expect(payload.template_card.main_title).toEqual({
      title: '报销单待审批',
      desc: '张三提交',
    });
    expect(payload.template_card.horizontal_content_list).toEqual([
      { keyname: '金额', value: '¥ 5,000.00' },
      { keyname: '类型', value: '差旅' },
    ]);
    expect(payload.template_card.button_list).toEqual([
      { text: '同意', style: 1, key: 'approve' },
      { text: '驳回', style: 2, key: 'reject' },
    ]);
    expect(payload.template_card.jump_list).toEqual([
      { type: 1, title: '查看详情', url: 'https://atlas.example.com/a/task-1' },
    ]);
    expect(payload.template_card.card_action.url).toBe('https://atlas.example.com/t/1');
  });

  it('默认样式映射为 3', () => {
    const rendered = renderWecomCard({
      ...card,
      actions: [{ key: 'later', label: '稍后处理', style: 'default', kind: 'callback' }],
    });
    const payload = rendered.payload as {
      template_card: { button_list: Array<{ style: number }> };
    };
    expect(payload.template_card.button_list[0]?.style).toBe(3);
  });

  it('没有详情地址与链接解析时不产生空跳转', () => {
    const rendered = renderWecomCard({
      ...card,
      detailUrl: undefined,
      actions: [card.actions[0]!],
    });
    const payload = rendered.payload as {
      template_card: { jump_list?: unknown; card_action?: unknown };
    };
    expect(payload.template_card.jump_list).toBeUndefined();
    expect(payload.template_card.card_action).toBeUndefined();
  });
});

describe('钉钉卡片', () => {
  it('渲染 markdown、按钮与详情', () => {
    const rendered = renderDingtalkCard(card, { detailUrl: 'https://atlas.example.com/d/1' });
    const payload = rendered.payload as {
      actionCard: {
        title: string;
        text: string;
        btns: Array<{ title: string; actionURL: string }>;
      };
    };
    expect(payload.actionCard.title).toBe('报销单待审批');
    expect(payload.actionCard.text).toContain('### 报销单待审批');
    expect(payload.actionCard.text).toContain('**金额**：¥ 5,000.00');
    expect(payload.actionCard.text).toContain('[查看详情](https://atlas.example.com/d/1)');
    expect(payload.actionCard.btns.map((button) => button.actionURL)).toContain(
      'https://atlas.example.com/d/1',
    );
  });

  it('无链接时按钮回退为占位地址', () => {
    const rendered = renderDingtalkCard({ ...card, actions: [card.actions[0]!] });
    const payload = rendered.payload as { actionCard: { btns: Array<{ actionURL: string }> } };
    expect(payload.actionCard.btns[0]?.actionURL).toBe('https://atlas.example.com/t/1');
  });
});

describe('飞书卡片', () => {
  it('渲染 header、字段、动作、脚注与详情', () => {
    const rendered = renderFeishuCard(card);
    const payload = rendered.payload as {
      card: {
        header: { title: { content: string }; subtitle: { content: string } };
        elements: Array<Record<string, unknown>>;
      };
    };
    expect(payload.card.header.title.content).toBe('报销单待审批');
    expect(payload.card.header.subtitle.content).toBe('张三提交');
    expect(payload.card.elements).toHaveLength(3);
    expect(payload.card.elements[0]).toMatchObject({ tag: 'div' });
    expect(payload.card.elements[1]).toMatchObject({ tag: 'action' });
    expect(payload.card.elements[2]).toMatchObject({ tag: 'note' });
  });

  it('没有链接动作时渲染独立详情按钮', () => {
    const rendered = renderFeishuCard({
      ...card,
      actions: [card.actions[0]!],
      footer: undefined,
    });
    const payload = rendered.payload as { card: { elements: Array<Record<string, unknown>> } };
    expect(payload.card.elements).toHaveLength(3);
    expect(payload.card.elements[2]).toMatchObject({ tag: 'action' });
  });

  it('空字段与空动作时仍可渲染', () => {
    const rendered = renderFeishuCard({
      ...card,
      fields: [],
      actions: [],
      footer: undefined,
      detailUrl: undefined,
    });
    const payload = rendered.payload as { card: { elements: Array<Record<string, unknown>> } };
    expect(payload.card.elements).toEqual([]);
  });
});

describe('OpenClaw 微信文本卡片', () => {
  it('渲染标题、字段、编号快捷回复与详情', () => {
    const text = renderWechatText(card);
    expect(text).toContain('【报销单待审批】');
    expect(text).toContain('金额：¥ 5,000.00');
    expect(text).toContain('回复 1 同意');
    expect(text).toContain('回复 2 驳回');
    expect(text).toContain('查看详情：https://atlas.example.com/t/1');
    expect(text).toContain('详情：https://atlas.example.com/t/1');
  });

  it('支持 linkResolver 与 replyHint 覆盖', () => {
    const text = renderWechatText(
      {
        ...card,
        actions: [{ ...card.actions[0]!, replyHint: '9' }, card.actions[2]!],
      },
      { linkResolver: () => 'https://atlas.example.com/resolved' },
    );
    expect(text).toContain('回复 9 同意');
    expect(text).toContain('查看详情：https://atlas.example.com/resolved');
  });

  it('默认不超过 1500 字并保留详情', () => {
    const longCard: UnifiedCard = {
      ...card,
      fields: [{ label: '长字段', value: 'x'.repeat(3000) }],
    };
    const text = renderWechatText(longCard);
    expect(text.length).toBeLessThanOrEqual(1500);
    expect(text).toContain('详情：https://atlas.example.com/t/1');
  });

  it('详情本身超长时按上限截断', () => {
    const text = renderWechatText(card, {
      detailUrl: `https://atlas.example.com/${'x'.repeat(2000)}`,
    });
    expect(text.length).toBeLessThanOrEqual(1500);
    expect(text.startsWith('详情：')).toBe(true);
  });

  it('无动作、无详情、无脚注时仍输出标题', () => {
    const text = renderWechatText({
      ...card,
      actions: [],
      footer: undefined,
      detailUrl: undefined,
      subtitle: undefined,
      fields: [],
    });
    expect(text).toBe('【报销单待审批】');
  });

  it('自定义 maxTextLength', () => {
    const text = renderWechatText(card, { maxTextLength: 20, detailUrl: undefined });
    expect(text.length).toBeLessThanOrEqual(20);
  });
});

describe('renderCard 路由', () => {
  it('按通道分发', () => {
    expect(renderCard(card, 'web')).toMatchObject({ channel: 'web' });
    expect(renderCard(card, 'wecom')).toMatchObject({ channel: 'wecom' });
    expect(renderCard(card, 'dingtalk')).toMatchObject({ channel: 'dingtalk' });
    expect(renderCard(card, 'feishu')).toMatchObject({ channel: 'feishu' });
    expect(typeof renderCard(card, 'wechat_text')).toBe('string');
  });

  it('未知通道抛错', () => {
    expect(() => renderCard(card, 'unknown' as never)).toThrow(/不支持的卡片通道/);
  });
});
