export type ChannelAgentMode = 'qa' | 'action' | 'config';

export interface ChannelAgentRoute {
  mode: ChannelAgentMode;
  content: string;
  reason: string;
}

const PREFIX = /^(问答|办事|配置)\s*[：:]\s*/;
const PREFIX_WITH_SPACE = /^(问答|办事|配置)\s+/;

const QA_SIGNAL =
  /(制度|规定|标准|政策|办法|流程是什么|怎么规定|如何规定|是什么|为什么|多久|多少天|年假|报销标准|采购制度|[？?]\s*$)/;
const CONFIG_SIGNAL =
  /(配置|流程|表单|字段|权限|角色|组织|部门|车间|审批人|总经理|加个|新增字段|隐藏|必填|改名|完善度|回滚|模板|看板|变更集)/;
const CONFIG_EDIT_SIGNAL = /(改|加|删|隐藏|必填|改名|调整|设置|别给|不要给|不用给|不走|绕过)/;
const ACTION_SIGNAL =
  /(报销|请假|采购|报工|工单|进度|待办|审批|同意|驳回|产量|良品|不良|出差|付款|金额|申请|发起|提交)/;

/**
 * 微信自由文本的确定性入口路由。
 *
 * 只做“去哪个智能体”的分流，不替代各智能体内部的意图识别：
 * - 显式前缀优先；
 * - 制度/规定类问句优先走知识库，避免“采购制度是什么”被误判为采购单据；
 * - 配置管理员命中配置动作词走配置智能体；
 * - 办事动作词走 action，其余走 qa。
 */
export function routeChannelAgent(text: string, isConfigAdmin: boolean): ChannelAgentRoute {
  const raw = text.trim();
  const prefixed = PREFIX.exec(raw) ?? PREFIX_WITH_SPACE.exec(raw);
  if (prefixed) {
    const mode: ChannelAgentMode =
      prefixed[1] === '配置' ? 'config' : prefixed[1] === '办事' ? 'action' : 'qa';
    return { mode, content: raw.slice(prefixed[0].length).trim() || raw, reason: 'prefix' };
  }
  if (isConfigAdmin && CONFIG_SIGNAL.test(raw) && CONFIG_EDIT_SIGNAL.test(raw)) {
    return { mode: 'config', content: raw, reason: 'config_edit' };
  }
  if (QA_SIGNAL.test(raw)) {
    return { mode: 'qa', content: raw, reason: 'qa_question' };
  }
  if (isConfigAdmin && CONFIG_SIGNAL.test(raw)) {
    return { mode: 'config', content: raw, reason: 'config_action' };
  }
  if (ACTION_SIGNAL.test(raw)) {
    return { mode: 'action', content: raw, reason: 'business_action' };
  }
  return { mode: 'qa', content: raw, reason: 'default_qa' };
}
