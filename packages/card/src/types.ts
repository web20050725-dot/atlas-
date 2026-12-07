export type CardType = 'todo' | 'notice' | 'preview' | 'guide_question' | 'action_confirm';

export type CardActionStyle = 'primary' | 'danger' | 'default';

export type CardActionKind = 'callback' | 'link';

export interface CardActionTarget {
  type: 'task' | 'record' | 'changeset' | 'guide';
  id: string;
}

export interface CardAction {
  key: string;
  label: string;
  style: CardActionStyle;
  kind: CardActionKind;
  target?: CardActionTarget;
  replyHint?: string;
}

export interface CardField {
  label: string;
  value: string;
}

export interface UnifiedCard {
  id: string;
  type: CardType;
  title: string;
  subtitle?: string;
  fields: CardField[];
  actions: CardAction[];
  footer?: string;
  /** H5 / 网页详情地址；文本通道必须携带。 */
  detailUrl?: string;
}

export type CardChannel = 'web' | 'wecom' | 'dingtalk' | 'feishu' | 'wechat_text';

export interface RenderOptions {
  detailUrl?: string;
  linkResolver?: (target: CardActionTarget) => string | undefined;
  /** 文本通道最大长度，默认 1500。 */
  maxTextLength?: number;
}

export interface RenderedCard {
  channel: CardChannel;
  payload: unknown;
}

export class CardValidationError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'CardValidationError';
    this.code = code;
  }
}
