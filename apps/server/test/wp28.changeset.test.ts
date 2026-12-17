import { describe, expect, it } from 'vitest';
import {
  canAutoApply,
  changesetDraftSchema,
  isHighRiskChangeset,
  validateChangeset,
} from '@atlas/changeset';

describe('WP-28 MCP 外部服务变更集契约', () => {
  const upsertOp = {
    op: 'mcp.server.upsert' as const,
    code: 'partner_crm',
    name: '伙伴 CRM',
    url: 'https://mcp.partner.example.com/mcp',
    authType: 'bearer' as const,
    authToken: 'secret-token',
    timeoutMs: 8000,
  };

  it('mcp.server.upsert / remove 通过 schema 与引用校验', () => {
    const draft = changesetDraftSchema.safeParse({
      title: '注册外部 MCP 服务',
      ops: [upsertOp, { op: 'mcp.server.remove', code: 'old_server' }],
    });
    expect(draft.success).toBe(true);
    const validation = validateChangeset({ ops: [upsertOp] }, {});
    expect(validation.valid).toBe(true);
  });

  it('拒绝非 http(s) 地址与非法编码', () => {
    expect(
      changesetDraftSchema.safeParse({
        title: 'bad url',
        ops: [{ ...upsertOp, url: 'ftp://mcp.example.com/mcp' }],
      }).success,
    ).toBe(false);
    expect(
      changesetDraftSchema.safeParse({
        title: 'bad code',
        ops: [{ ...upsertOp, code: '1bad code' }],
      }).success,
    ).toBe(false);
  });

  it('外部 MCP 服务注册属于高风险操作，需显式确认且不自动应用', () => {
    const risk = isHighRiskChangeset([upsertOp]);
    expect(risk.highRisk).toBe(true);
    expect(risk.reasons.join('')).toContain('外部 MCP 服务');
    expect(canAutoApply('ui', [upsertOp])).toBe(false);
  });
});
