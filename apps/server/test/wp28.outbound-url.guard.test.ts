import { describe, expect, it } from 'vitest';
import { AppException } from '@atlas/shared-types';
import { assertOutboundUrlAllowed, isBlockedIp } from '../src/common/security/outbound-url.guard';

async function expectBlocked(
  url: string,
  lookup?: () => Promise<Array<{ address: string; family: number }>>,
) {
  try {
    await assertOutboundUrlAllowed(url, lookup ? { lookup } : {});
    throw new Error(`expected ${url} to be blocked`);
  } catch (error) {
    expect(error).toBeInstanceOf(AppException);
    expect((error as AppException).code).toBe('MCP_OUTBOUND_BLOCKED');
    expect((error as AppException).httpStatus).toBe(400);
  }
}

describe('WP-28 出站安全守卫（SSRF）', () => {
  it('MCP-T03：直接拦截回环与云元数据地址', async () => {
    await expectBlocked('http://127.0.0.1:3000/mcp');
    await expectBlocked('http://169.254.169.254/latest/meta-data');
    await expectBlocked('http://localhost:8080/mcp');
    await expectBlocked('http://[::1]:8080/mcp');
    await expectBlocked('http://10.0.0.8/mcp');
    await expectBlocked('http://192.168.1.10/mcp');
    await expectBlocked('http://172.16.5.4/mcp');
    await expectBlocked('http://metadata.google.internal/computeMetadata/v1');
  });

  it('拦截 IPv4 映射、链路本地、唯一本地与保留网段', () => {
    expect(isBlockedIp('::ffff:127.0.0.1')).toBe(true);
    expect(isBlockedIp('::ffff:169.254.169.254')).toBe(true);
    expect(isBlockedIp('fe80::1')).toBe(true);
    expect(isBlockedIp('fc00::1')).toBe(true);
    expect(isBlockedIp('0.0.0.0')).toBe(true);
    expect(isBlockedIp('100.64.0.1')).toBe(true);
    expect(isBlockedIp('93.184.216.34')).toBe(false);
    expect(isBlockedIp('2606:2800:220:1:248:1893:25c8:1946')).toBe(false);
  });

  it('拦截域名解析到内网地址，放行公网解析结果', async () => {
    await expectBlocked('https://mcp.example.com/mcp', async () => [
      { address: '10.1.2.3', family: 4 },
    ]);
    const allowed = await assertOutboundUrlAllowed('https://mcp.example.com/mcp', {
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    });
    expect(allowed.addresses).toEqual(['93.184.216.34']);
  });

  it('拦截非 http(s) 协议与内嵌凭据 URL', async () => {
    await expectBlocked('file:///etc/passwd');
    await expectBlocked('gopher://127.0.0.1:6379/_INFO');
    await expectBlocked('https://user:pass@mcp.example.com/mcp');
  });

  it('显式白名单仅用于测试/内部放行', async () => {
    const allowed = await assertOutboundUrlAllowed('http://127.0.0.1:9000/mcp', {
      allowHosts: ['127.0.0.1'],
    });
    expect(allowed.addresses).toEqual(['127.0.0.1']);
  });
});
