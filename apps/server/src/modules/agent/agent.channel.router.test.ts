import { describe, expect, it } from 'vitest';
import { routeChannelAgent } from './agent.channel.router';

describe('OpenClaw 微信智能体统一路由', () => {
  it('显式前缀优先且去除前缀', () => {
    expect(routeChannelAgent('问答：年假怎么规定', false)).toMatchObject({
      mode: 'qa',
      content: '年假怎么规定',
    });
    expect(routeChannelAgent('办事 报销昨天打车 86 元', false)).toMatchObject({
      mode: 'action',
      content: '报销昨天打车 86 元',
    });
    expect(routeChannelAgent('配置: 把采购流程改成五千以下不找总经理', true)).toMatchObject({
      mode: 'config',
      content: '把采购流程改成五千以下不找总经理',
    });
  });

  it('制度问句优先走知识库，不误判为采购单据', () => {
    expect(routeChannelAgent('采购制度里差旅报销标准是什么？', true)).toMatchObject({
      mode: 'qa',
      reason: 'qa_question',
    });
  });

  it('配置管理员说改流程走配置智能体', () => {
    expect(routeChannelAgent('采购 5000 以下别给总经理批', true)).toMatchObject({
      mode: 'config',
      reason: 'config_edit',
    });
    expect(routeChannelAgent('采购流程怎么改？', true)).toMatchObject({
      mode: 'config',
      reason: 'config_edit',
    });
  });

  it('普通员工说改流程会被礼貌拦截且不进入配置智能体（UX-011）', () => {
    expect(routeChannelAgent('把采购流程改一下', false)).toMatchObject({
      mode: 'action',
      reason: 'config_denied',
      denied: true,
    });
    expect(routeChannelAgent('配置：采购5000以下别给总经理', false)).toMatchObject({
      reason: 'config_denied',
      denied: true,
    });
  });

  it('一句话报工与查进度走办事智能体', () => {
    expect(routeChannelAgent('A 线工单 0312 今天合格 480 不良 6 划伤', false).mode).toBe('action');
    expect(routeChannelAgent('我的采购单到哪了', false).mode).toBe('action');
  });

  it('普通问题默认走制度问答', () => {
    expect(routeChannelAgent('今天食堂几点开饭', false)).toMatchObject({
      mode: 'qa',
      reason: 'default_qa',
    });
  });
});
