import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { isHighRiskChangeset, validateChangeset } from '@atlas/changeset';
import { RealtimeService } from '../src/modules/notify/realtime.service';
import { robotRetryDelayMs } from '../src/modules/notify/robot.service';

describe('WP-33 实时事件与群机器人（单测）', () => {
  it('notify.robot.upsert 校验 Webhook 必填、协议白名单并标记为高风险', () => {
    const missing = validateChangeset({
      ops: [
        {
          op: 'notify.robot.upsert',
          code: 'alert_bot',
          name: '告警机器人',
          channelType: 'wecom',
        },
      ],
    });
    expect(missing.valid).toBe(false);

    const ftp = validateChangeset({
      ops: [
        {
          op: 'notify.robot.upsert',
          code: 'alert_bot',
          name: '告警机器人',
          channelType: 'wecom',
          webhookUrl: 'ftp://example.com/hook',
        },
      ],
    });
    expect(ftp.valid).toBe(false);

    const ok = validateChangeset({
      ops: [
        {
          op: 'notify.robot.upsert',
          code: 'alert_bot',
          name: '告警机器人',
          channelType: 'dingtalk',
          webhookUrl: 'https://oapi.dingtalk.com/robot/send?access_token=abc',
          secret: 'SEC123',
          categories: ['todo', 'system'],
          enabled: true,
        },
        { op: 'notify.robot.remove', code: 'old_bot' },
      ],
    });
    expect(ok.valid).toBe(true);
    expect(ok.highRisk).toBe(true);
    const parsed = validateChangeset({ ops: [] });
    expect(parsed.valid).toBe(false);
    expect(isHighRiskChangeset([]).highRisk).toBe(false);
  });

  it('RealtimeService 按租户与用户过滤推送并支持退订', async () => {
    const service = new RealtimeService();
    const receivedA: Array<{ event: string; data: unknown }> = [];
    const receivedB: Array<{ event: string; data: unknown }> = [];
    const offA = service.subscribe('tenant-1', 'user-a', (event, data) => {
      receivedA.push({ event, data });
    }, vi.fn());
    const offB = service.subscribe('tenant-1', 'user-b', (event, data) => {
      receivedB.push({ event, data });
    }, vi.fn());

    await service.publishToUser('tenant-1', 'user-a', 'unread.updated', { unread: 3, todo: 1 });
    await service.publishToTenant('tenant-1', 'config.version', { version: 7, changesetId: 'cs-1' });
    await service.publishToTenant('tenant-2', 'config.version', { version: 9, changesetId: 'cs-2' });

    expect(receivedA).toEqual([
      { event: 'unread.updated', data: { unread: 3, todo: 1 } },
      { event: 'config.version', data: { version: 7, changesetId: 'cs-1' } },
    ]);
    expect(receivedB).toEqual([{ event: 'config.version', data: { version: 7, changesetId: 'cs-1' } }]);

    offA();
    offB();
    expect(service.connectionCount()).toBe(0);
    await service.publishToUser('tenant-1', 'user-a', 'unread.updated', { unread: 0, todo: 0 });
    expect(receivedA).toHaveLength(2);
    await service.onModuleDestroy();
  });

  it('群机器人重试退避与 0013 迁移契约', () => {
    expect(robotRetryDelayMs(1)).toBe(60_000);
    expect(robotRetryDelayMs(2)).toBe(300_000);
    expect(robotRetryDelayMs(3)).toBe(1_500_000);
    const sql = readFileSync(join(process.cwd(), 'drizzle', '0013-realtime-robots.sql'), 'utf8');
    expect(sql).toContain('CREATE TABLE notify_robots');
    expect(sql).toContain('CREATE TABLE notify_robot_deliveries');
    expect(sql).toContain("CHECK (channel_type IN ('wecom', 'dingtalk', 'webhook'))");
    expect(sql).toContain('ix_notify_robot_deliveries_pending');
    expect(sql).toContain('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE notify_robots, notify_robot_deliveries');
  });
});