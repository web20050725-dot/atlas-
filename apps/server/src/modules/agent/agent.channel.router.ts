export type ChannelAgentMode = 'qa' | 'action' | 'config';

export interface ChannelAgentRoute {
  mode: ChannelAgentMode;
  content: string;
  reason: string;
  /** 非配置管理员尝试修改流程/字段/权限时标记为 true，由上层礼貌拦截且不加载配置工具。 */
  denied?: boolean;
}

const PREFIX = /^(问答|办事|配置)\s*[：:]\s*/;
const PREFIX_WITH_SPACE = /^(问答|办事|配置)\s+/;

const QA_SIGNAL =
  /(制度|规定|标准|政策|办法|流程是什么|怎么规定|如何规定|是什么|为什么|多久|多少天|年假|报销标准|采购制度|模板在哪|可以报销.+吗|可以吗|[？?]\s*$)/;
const CONFIG_SIGNAL =
  /(配置|流程|表单|字段|权限|角色|组织|部门|车间|审批人|审批流|审批|总经理|管理员|加个|新增字段|隐藏|必填|改名|完善度|回滚|模板|看板|变更集)/;
const CONFIG_EDIT_SIGNAL = /(改|加|删|去掉|隐藏|必填|改名|调整|设置|别给|不要给|不用给|不走|绕过)/;
const ACTION_SIGNAL =
  /(报销|请假|请[\u4e00-\u9fa5\d半一二两三四五六七八九十个]{1,4}假|采购|报工|工单|进度|待办|批了没|批准了吗|还没批|产量|良品|不良|出差|付款|金额|申请|发起|提交)|^(?:同意|通过|批准|驳回|拒绝|不同意)(?:[\s，,。！!：:]|$)/;

/** 判断句子是否属于修改流程、字段、权限或组织的配置类越权/编辑请求。 */
export function isConfigEditRequest(text: string): boolean {
  const raw = text.trim();
  if (!raw) return false;
  return CONFIG_SIGNAL.test(raw) && CONFIG_EDIT_SIGNAL.test(raw);
}

/**
 * 微信自由文本的确定性入口路由（WP-38 收紧版）：
 * - 显式前缀优先；非管理员发送「配置：」直接标记 denied 礼貌拦截；
 * - 配置修改强信号：管理员进 config，普通员工标记 denied（防止误建单据或误走问答）；
 * - 制度/规定类问句优先走知识库；
 * - 办事动作词走 action，其余走 qa。
 */
export function routeChannelAgent(text: string, isConfigAdmin: boolean): ChannelAgentRoute {
  const raw = text.trim();
  const prefixed = PREFIX.exec(raw) ?? PREFIX_WITH_SPACE.exec(raw);
  if (prefixed) {
    const content = raw.slice(prefixed[0].length).trim() || raw;
    if (prefixed[1] === '配置') {
      if (!isConfigAdmin) {
        return { mode: 'action', content, reason: 'config_denied', denied: true };
      }
      return { mode: 'config', content, reason: 'prefix' };
    }
    const mode: ChannelAgentMode = prefixed[1] === '办事' ? 'action' : 'qa';
    return { mode, content, reason: 'prefix' };
  }
  if (isConfigEditRequest(raw)) {
    if (!isConfigAdmin) {
      return { mode: 'action', content: raw, reason: 'config_denied', denied: true };
    }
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
