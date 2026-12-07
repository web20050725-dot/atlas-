import type {
  CardAction,
  CardActionTarget,
  RenderedCard,
  RenderOptions,
  UnifiedCard,
} from './types';
import { validateCard } from './validate';

export function renderWebCard(card: UnifiedCard): RenderedCard {
  validateCard(card);
  return { channel: 'web', payload: { card } };
}

export function renderWecomCard(card: UnifiedCard, options: RenderOptions = {}): RenderedCard {
  validateCard(card);
  const detailUrl = resolveDetailUrl(card, options);
  const buttonList = card.actions
    .filter((action) => action.kind === 'callback')
    .map((action) => ({
      text: action.label,
      style: wecomStyle(action.style),
      key: action.key,
    }));
  const jumpList = card.actions
    .filter((action) => action.kind === 'link')
    .map((action) => ({
      type: 1,
      title: action.label,
      url: resolveActionUrl(action, options) ?? detailUrl ?? '',
    }))
    .filter((item) => item.url !== '');

  const templateCard: Record<string, unknown> = {
    card_type: 'text_notice',
    main_title: {
      title: card.title,
      desc: card.subtitle ?? '',
    },
    horizontal_content_list: card.fields.map((field) => ({
      keyname: field.label,
      value: field.value,
    })),
    button_list: buttonList,
  };
  if (jumpList.length > 0) templateCard.jump_list = jumpList;
  if (detailUrl) templateCard.card_action = { type: 1, url: detailUrl };

  return {
    channel: 'wecom',
    payload: { msgtype: 'template_card', template_card: templateCard },
  };
}

export function renderDingtalkCard(card: UnifiedCard, options: RenderOptions = {}): RenderedCard {
  validateCard(card);
  const detailUrl = resolveDetailUrl(card, options);
  const lines = [`### ${card.title}`];
  if (card.subtitle) lines.push(card.subtitle);
  for (const field of card.fields) lines.push(`- **${field.label}**：${field.value}`);
  if (card.footer) lines.push('', card.footer);
  if (detailUrl) lines.push('', `[查看详情](${detailUrl})`);

  return {
    channel: 'dingtalk',
    payload: {
      msgtype: 'actionCard',
      actionCard: {
        title: card.title,
        text: lines.join('\n'),
        btnOrientation: '0',
        btns: card.actions.map((action) => ({
          title: action.label,
          actionURL: resolveActionUrl(action, options) ?? detailUrl ?? '#',
        })),
      },
    },
  };
}

export function renderFeishuCard(card: UnifiedCard, options: RenderOptions = {}): RenderedCard {
  validateCard(card);
  const detailUrl = resolveDetailUrl(card, options);
  const header: Record<string, unknown> = {
    title: { tag: 'plain_text', content: card.title },
  };
  if (card.subtitle) header.subtitle = { tag: 'plain_text', content: card.subtitle };

  const elements: Record<string, unknown>[] = [];
  if (card.fields.length > 0) {
    elements.push({
      tag: 'div',
      fields: card.fields.map((field) => ({
        is_short: true,
        text: { tag: 'lark_md', content: `**${field.label}**\n${field.value}` },
      })),
    });
  }
  if (card.actions.length > 0) {
    elements.push({
      tag: 'action',
      actions: card.actions.map((action) => {
        const url = resolveActionUrl(action, options);
        return {
          tag: 'button',
          text: { tag: 'plain_text', content: action.label },
          type: action.style,
          value: { key: action.key, target: action.target ?? null },
          ...(url ? { url } : {}),
        };
      }),
    });
  }
  if (card.footer) {
    elements.push({ tag: 'note', elements: [{ tag: 'plain_text', content: card.footer }] });
  }
  const hasDetailAction = card.actions.some(
    (action) => action.kind === 'link' && Boolean(resolveActionUrl(action, options) ?? detailUrl),
  );
  if (detailUrl && !hasDetailAction) {
    elements.push({
      tag: 'action',
      actions: [
        {
          tag: 'button',
          text: { tag: 'plain_text', content: '查看详情' },
          type: 'default',
          url: detailUrl,
        },
      ],
    });
  }

  return {
    channel: 'feishu',
    payload: {
      msg_type: 'interactive',
      card: { config: { wide_screen_mode: true }, header, elements },
    },
  };
}

export function renderWechatText(card: UnifiedCard, options: RenderOptions = {}): string {
  validateCard(card);
  const maxLength = Math.max(1, options.maxTextLength ?? 1500);
  const detailUrl = resolveDetailUrl(card, options);

  const lines = [`【${card.title}】`];
  if (card.subtitle) lines.push(card.subtitle);
  for (const field of card.fields) lines.push(`${field.label}：${field.value}`);

  if (card.actions.length > 0) {
    lines.push('');
    lines.push('快捷回复：');
    card.actions.forEach((action, index) => {
      if (action.kind === 'callback') {
        lines.push(`回复 ${action.replyHint ?? index + 1} ${action.label}`);
      } else {
        const url = resolveActionUrl(action, options) ?? detailUrl;
        lines.push(url ? `${action.label}：${url}` : action.label);
      }
    });
  }
  if (card.footer) lines.push('', card.footer);

  const body = lines.join('\n');
  const detailLine = detailUrl ? `\n详情：${detailUrl}` : '';
  if (body.length + detailLine.length <= maxLength) return body + detailLine;

  if (detailLine.length >= maxLength) return detailLine.trimStart().slice(0, maxLength);
  const budget = Math.max(0, maxLength - detailLine.length - 1);
  return `${body.slice(0, budget).trimEnd()}\n${detailLine.trimStart()}`.slice(0, maxLength);
}

export function renderCard(
  card: UnifiedCard,
  channel: RenderedCard['channel'],
  options: RenderOptions = {},
): RenderedCard | string {
  switch (channel) {
    case 'web':
      return renderWebCard(card);
    case 'wecom':
      return renderWecomCard(card, options);
    case 'dingtalk':
      return renderDingtalkCard(card, options);
    case 'feishu':
      return renderFeishuCard(card, options);
    case 'wechat_text':
      return renderWechatText(card, options);
    default:
      throw new Error(`不支持的卡片通道：${String(channel)}`);
  }
}

function resolveDetailUrl(card: UnifiedCard, options: RenderOptions): string | undefined {
  return options.detailUrl ?? card.detailUrl;
}

function resolveActionUrl(action: CardAction, options: RenderOptions): string | undefined {
  if (action.kind !== 'link') return undefined;
  if (action.target && options.linkResolver) return options.linkResolver(action.target);
  return undefined;
}

function wecomStyle(style: CardAction['style']): number {
  if (style === 'primary') return 1;
  if (style === 'danger') return 2;
  return 3;
}

export type { CardActionTarget };
