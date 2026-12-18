import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '../auth/auth.types';
import { ActionService } from './action.service';
import { parseInlineDraftCorrection, summarizeConfigDiff } from './agent-draft.utils';

function makeAuth(): AuthContext {
  return {
    tenant: { id: 't-1', code: 'demo', name: '演示工厂', timezone: 'Asia/Shanghai' } as AuthContext['tenant'],
    user: { id: 'u-1', name: '张三', status: 'active' } as AuthContext['user'],
    session: { id: 's-1', ip: '127.0.0.1' } as AuthContext['session'],
    via: 'web',
    currentUser: {
      id: 'u-1',
      name: '张三',
      isConfigAdmin: false,
      permissions: ['obj:office_expense:create', 'obj:office_expense:read'],
      roles: ['staff'],
    },
  } as unknown as AuthContext;
}

describe('WP-41 办事草稿可改/补附件/过期恢复（UX-T06）', () => {
  it('支持卡片内修改金额与补传附件，并在确认提交时真实写入业务记录', async () => {
    const store = new Map<string, Record<string, unknown>>();
    const createRecord = vi.fn().mockResolvedValue({
      id: 'rec-1',
      objectCode: 'office_expense',
      title: '打车去高铁站',
      serialNo: 'BX-20261218-0010',
    });

    const drafts = {
      create: vi.fn(async (input: Record<string, unknown>) => {
        const row = {
          id: input.id,
          tenantId: input.tenantId,
          userId: input.userId,
          conversationId: input.conversationId,
          intent: input.intent,
          objectCode: input.objectCode,
          payloadJson: input.payload,
          cardJson: input.card,
          status: 'pending',
          expiresAt: input.expiresAt,
          createdAt: new Date(),
        };
        store.set(String(row.id), row);
        return row;
      }),
      findById: vi.fn(async (_t: string, _u: string, id: string) => store.get(id) ?? null),
      latestPending: vi.fn(async () => {
        const all = Array.from(store.values()).filter((r) => r.status === 'pending');
        return all[all.length - 1] ?? null;
      }),
      updatePayload: vi.fn(
        async (
          id: string,
          _t: string,
          _u: string,
          input: { payload: Record<string, unknown>; card: Record<string, unknown>; expiresAt: Date },
        ) => {
          const row = store.get(id);
          if (!row || row.status !== 'pending') return null;
          row.payloadJson = input.payload;
          row.cardJson = input.card;
          row.expiresAt = input.expiresAt;
          return row;
        },
      ),
      claimPending: vi.fn(async (id: string) => {
        const row = store.get(id);
        if (!row || row.status !== 'pending') return null;
        row.status = 'processing';
        return row;
      }),
      markConfirmed: vi.fn(async (id: string) => {
        const row = store.get(id);
        if (row) row.status = 'confirmed';
      }),
      markExpired: vi.fn(async (id: string) => {
        const row = store.get(id);
        if (row) row.status = 'expired';
      }),
      markFailed: vi.fn(async (id: string) => {
        const row = store.get(id);
        if (row) row.status = 'failed';
      }),
    };

    const meta = {
      listObjects: vi.fn().mockResolvedValue({
        items: [{ code: 'office_expense', name: '费用报销单', groupName: '财务管理' }],
      }),
      getObject: vi.fn().mockResolvedValue({
        code: 'office_expense',
        name: '费用报销单',
        permissions: { create: true, read: true },
        schema: {
          fields: [
            { code: 'reason', name: '报销事由', type: 'text', required: true },
            { code: 'total_amount', name: '报销金额', type: 'money', required: true },
            { code: 'receipt_files', name: '发票附件', type: 'file', required: false },
          ],
          subtables: [],
        },
      }),
    };

    const repository = {
      findConversation: vi.fn().mockResolvedValue({
        id: 'conv-1',
        mode: 'action',
        channel: 'web',
      }),
      appendMessage: vi.fn().mockImplementation(async (input: Record<string, unknown>) => ({
        id: `msg-${Date.now()}`,
        ...input,
      })),
    };

    const service = new ActionService(
      repository as never,
      drafts as never,
      meta as never,
      { create: createRecord } as never,
      {} as never,
      {} as never,
      { getDataScopePlan: vi.fn().mockResolvedValue({ access: { employments: [] } }) } as never,
      { record: vi.fn(), tryRecord: vi.fn() } as never,
      {} as never,
      { get: vi.fn(), set: vi.fn(), delete: vi.fn() } as never,
      { recordStep: vi.fn(), recordToolCall: vi.fn() } as never,
    );

    const auth = makeAuth();
    // 1. 生成初始 86 元报销草稿
    const first = await service.chat(auth, 'conv-1', { content: '报销昨天打车去机场 86 元' });
    expect(first.card?.type).toBe('action_draft');
    const draftId = String(first.card?.draftId);
    expect(Array.isArray(first.card?.fields)).toBe(true);

    // 2. 对话纠正：金额写错了，是 96
    const corrected = await service.chat(auth, 'conv-1', { content: '金额写错了，是 96' });
    expect(corrected.card?.type).toBe('action_draft');
    expect(String(corrected.card?.summary)).toContain('96');

    // 3. 卡片内直接修改事由并补传发票附件
    const patched = await service.updateDraft(auth, draftId, {
      data: { reason: '打车去高铁站', total_amount: 96 },
      attachments: [{ fileId: 'file-inv-01', filename: '滴滴电子发票.pdf', size: 12480 }],
    });
    expect(String(patched.card.summary)).toContain('96');
    expect(String(patched.card.summary)).toContain('附件 1 个');

    // 4. 模拟草稿超过 15 分钟过期 → confirmDraft 拒绝 410 → recreateDraft 完整保留字段与附件
    const stored = store.get(draftId);
    if (stored) stored.expiresAt = new Date(Date.now() - 60_000);
    await expect(service.confirmDraft(auth, draftId)).rejects.toThrow(/一键重新生成/);

    const recreated = await service.recreateDraft(auth, draftId);
    expect(recreated.draftId).not.toBe(draftId);
    expect(recreated.card.expired).toBe(false);
    expect(String(recreated.card.summary)).toContain('96');
    expect(String(recreated.card.summary)).toContain('附件 1 个');

    // 5. 确认提交重建后的草稿，校验修改后的金额 96 与发票 fileId 真实写入记录
    const confirmed = await service.confirmDraft(auth, recreated.draftId);
    expect(confirmed.status).toBe('confirmed');
    expect(createRecord).toHaveBeenCalledTimes(1);
    const createdArgs = createRecord.mock.calls[0]?.[2] as { data: Record<string, unknown> };
    expect(createdArgs.data.total_amount).toBe(96);
    expect(createdArgs.data.reason).toBe('打车去高铁站');
    expect(createdArgs.data.receipt_files).toEqual(['file-inv-01']);
  });

  it('口语纠正解析覆盖金额、天数与事由，并把配置变更转为人话前后对比', () => {
    const amountFix = parseInlineDraftCorrection('金额写错了，是 96', { total_amount: 86 });
    expect(amountFix?.patch.total_amount).toBe(96);

    const daysFix = parseInlineDraftCorrection('天数改成 3 天', { days: 2 });
    expect(daysFix?.patch.days).toBe(3);

    const reasonFix = parseInlineDraftCorrection('事由改成拜访华东客户', { reason: '打车' });
    expect(reasonFix?.patch.reason).toBe('拜访华东客户');

    const diff = summarizeConfigDiff(
      [
        { op: 'field.update', fieldCode: 'voucher_no', patch: { required: true } },
        { op: 'org.unit.create', name: '喷涂车间' },
      ],
      '调整凭证号必填并新增喷涂车间',
    );
    expect(diff).toEqual([
      { label: '字段必填设置（voucher_no）', before: '选填', after: '必填' },
      { label: '新增组织/车间', before: '无', after: '喷涂车间' },
    ]);
  });
});
