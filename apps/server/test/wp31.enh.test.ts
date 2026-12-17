import http from 'node:http';
import { describe, expect, it } from 'vitest';
import { AppException } from '@atlas/shared-types';
import { existsSync } from 'node:fs';
import {
  buildDataScopeSql,
  maskSensitiveValue,
  mergeFieldAccess,
  sanitizeRecordData,
} from '../src/modules/iam/iam.data-scope';
import { compileRecordFilter } from '../src/modules/record/record.query';
import { PgDialect } from 'drizzle-orm/pg-core';
import { pinnedOutboundRequest } from '../src/common/security/outbound-url.guard';

const dialect = new PgDialect();
function toQuery(value: Parameters<typeof dialect.sqlToQuery>[0]) {
  return dialect.sqlToQuery(value);
}

describe('WP-31 数据范围、掩码与相对时间纯函数', () => {
  it('META-ENH-T03：手机/身份证/邮箱/数值掩码与 hidden/masked 裁剪', () => {
    expect(maskSensitiveValue('13812341234')).toBe('138****1234');
    expect(maskSensitiveValue('440301199001011234')).toBe('4403**********1234');
    expect(maskSensitiveValue('alice@example.com')).toBe('a***@example.com');
    expect(maskSensitiveValue(12345)).toBe('****');
    expect(maskSensitiveValue(null)).toBeNull();
    expect(maskSensitiveValue(['13812341234', '13900001111'])).toEqual([
      '138****1234',
      '139****1111',
    ]);

    const access = new Map<string, 'hidden' | 'masked' | 'read'>([
      ['phone', 'masked'],
      ['salary', 'masked'],
      ['secret', 'hidden'],
      ['name', 'read'],
    ]);
    expect(
      sanitizeRecordData(
        { name: '张三', phone: '13812341234', salary: 8800, secret: 'admin-note' },
        access,
      ),
    ).toEqual({ name: '张三', phone: '138****1234', salary: '****' });
  });

  it('字段权限合并遵循 write > read > masked > hidden', () => {
    expect(mergeFieldAccess('hidden', 'masked')).toBe('masked');
    expect(mergeFieldAccess('masked', 'read')).toBe('read');
    expect(mergeFieldAccess('read', 'write')).toBe('write');
    expect(mergeFieldAccess('write', 'masked')).toBe('write');
  });

  it('direct_subordinate 数据范围编译为参数化 employments 子查询并含租户隔离', () => {
    const plan = buildDataScopeSql({
      tenantId: 'tenant-1',
      userId: 'manager-1',
      userOrgIds: [],
      userOrgPaths: [],
      scopes: [
        {
          roleId: 'role-1',
          scopeType: 'direct_subordinate',
          orgUnitPaths: [],
          objectCode: 'orders',
        },
      ],
    });
    expect(plan.unrestricted).toBe(false);
    const chunks = toQuery(plan.condition);
    expect(chunks.sql).toContain('employments');
    expect(chunks.sql).toContain('e.manager_id');
    expect(chunks.sql).toContain('o.leader_id');
    expect(chunks.sql).toContain('e.end_at IS NULL');
    expect(chunks.params).toContain('tenant-1');
    expect(chunks.params).toContain('manager-1');
  });

  it('相对时间运算符按 UTC 日界生成参数化区间', () => {
    const now = new Date('2026-12-17T08:00:00.000Z');
    const context = { fields: new Map(), now };
    const week = toQuery(compileRecordFilter({ field: 'created_at', op: 'last_n_days', value: 7 }, context));
    expect(week.sql).toContain('timestamptz');
    expect(week.params).toContain('2026-12-11T00:00:00.000Z');
    expect(week.params).toContain('2026-12-17T23:59:59.999Z');

    const dateField = {
      code: 'submit_date',
      name: '提交日期',
      type: 'date',
    } as never;
    const month = toQuery(
      compileRecordFilter(
        { field: 'submit_date', op: 'this_month' },
        { fields: new Map([['submit_date', dateField]]), now },
      ),
    );
    expect(month.sql).toContain('::date');
    expect(month.params).toContain('2026-12-01');
    expect(month.params).toContain('2026-12-31');

    const quarter = toQuery(
      compileRecordFilter(
        { field: 'submit_date', op: 'this_quarter' },
        { fields: new Map([['submit_date', dateField]]), now },
      ),
    );
    expect(quarter.params).toContain('2026-10-01');
    expect(quarter.params).toContain('2026-12-31');

    expect(() =>
      compileRecordFilter({ field: 'submit_date', op: 'next_n_days', value: 0 }, {
        fields: new Map([['submit_date', dateField]]),
        now,
      }),
    ).toThrow(AppException);
    expect(() =>
      compileRecordFilter({ field: 'title', op: 'this_month' }, { fields: new Map(), now }),
    ).toThrow(AppException);
  });

  it('pinnedOutboundRequest 支持 GET 且限制响应体大小与 3xx 重定向', async () => {
    const server = http.createServer((req, res) => {
      if (req.url === '/redirect') {
        res.statusCode = 302;
        res.setHeader('location', 'http://127.0.0.1:1/blocked');
        res.end();
        return;
      }
      if (req.url === '/large') {
        res.setHeader('content-type', 'text/plain');
        res.end('x'.repeat(64));
        return;
      }
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ method: req.method, ok: true }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    try {
      const ok = await pinnedOutboundRequest(
        `http://127.0.0.1:${port}/ping`,
        { method: 'GET', timeoutMs: 2000 },
        { allowHosts: ['127.0.0.1'] },
      );
      expect(ok.status).toBe(200);
      expect(JSON.parse(ok.text)).toEqual({ method: 'GET', ok: true });

      await expect(
        pinnedOutboundRequest(
          `http://127.0.0.1:${port}/large`,
          { method: 'GET', timeoutMs: 2000, maxBytes: 16 },
          { allowHosts: ['127.0.0.1'] },
        ),
      ).rejects.toMatchObject({ httpStatus: 502 });

      await expect(
        pinnedOutboundRequest(
          `http://127.0.0.1:${port}/redirect`,
          { method: 'GET', timeoutMs: 2000 },
          { allowHosts: ['127.0.0.1'] },
        ),
      ).rejects.toMatchObject({ code: 'MCP_OUTBOUND_BLOCKED', httpStatus: 400 });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('工作区存在新增公开表单迁移文件', () => {
    expect(existsSync('drizzle/0011-public-forms.sql')).toBe(true);
  });
});