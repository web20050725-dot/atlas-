import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifyOpenClawSignature } from './openclaw.signature';
import { parseOpenClawInbound } from './openclaw.types';

const SECRET = 'unit-test-callback-secret-0123456789';

function signature(body: unknown, timestamp: number): string {
  return createHmac('sha256', SECRET)
    .update(`${timestamp}.${JSON.stringify(body)}`)
    .digest('hex');
}

describe('OpenClaw 回调签名与入站解析', () => {
  it('接受 5 分钟内的 timestamp + body HMAC', () => {
    const body = { text: '待办' };
    const timestamp = Date.now();
    expect(
      verifyOpenClawSignature({
        body,
        secret: SECRET,
        timestamp: String(timestamp),
        signature: signature(body, timestamp),
      }),
    ).toBe(true);
  });

  it('拒绝过期时间窗与错误签名', () => {
    const body = { text: '待办' };
    const old = Date.now() - 6 * 60 * 1000;
    expect(
      verifyOpenClawSignature({
        body,
        secret: SECRET,
        timestamp: String(old),
        signature: signature(body, old),
      }),
    ).toBe(false);
    expect(
      verifyOpenClawSignature({
        body,
        secret: SECRET,
        timestamp: String(Date.now()),
        signature: '0'.repeat(64),
      }),
    ).toBe(false);
  });

  it('解析微信私信文本并忽略群聊与出站回显', () => {
    const direct = parseOpenClawInbound({
      accountId: 'default',
      from: { id: 'wx_1', name: '张三' },
      message: { id: 'm1', type: 'text', text: '待办' },
    });
    expect(direct?.externalId).toBe('wx_1');
    expect(direct?.text).toBe('待办');
    expect(direct?.conversationKind).toBe('direct');

    const group = parseOpenClawInbound({
      from: { id: 'wx_1' },
      message: { id: 'm2', type: 'text', text: '待办' },
      conversationKind: 'group',
    });
    expect(group).toBeNull();

    const outbound = parseOpenClawInbound({
      direction: 'outbound',
      from: { id: 'wx_1' },
      message: { id: 'm3', type: 'text', text: '回显' },
    });
    expect(outbound).toBeNull();
  });
});
