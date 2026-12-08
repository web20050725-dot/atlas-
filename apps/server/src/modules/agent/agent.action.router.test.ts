import { describe, expect, it } from 'vitest';
import { routeAction } from './agent.action.router';

describe('WP-21 办事意图路由', () => {
  it('报工句子优先识别为产量上报', () => {
    const route = routeAction('A 线工单 0312 今天合格 480 不良 6 划伤');
    expect(route.intent).toBe('create_record');
    expect(route.preferredObjectCodes).toContain('mfg_production_report');
  });

  it('同意与驳回识别为审批动作，且不被问数覆盖', () => {
    expect(routeAction('同意').intent).toBe('approve');
    expect(routeAction('批准，价格合理').intent).toBe('approve');
    expect(routeAction('驳回 价格超预算').intent).toBe('reject');
  });

  it('带多少/统计的句子识别为问数', () => {
    expect(routeAction('今天 A 线合格多少、不良多少').intent).toBe('query');
    expect(routeAction('本月报销多少笔').intent).toBe('query');
    expect(routeAction('统计一下今天产量').intent).toBe('query');
  });

  it('到哪了识别为进度查询，报销金额识别为发单', () => {
    expect(routeAction('我的报销到哪了').intent).toBe('progress');
    expect(routeAction('报销昨天打车去机场 86 元').intent).toBe('create_record');
    expect(routeAction('请假 2 天').intent).toBe('create_record');
  });

  it('无法识别的句子给出能力说明', () => {
    expect(routeAction('你好').intent).toBe('help');
  });
});
