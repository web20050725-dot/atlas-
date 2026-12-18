import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { ERROR_CODES } from '@atlas/shared-types';
import { extractDocumentPreview } from '../src/modules/collab/collab.doc-preview';
import {
  expandScheduleOccurrences,
  isOccurrenceStart,
  parseRecurrenceRule,
  validateRecurrenceRule,
} from '../src/modules/collab/collab.recurrence';
import { createAnnouncementSchema, createScheduleSchema, setDocFolderPermissionsSchema } from '../src/modules/collab/collab.schemas';
import { findReportTemplate, localDateTimeParts, REPORT_TEMPLATES } from '../src/modules/collab/collab.templates';

describe('WP-34 协同办公单测（COL）', () => {
  it('RRULE 解析与周重复展开、COUNT/UNTIL 约束及实例校验', () => {
    const rule = parseRecurrenceRule('FREQ=WEEKLY;BYDAY=MO,WE;INTERVAL=1;COUNT=4');
    expect(rule?.freq).toBe('WEEKLY');
    expect(rule?.byDay).toEqual([0, 2]);
    expect(rule?.count).toBe(4);

    const baseStart = new Date('2026-12-07T02:00:00.000Z'); // 周一
    const baseEnd = new Date('2026-12-07T03:00:00.000Z');
    const occurrences = expandScheduleOccurrences(
      { startAt: baseStart, endAt: baseEnd, recurrenceRule: 'FREQ=WEEKLY;BYDAY=MO,WE;INTERVAL=1;COUNT=4' },
      new Date('2026-12-01T00:00:00.000Z'),
      new Date('2026-12-31T23:59:59.000Z'),
    );
    expect(occurrences.map((item) => item.start.toISOString())).toEqual([
      '2026-12-07T02:00:00.000Z',
      '2026-12-09T02:00:00.000Z',
      '2026-12-14T02:00:00.000Z',
      '2026-12-16T02:00:00.000Z',
    ]);
    expect(isOccurrenceStart({ startAt: baseStart, endAt: baseEnd, recurrenceRule: 'FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4' }, new Date('2026-12-09T02:00:00.000Z'))).toBe(true);
    expect(isOccurrenceStart({ startAt: baseStart, endAt: baseEnd, recurrenceRule: 'FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4' }, new Date('2026-12-10T02:00:00.000Z'))).toBe(false);

    expect(() => validateRecurrenceRule('FREQ=YEARLY')).toThrow();
    expect(validateRecurrenceRule('')).toBeNull();
  });

  it('公告/日程/目录权限输入校验与 4 个汇报模板', () => {
    expect(createAnnouncementSchema.safeParse({ title: '通知', content: '内容' }).success).toBe(false);
    expect(
      createAnnouncementSchema.safeParse({ title: '通知', content: '内容', targetAll: true }).success,
    ).toBe(true);
    expect(
      createScheduleSchema.safeParse({
        title: '周会',
        startAt: '2026-12-18T02:00:00.000Z',
        endAt: '2026-12-18T01:00:00.000Z',
      }).success,
    ).toBe(false);
    expect(
      setDocFolderPermissionsSchema.safeParse({
        permissions: [{ subjectType: 'all', subjectId: 'x', access: 'read' }],
      }).success,
    ).toBe(false);
    expect(
      setDocFolderPermissionsSchema.safeParse({
        permissions: [{ subjectType: 'org_unit', subjectId: '00000000-0000-4000-8000-000000000001', access: 'read', includeSubOrg: true }],
      }).success,
    ).toBe(true);

    expect(REPORT_TEMPLATES.map((item) => item.code)).toEqual(['daily', 'weekly', 'monthly', 'shift']);
    expect(findReportTemplate('daily')?.name).toBe('工作日报');
    const parts = localDateTimeParts(new Date('2026-12-18T09:30:00.000Z'), 'Asia/Shanghai');
    expect(parts.date).toBe('2026-12-18');
    expect(parts.hour).toBe(17);
  });

  it('文档安全预览仅返回纯文本/表格/图片描述，不返回 HTML', async () => {
    const text = await extractDocumentPreview('a.txt', 'text/plain', Buffer.from('<script>alert(1)</script> 文本'));
    expect(text).toEqual({ kind: 'text', text: '<script>alert(1)</script> 文本', truncated: false });
    const image = await extractDocumentPreview('a.png', 'image/png', Buffer.from([1, 2, 3]));
    expect(image).toEqual({ kind: 'image', mimeType: 'image/png' });
    const doc = await extractDocumentPreview('a.doc', 'application/msword', Buffer.from('x'));
    expect(doc.kind).toBe('unsupported');

    const workbook = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([
      ['姓名', '数量'],
      ['张三', 3],
    ]);
    XLSX.utils.book_append_sheet(workbook, sheet, 'Sheet1');
    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    const preview = await extractDocumentPreview(
      'a.xlsx',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer,
    );
    expect(preview.kind).toBe('xlsx');
    if (preview.kind === 'xlsx') {
      expect(preview.sheets[0]?.name).toBe('Sheet1');
      expect(preview.sheets[0]?.rows[0]).toEqual(['姓名', '数量']);
    }
  });

  it('0014 迁移契约：22 张表、约束与 atlas_app DML 授权、错误码', () => {
    const sql = readFileSync(join(process.cwd(), 'drizzle', '0014-collab.sql'), 'utf8');
    const tables = [...sql.matchAll(/CREATE TABLE (\w+)/g)].map((match) => match[1]);
    expect(tables).toHaveLength(22);
    expect(tables).toContain('collab_announcements');
    expect(tables).toContain('collab_announcement_recipients');
    expect(tables).toContain('collab_doc_shares');
    expect(sql).toContain("CHECK (template_code IN ('daily', 'weekly', 'monthly', 'shift'))");
    expect(sql).toContain("CHECK (status IN ('todo', 'in_progress', 'review', 'done'))");
    expect(sql).toContain("CHECK (access IN ('read', 'write'))");
    expect(sql).toContain('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE');
    expect(ERROR_CODES.COLLAB_SHARE_EXPIRED).toBe('COLLAB_SHARE_EXPIRED');
  });
});