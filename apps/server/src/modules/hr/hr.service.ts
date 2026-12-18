import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { and, asc, count, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { assertPermission } from '../../common/auth/permissions';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { users } from '../../common/db/schema/auth';
import { hrLeaveLedger } from '../../common/db/schema/hr';
import { tenantPlugins } from '../../common/db/schema/inventory';
import { objectDefs, records } from '../../common/db/schema/meta';
import { employments, orgUnits } from '../../common/db/schema/org';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/auth.types';
import { IamService } from '../iam/iam.service';
import { RecordService } from '../record/record.service';
import type {
  HrAppealInput,
  HrLeaveBalanceQueryInput,
  HrLeaveGrantInput,
  HrLedgerQueryInput,
  HrManagerReviewInput,
  HrMonthlyQueryInput,
  HrPunchInput,
  HrResolveAppealInput,
  HrScheduleBatchInput,
  HrSelfReviewInput,
} from './hr.schemas';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HR_OBJECTS = [
  'hr_attendance_group',
  'hr_shift',
  'hr_schedule',
  'hr_attendance_record',
  'hr_leave_type',
  'hr_leave_balance',
  'hr_leave_request',
  'hr_overtime_request',
  'hr_makeup_request',
  'hr_monthly_attendance',
  'hr_perf_metric',
  'hr_perf_plan',
  'hr_perf_evaluation',
] as const;
const DEFAULT_TIMEZONE = 'Asia/Shanghai';
const GRADE_ORDER = ['A', 'B', 'C', 'D'] as const;

export interface HrSettings {
  defaultGeofenceRadiusM: number;
  defaultLateToleranceMinutes: number;
  defaultEarlyToleranceMinutes: number;
  allowOutsideAsFieldDefault: boolean;
  performanceDistributionEnabled: boolean;
}

const DEFAULT_SETTINGS: HrSettings = {
  defaultGeofenceRadiusM: 200,
  defaultLateToleranceMinutes: 5,
  defaultEarlyToleranceMinutes: 5,
  allowOutsideAsFieldDefault: true,
  performanceDistributionEnabled: true,
};

interface EmployeeInfo {
  userId: string;
  userName: string;
  orgUnitId: string | null;
  orgName: string | null;
  orgPath: string | null;
  managerId: string | null;
  orgLeaderId: string | null;
}

interface MonthlyStats {
  plannedDays: number;
  attendedDays: number;
  lateCount: number;
  earlyCount: number;
  missedCount: number;
  exceptionCount: number;
  fieldCount: number;
  leaveDays: number;
  overtimeHours: number;
}

function asData(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? { ...(value as Record<string, unknown>) }
    : {};
}

function asNumber(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function formatDays(value: number): string {
  return round2(value).toFixed(2);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value);
}

function validUuid(value: unknown, fallback: string): string {
  return typeof value === 'string' && UUID_PATTERN.test(value) ? value : fallback;
}

function formatDateInTimeZone(date: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: DEFAULT_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  }
}

function localMinutesInTimeZone(date: Date, timeZone: string): number {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? 0);
    const minute = Number(parts.find((part) => part.type === 'minute')?.value ?? 0);
    return (hour % 24) * 60 + minute;
  } catch {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: DEFAULT_TIMEZONE,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? 0);
    const minute = Number(parts.find((part) => part.type === 'minute')?.value ?? 0);
    return (hour % 24) * 60 + minute;
  }
}

function parseHHMM(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return hour * 60 + minute;
}

function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const earthRadius = 6_371_000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return earthRadius * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function parseDateOnly(value: string): Date {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1, day ?? 1));
}

function formatUtcDate(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(
    date.getUTCDate(),
  ).padStart(2, '0')}`;
}

function monthRange(month: string): { start: string; end: string; days: number } {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) {
    throw new AppException(ERROR_CODES.VALIDATION_FAILED, '月份格式必须为 YYYY-MM', 422);
  }
  const year = Number(match[1]);
  const mon = Number(match[2]);
  if (mon < 1 || mon > 12) {
    throw new AppException(ERROR_CODES.VALIDATION_FAILED, '月份不合法', 422);
  }
  const days = new Date(Date.UTC(year, mon, 0)).getUTCDate();
  return {
    start: `${match[1]}-${match[2]}-01`,
    end: `${match[1]}-${match[2]}-${String(days).padStart(2, '0')}`,
    days,
  };
}

function eachDateInclusive(start: string, end: string): string[] {
  const output: string[] = [];
  const cursor = parseDateOnly(start);
  const last = parseDateOnly(end);
  while (cursor.getTime() <= last.getTime() && output.length < 400) {
    output.push(formatUtcDate(cursor));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return output;
}

function monthsForRange(startDate: string, endDate: string): string[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) return [];
  const safeEnd = /^\d{4}-\d{2}-\d{2}$/.test(endDate) && endDate >= startDate ? endDate : startDate;
  const months: string[] = [];
  let [year = new Date().getUTCFullYear(), month = 1] = startDate.slice(0, 7).split('-').map(Number);
  const [endYear = year, endMonth = month] = safeEnd.slice(0, 7).split('-').map(Number);
  while (months.length < 36) {
    months.push(`${year}-${String(month).padStart(2, '0')}`);
    if (year === endYear && month === endMonth) break;
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return months;
}

function gradeFor(score: number): (typeof GRADE_ORDER)[number] {
  if (score >= 90) return 'A';
  if (score >= 80) return 'B';
  if (score >= 70) return 'C';
  return 'D';
}

function parseWifiSsids(raw: unknown): string[] {
  if (typeof raw !== 'string') return [];
  return raw
    .split(/[,，\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

@Injectable()
export class HrService {
  private readonly logger = new Logger(HrService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(IamService) private readonly iam: IamService,
    @Inject(RecordService) private readonly records: RecordService,
  ) {}

  // ---------------------------------------------------------------- settings / enablement

  private parseSettings(raw: unknown): HrSettings {
    const value = asData(raw);
    const clampInt = (input: unknown, fallback: number, min: number, max: number) =>
      Math.min(max, Math.max(min, Math.round(asNumber(input, fallback))));
    return {
      defaultGeofenceRadiusM: clampInt(
        value.defaultGeofenceRadiusM,
        DEFAULT_SETTINGS.defaultGeofenceRadiusM,
        20,
        5000,
      ),
      defaultLateToleranceMinutes: clampInt(
        value.defaultLateToleranceMinutes,
        DEFAULT_SETTINGS.defaultLateToleranceMinutes,
        0,
        120,
      ),
      defaultEarlyToleranceMinutes: clampInt(
        value.defaultEarlyToleranceMinutes,
        DEFAULT_SETTINGS.defaultEarlyToleranceMinutes,
        0,
        120,
      ),
      allowOutsideAsFieldDefault:
        typeof value.allowOutsideAsFieldDefault === 'boolean'
          ? value.allowOutsideAsFieldDefault
          : DEFAULT_SETTINGS.allowOutsideAsFieldDefault,
      performanceDistributionEnabled:
        typeof value.performanceDistributionEnabled === 'boolean'
          ? value.performanceDistributionEnabled
          : DEFAULT_SETTINGS.performanceDistributionEnabled,
    };
  }

  async getSettings(tenantId: string): Promise<HrSettings> {
    const rows = await this.db
      .select({ settingsJson: tenantPlugins.settingsJson })
      .from(tenantPlugins)
      .where(and(eq(tenantPlugins.tenantId, tenantId), eq(tenantPlugins.code, 'plugin_hr')))
      .limit(1);
    if (!rows[0]) {
      throw new AppException(
        ERROR_CODES.VALIDATION_FAILED,
        'HR 插件尚未安装或启用，请先安装 hr_attendance / hr_performance 模板与 plugin_hr 插件',
        409,
      );
    }
    return this.parseSettings(rows[0].settingsJson);
  }

  // ---------------------------------------------------------------- common helpers

  private async getRecordRow(tenantId: string, objectCode: string, id: string) {
    const rows = await this.db
      .select()
      .from(records)
      .where(
        and(
          eq(records.tenantId, tenantId),
          eq(records.objectCode, objectCode),
          eq(records.id, id),
          isNull(records.deletedAt),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  private async requireRecordRow(tenantId: string, objectCode: string, id: string) {
    const row = await this.getRecordRow(tenantId, objectCode, id);
    if (!row) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '记录不存在', 404);
    }
    return row;
  }

  private async employeeInfo(tenantId: string, userId: string): Promise<EmployeeInfo | null> {
    const userRows = await this.db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(and(eq(users.tenantId, tenantId), eq(users.id, userId)))
      .limit(1);
    const user = userRows[0];
    if (!user) return null;
    const empRows = await this.db
      .select({
        orgUnitId: employments.orgUnitId,
        managerId: employments.managerId,
        orgName: orgUnits.name,
        orgPath: orgUnits.path,
        orgLeaderId: orgUnits.leaderId,
      })
      .from(employments)
      .innerJoin(orgUnits, eq(employments.orgUnitId, orgUnits.id))
      .where(
        and(
          eq(employments.tenantId, tenantId),
          eq(employments.userId, userId),
          isNull(employments.endAt),
        ),
      )
      .orderBy(desc(employments.isPrimary), asc(employments.createdAt))
      .limit(1);
    const emp = empRows[0];
    return {
      userId,
      userName: user.name,
      orgUnitId: emp?.orgUnitId ?? null,
      orgName: emp?.orgName ?? null,
      orgPath: emp?.orgPath ?? null,
      managerId: emp?.managerId ?? null,
      orgLeaderId: emp?.orgLeaderId ?? null,
    };
  }

  private async nameMap(tenantId: string, userIds: string[]): Promise<Map<string, string>> {
    const ids = [...new Set(userIds.filter((id) => UUID_PATTERN.test(id)))];
    if (ids.length === 0) return new Map();
    const rows = await this.db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(and(eq(users.tenantId, tenantId), inArray(users.id, ids)));
    return new Map(rows.map((row) => [row.id, row.name]));
  }

  private async orgNameMap(tenantId: string, orgIds: string[]): Promise<Map<string, string>> {
    const ids = [...new Set(orgIds.filter((id) => UUID_PATTERN.test(id)))];
    if (ids.length === 0) return new Map();
    const rows = await this.db
      .select({ id: orgUnits.id, name: orgUnits.name })
      .from(orgUnits)
      .where(and(eq(orgUnits.tenantId, tenantId), inArray(orgUnits.id, ids)));
    return new Map(rows.map((row) => [row.id, row.name]));
  }

  private async currentRoleCodes(tenantId: string, userId: string, objectCode: string): Promise<string[]> {
    const plan = await this.iam.getDataScopePlan(tenantId, userId, objectCode);
    return plan.access.roleCodes ?? [];
  }

  private async assertEmployeeVisible(auth: AuthContext, employeeId: string): Promise<void> {
    const plan = await this.iam.getDataScopePlan(auth.tenant.id, auth.currentUser.id, 'hr_leave_balance');
    const roles = plan.access.roleCodes ?? [];
    if (plan.unrestricted || roles.includes('super_admin') || roles.includes('hr_admin')) return;
    if (!roles.includes('hr_supervisor')) {
      if (employeeId !== auth.currentUser.id) {
        throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '无权查看该员工数据', 403);
      }
      return;
    }
    const info = await this.employeeInfo(auth.tenant.id, employeeId);
    if (!info?.orgPath) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '无权查看该员工数据', 403);
    }
    const visible = (plan.access.orgPaths ?? []).some(
      (path) => info.orgPath === path || info.orgPath!.startsWith(`${path}.`),
    );
    if (!visible) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '无权查看该员工数据', 403);
    }
  }

  private async objectVersion(tenantId: string, objectCode: string): Promise<number> {
    const rows = await this.db
      .select({ version: objectDefs.version })
      .from(objectDefs)
      .where(and(eq(objectDefs.tenantId, tenantId), eq(objectDefs.code, objectCode)))
      .limit(1);
    if (!rows[0]) {
      throw new AppException(ERROR_CODES.META_OBJECT_NOT_FOUND, `业务对象不存在：${objectCode}`, 409);
    }
    return rows[0].version;
  }

  private async updateRecordData(
    tenantId: string,
    objectCode: string,
    id: string,
    expectedVersion: number,
    nextData: Record<string, unknown>,
    actorId: string,
  ) {
    const now = new Date();
    const [updated] = await this.db
      .update(records)
      .set({
        data: nextData,
        ...(typeof nextData.title === 'string' ? { title: nextData.title } : {}),
        version: expectedVersion + 1,
        updatedBy: actorId,
        updatedAt: now,
      })
      .where(
        and(
          eq(records.tenantId, tenantId),
          eq(records.objectCode, objectCode),
          eq(records.id, id),
          eq(records.version, expectedVersion),
          isNull(records.deletedAt),
        ),
      )
      .returning();
    if (!updated) {
      throw new AppException(
        ERROR_CODES.META_VERSION_CONFLICT,
        '记录已被其他用户修改，请刷新后重试',
        409,
      );
    }
    return updated;
  }

  // ---------------------------------------------------------------- attendance

  async batchSchedules(auth: AuthContext, input: HrScheduleBatchInput) {
    assertPermission(auth.currentUser, 'obj:hr_schedule:create');
    await this.getSettings(auth.tenant.id);
    const employee = await this.employeeInfo(auth.tenant.id, input.employeeId);
    if (!employee) throw new AppException(ERROR_CODES.NOT_FOUND, '员工不存在', 404);
    const group = await this.requireRecordRow(auth.tenant.id, 'hr_attendance_group', input.attendanceGroupId);
    const shift = await this.requireRecordRow(auth.tenant.id, 'hr_shift', input.shiftId);
    const groupData = asData(group.data);
    const shiftData = asData(shift.data);
    if (String(groupData.status ?? 'active') === 'inactive') {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '考勤组已停用', 409);
    }
    if (String(shiftData.status ?? 'active') === 'inactive') {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '班次已停用', 409);
    }
    const weekdays = new Set(input.weekdays ?? [1, 2, 3, 4, 5]);
    const dates = eachDateInclusive(input.startDate, input.endDate).filter((date) => {
      const day = parseDateOnly(date).getUTCDay();
      return weekdays.has(day === 0 ? 7 : day);
    });
    const created: Array<{ id: string; scheduleDate: string }> = [];
    let skipped = 0;
    for (const scheduleDate of dates) {
      const existing = await this.db
        .select({ id: records.id })
        .from(records)
        .where(
          and(
            eq(records.tenantId, auth.tenant.id),
            eq(records.objectCode, 'hr_schedule'),
            isNull(records.deletedAt),
            sql`${records.data}->>'employee' = ${input.employeeId}`,
            sql`${records.data}->>'schedule_date' = ${scheduleDate}`,
          ),
        )
        .limit(1);
      if (existing[0]) {
        skipped += 1;
        continue;
      }
      const view = await this.records.create(auth, 'hr_schedule', {
        submit: false,
        data: {
          title: `${employee.userName} · ${scheduleDate} ${text(shiftData.name)}`,
          employee: input.employeeId,
          dept: employee.orgUnitId,
          attendance_group: input.attendanceGroupId,
          shift: input.shiftId,
          schedule_date: scheduleDate,
          cycle_code: input.cycleCode ?? scheduleDate.slice(0, 7),
          cycle_type: input.cycleType ?? 'weekly',
          status: 'planned',
        },
      });
      if (employee.orgUnitId) {
        await this.db
          .update(records)
          .set({ ownerUserId: input.employeeId, ownerOrgId: employee.orgUnitId, updatedBy: auth.currentUser.id })
          .where(and(eq(records.tenantId, auth.tenant.id), eq(records.id, view.id)));
      } else {
        await this.db
          .update(records)
          .set({ ownerUserId: input.employeeId, updatedBy: auth.currentUser.id })
          .where(and(eq(records.tenantId, auth.tenant.id), eq(records.id, view.id)));
      }
      created.push({ id: view.id, scheduleDate });
    }
    await this.auditRecord(auth, 'hr.schedule.batch', input.employeeId, {
      attendanceGroupId: input.attendanceGroupId,
      shiftId: input.shiftId,
      startDate: input.startDate,
      endDate: input.endDate,
      created: created.length,
      skipped,
    });
    return { created: created.length, skipped, items: created };
  }

  async punch(auth: AuthContext, input: HrPunchInput) {
    assertPermission(auth.currentUser, 'obj:hr_attendance_record:create');
    const settings = await this.getSettings(auth.tenant.id);
    const employee = await this.employeeInfo(auth.tenant.id, auth.currentUser.id);
    if (!employee) throw new AppException(ERROR_CODES.NOT_FOUND, '员工不存在', 404);
    const punchAt = input.punchAt ? new Date(input.punchAt) : new Date();
    if (Number.isNaN(punchAt.getTime())) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '打卡时间格式无效', 422);
    }
    const workDate = input.workDate ?? formatDateInTimeZone(punchAt, DEFAULT_TIMEZONE);
    const scheduleRows = await this.db
      .select()
      .from(records)
      .where(
        and(
          eq(records.tenantId, auth.tenant.id),
          eq(records.objectCode, 'hr_schedule'),
          isNull(records.deletedAt),
          sql`${records.data}->>'employee' = ${auth.currentUser.id}`,
          sql`${records.data}->>'schedule_date' = ${workDate}`,
        ),
      )
      .orderBy(desc(records.updatedAt))
      .limit(1);
    const schedule = scheduleRows[0] ?? null;
    const scheduleData = asData(schedule?.data);
    const groupId = input.groupId ?? (typeof scheduleData.attendance_group === 'string' ? scheduleData.attendance_group : '');
    if (!groupId || !UUID_PATTERN.test(groupId)) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '未找到考勤组，请先排班或指定考勤组', 409);
    }
    const groupRow = await this.requireRecordRow(auth.tenant.id, 'hr_attendance_group', groupId);
    const groupData = asData(groupRow.data);
    if (String(groupData.status ?? 'active') === 'inactive') {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '考勤组已停用', 409);
    }
    const shiftId = typeof scheduleData.shift === 'string' ? scheduleData.shift : '';
    const shiftRow =
      shiftId && UUID_PATTERN.test(shiftId)
        ? await this.getRecordRow(auth.tenant.id, 'hr_shift', shiftId)
        : null;
    const shiftData = asData(shiftRow?.data);
    const timeZone = text(groupData.timezone).trim() || DEFAULT_TIMEZONE;
    const requireGps = groupData.require_gps !== false;
    const requireWifi = groupData.require_wifi === true;
    const outsideAction = text(groupData.outside_action) || 'mark_field';
    const radius = Math.max(20, asNumber(groupData.geofence_radius_m, settings.defaultGeofenceRadiusM));
    const centerLat = asNumber(groupData.latitude, NaN);
    const centerLng = asNumber(groupData.longitude, NaN);
    const hasLocation = typeof input.latitude === 'number' && typeof input.longitude === 'number';

    let result = 'normal';
    let isField = false;
    let locationStatus = 'inside';
    let exceptionReason: string | null = null;
    let distanceMeters: number | null = null;

    if (requireGps) {
      if (!hasLocation) {
        if (outsideAction === 'reject') {
          throw new AppException(ERROR_CODES.HR_LOCATION_REQUIRED, '打卡需要提供定位信息', 422);
        }
        result = 'exception';
        locationStatus = 'no_location';
        exceptionReason = '缺少定位信息';
      } else if (Number.isFinite(centerLat) && Number.isFinite(centerLng)) {
        distanceMeters = haversineMeters(centerLat, centerLng, input.latitude!, input.longitude!);
        if (distanceMeters > radius) {
          if (outsideAction === 'reject') {
            throw new AppException(
              ERROR_CODES.HR_OUTSIDE_GEOFENCE,
              `当前不在考勤围栏内（距离 ${Math.round(distanceMeters)} 米，允许 ${radius} 米）`,
              422,
              { distanceMeters: Math.round(distanceMeters), radiusMeters: radius },
            );
          }
          result = 'field';
          isField = true;
          locationStatus = 'outside';
          exceptionReason = `地理围栏外打卡（距离 ${Math.round(distanceMeters)} 米），标记外勤`;
        }
      }
    }

    if (result === 'normal' && requireWifi) {
      const allowed = parseWifiSsids(groupData.wifi_ssids);
      const provided = (input.wifiSsid ?? '').trim();
      const matched =
        provided.length > 0 && allowed.some((ssid) => ssid.toLowerCase() === provided.toLowerCase());
      if (!matched) {
        if (outsideAction === 'reject') {
          throw new AppException(ERROR_CODES.HR_WIFI_MISMATCH, 'WiFi 校验未通过', 422);
        }
        result = 'exception';
        locationStatus = 'wifi_mismatch';
        exceptionReason = 'WiFi 校验未通过';
      }
    }

    if (result === 'normal' && shiftRow) {
      const startMinutes = parseHHMM(shiftData.start_time);
      const endMinutes = parseHHMM(shiftData.end_time);
      const localMinutes = localMinutesInTimeZone(punchAt, timeZone);
      const lateTolerance = Math.max(
        0,
        asNumber(
          groupData.late_tolerance_minutes,
          asNumber(shiftData.late_tolerance_minutes, settings.defaultLateToleranceMinutes),
        ),
      );
      const earlyTolerance = Math.max(
        0,
        asNumber(
          groupData.early_tolerance_minutes,
          asNumber(shiftData.early_tolerance_minutes, settings.defaultEarlyToleranceMinutes),
        ),
      );
      if (input.punchType === 'clock_in' && startMinutes !== null && localMinutes > startMinutes + lateTolerance) {
        result = 'late';
        exceptionReason = `上班迟到（班次 ${text(shiftData.start_time)}）`;
      }
      if (input.punchType === 'clock_out' && endMinutes !== null && localMinutes < endMinutes - earlyTolerance) {
        result = 'early';
        exceptionReason = `下班早退（班次 ${text(shiftData.end_time)}）`;
      }
    }

    const created = await this.records.create(auth, 'hr_attendance_record', {
      submit: false,
      data: {
        title: `${workDate} ${input.punchType === 'clock_in' ? '上班打卡' : '下班打卡'}`,
        employee: auth.currentUser.id,
        dept: employee.orgUnitId,
        attendance_group: groupId,
        ...(shiftId && UUID_PATTERN.test(shiftId) ? { shift: shiftId } : {}),
        work_date: workDate,
        punch_type: input.punchType,
        punch_at: punchAt.toISOString(),
        ...(hasLocation ? { latitude: input.latitude, longitude: input.longitude } : {}),
        ...(input.wifiSsid ? { wifi_ssid: input.wifiSsid } : {}),
        location_status: locationStatus,
        result,
        is_field: isField,
        ...(exceptionReason ? { exception_reason: exceptionReason } : {}),
        source: 'app',
        ...(input.remark ? { remark: input.remark } : {}),
      },
    });
    const monthly = await this.recomputeMonthlyAttendance(
      auth.tenant.id,
      auth.currentUser.id,
      workDate.slice(0, 7),
      auth.currentUser.id,
    );
    await this.auditRecord(auth, 'hr.attendance.punch', created.id, {
      workDate,
      punchType: input.punchType,
      result,
      isField,
      locationStatus,
      ...(distanceMeters !== null ? { distanceMeters: Math.round(distanceMeters) } : {}),
    });
    return { record: created, result, isField, locationStatus, exceptionReason, monthly };
  }

  private async computeMonthlyStats(
    tenantId: string,
    employeeId: string,
    month: string,
  ): Promise<MonthlyStats> {
    const range = monthRange(month);
    const scheduleRows = await this.db
      .select({ data: records.data })
      .from(records)
      .where(
        and(
          eq(records.tenantId, tenantId),
          eq(records.objectCode, 'hr_schedule'),
          isNull(records.deletedAt),
          sql`${records.data}->>'employee' = ${employeeId}`,
          sql`${records.data}->>'schedule_date' >= ${range.start}`,
          sql`${records.data}->>'schedule_date' <= ${range.end}`,
        ),
      );
    const scheduledDates = new Set<string>();
    for (const row of scheduleRows) {
      const data = asData(row.data);
      if (String(data.status ?? 'planned') !== 'cancelled' && typeof data.schedule_date === 'string') {
        scheduledDates.add(data.schedule_date);
      }
    }
    const attendanceRows = await this.db
      .select({ data: records.data })
      .from(records)
      .where(
        and(
          eq(records.tenantId, tenantId),
          eq(records.objectCode, 'hr_attendance_record'),
          isNull(records.deletedAt),
          sql`${records.data}->>'employee' = ${employeeId}`,
          sql`${records.data}->>'work_date' >= ${range.start}`,
          sql`${records.data}->>'work_date' <= ${range.end}`,
        ),
      );
    const attendedDates = new Set<string>();
    let lateCount = 0;
    let earlyCount = 0;
    let exceptionCount = 0;
    let fieldCount = 0;
    for (const row of attendanceRows) {
      const data = asData(row.data);
      const result = text(data.result) || 'normal';
      const workDate = text(data.work_date);
      if (['normal', 'late', 'early', 'field'].includes(result) && workDate) {
        attendedDates.add(workDate);
      }
      if (result === 'late') lateCount += 1;
      if (result === 'early') earlyCount += 1;
      if (result === 'exception') exceptionCount += 1;
      if (data.is_field === true || result === 'field') fieldCount += 1;
    }

    const leaveRows = await this.db
      .select({ data: records.data })
      .from(records)
      .where(
        and(
          eq(records.tenantId, tenantId),
          eq(records.objectCode, 'hr_leave_request'),
          isNull(records.deletedAt),
          sql`${records.data}->>'employee' = ${employeeId}`,
          sql`(lower(${records.flowStatus}) = 'approved' OR ${records.data}->>'status' = 'approved')`,
          sql`${records.data}->>'start_date' <= ${range.end}`,
          sql`${records.data}->>'end_date' >= ${range.start}`,
        ),
      );
    let leaveDays = 0;
    for (const row of leaveRows) {
      const data = asData(row.data);
      const start = text(data.start_date);
      const end = text(data.end_date) || start;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) continue;
      const clampedStart = start < range.start ? range.start : start;
      const clampedEnd = end > range.end ? range.end : end;
      if (clampedEnd < clampedStart) continue;
      leaveDays += eachDateInclusive(clampedStart, clampedEnd).length;
    }

    const overtimeRows = await this.db
      .select({ data: records.data })
      .from(records)
      .where(
        and(
          eq(records.tenantId, tenantId),
          eq(records.objectCode, 'hr_overtime_request'),
          isNull(records.deletedAt),
          sql`${records.data}->>'employee' = ${employeeId}`,
          sql`(lower(${records.flowStatus}) = 'approved' OR ${records.data}->>'status' = 'approved')`,
          sql`${records.data}->>'overtime_date' >= ${range.start}`,
          sql`${records.data}->>'overtime_date' <= ${range.end}`,
        ),
      );
    let overtimeHours = 0;
    for (const row of overtimeRows) {
      overtimeHours += asNumber(asData(row.data).hours, 0);
    }

    return {
      plannedDays: scheduledDates.size,
      attendedDays: attendedDates.size,
      lateCount,
      earlyCount,
      missedCount: Math.max(0, scheduledDates.size - attendedDates.size),
      exceptionCount,
      fieldCount,
      leaveDays: round2(leaveDays),
      overtimeHours: round2(overtimeHours),
    };
  }

  async recomputeMonthlyAttendance(
    tenantId: string,
    employeeId: string,
    month: string,
    actorId: string,
  ) {
    const info = await this.employeeInfo(tenantId, employeeId);
    if (!info) throw new AppException(ERROR_CODES.NOT_FOUND, '员工不存在', 404);
    const stats = await this.computeMonthlyStats(tenantId, employeeId, month);
    const title = `${month} 月度考勤 · ${info.userName}`;
    const nextData: Record<string, unknown> = {
      title,
      month,
      employee: employeeId,
      dept: info.orgUnitId,
      planned_days: stats.plannedDays,
      attended_days: stats.attendedDays,
      late_count: stats.lateCount,
      early_count: stats.earlyCount,
      missed_count: stats.missedCount,
      exception_count: stats.exceptionCount,
      field_count: stats.fieldCount,
      leave_days: stats.leaveDays,
      overtime_hours: stats.overtimeHours,
    };
    const existing = await this.db
      .select()
      .from(records)
      .where(
        and(
          eq(records.tenantId, tenantId),
          eq(records.objectCode, 'hr_monthly_attendance'),
          isNull(records.deletedAt),
          sql`${records.data}->>'employee' = ${employeeId}`,
          sql`${records.data}->>'month' = ${month}`,
        ),
      )
      .limit(1);
    const now = new Date();
    let recordId: string;
    let version: number;
    if (existing[0]) {
      const [updated] = await this.db
        .update(records)
        .set({
          data: nextData,
          title,
          ownerUserId: employeeId,
          ownerOrgId: info.orgUnitId,
          version: existing[0].version + 1,
          updatedBy: actorId,
          updatedAt: now,
        })
        .where(and(eq(records.tenantId, tenantId), eq(records.id, existing[0].id)))
        .returning({ id: records.id, version: records.version });
      recordId = updated?.id ?? existing[0].id;
      version = updated?.version ?? existing[0].version + 1;
    } else {
      const schemaVersion = await this.objectVersion(tenantId, 'hr_monthly_attendance');
      recordId = randomUUID();
      const [inserted] = await this.db
        .insert(records)
        .values({
          id: recordId,
          tenantId,
          objectCode: 'hr_monthly_attendance',
          title,
          data: nextData,
          status: 'active',
          ownerUserId: employeeId,
          ownerOrgId: info.orgUnitId,
          schemaVersion,
          version: 1,
          createdBy: actorId,
          updatedBy: actorId,
        })
        .returning({ version: records.version });
      version = inserted?.version ?? 1;
    }
    return {
      id: recordId,
      employeeId,
      employeeName: info.userName,
      deptId: info.orgUnitId,
      deptName: info.orgName,
      month,
      ...stats,
      version,
      updatedAt: now.toISOString(),
    };
  }

  async monthlyAttendance(auth: AuthContext, query: HrMonthlyQueryInput) {
    assertPermission(auth.currentUser, 'obj:hr_monthly_attendance:read');
    await this.getSettings(auth.tenant.id);
    const month = query.month ?? formatDateInTimeZone(new Date(), DEFAULT_TIMEZONE).slice(0, 7);
    const plan = await this.iam.getDataScopePlan(
      auth.tenant.id,
      auth.currentUser.id,
      'hr_monthly_attendance',
    );
    if (query.employeeId) {
      await this.assertEmployeeVisible(auth, query.employeeId);
      await this.recomputeMonthlyAttendance(
        auth.tenant.id,
        query.employeeId,
        month,
        auth.currentUser.id,
      );
    }
    const conditions = [
      eq(records.tenantId, auth.tenant.id),
      eq(records.objectCode, 'hr_monthly_attendance'),
      isNull(records.deletedAt),
      sql`${records.data}->>'month' = ${month}`,
      plan.condition,
    ];
    if (query.employeeId) {
      conditions.push(sql`${records.data}->>'employee' = ${query.employeeId}`);
    }
    const rows = await this.db
      .select({ id: records.id, data: records.data, version: records.version, updatedAt: records.updatedAt })
      .from(records)
      .where(and(...conditions))
      .orderBy(desc(records.updatedAt))
      .limit(200);
    const employeeIds = rows.map((row) => text(asData(row.data).employee));
    const deptIds = rows.map((row) => text(asData(row.data).dept));
    const [userNames, deptNames] = await Promise.all([
      this.nameMap(auth.tenant.id, employeeIds),
      this.orgNameMap(auth.tenant.id, deptIds),
    ]);
    const items = rows.map((row) => {
      const data = asData(row.data);
      const employeeId = text(data.employee);
      const deptId = text(data.dept);
      return {
        id: row.id,
        employeeId,
        employeeName: userNames.get(employeeId) ?? employeeId,
        deptId: deptId || null,
        deptName: deptId ? deptNames.get(deptId) ?? deptId : null,
        month,
        plannedDays: asNumber(data.planned_days),
        attendedDays: asNumber(data.attended_days),
        lateCount: asNumber(data.late_count),
        earlyCount: asNumber(data.early_count),
        missedCount: asNumber(data.missed_count),
        exceptionCount: asNumber(data.exception_count),
        fieldCount: asNumber(data.field_count),
        leaveDays: asNumber(data.leave_days),
        overtimeHours: asNumber(data.overtime_hours),
        version: row.version,
        updatedAt: row.updatedAt.toISOString(),
      };
    });
    const totals = items.reduce(
      (acc, item) => ({
        plannedDays: acc.plannedDays + item.plannedDays,
        attendedDays: acc.attendedDays + item.attendedDays,
        lateCount: acc.lateCount + item.lateCount,
        earlyCount: acc.earlyCount + item.earlyCount,
        missedCount: acc.missedCount + item.missedCount,
        exceptionCount: acc.exceptionCount + item.exceptionCount,
        fieldCount: acc.fieldCount + item.fieldCount,
        leaveDays: round2(acc.leaveDays + item.leaveDays),
        overtimeHours: round2(acc.overtimeHours + item.overtimeHours),
      }),
      {
        plannedDays: 0,
        attendedDays: 0,
        lateCount: 0,
        earlyCount: 0,
        missedCount: 0,
        exceptionCount: 0,
        fieldCount: 0,
        leaveDays: 0,
        overtimeHours: 0,
      },
    );
    return {
      month,
      items,
      totals,
      scope: { unrestricted: plan.unrestricted, orgIds: plan.access.orgIds },
    };
  }

  // ---------------------------------------------------------------- leave balances / ledger

  async grantLeaveBalance(auth: AuthContext, input: HrLeaveGrantInput) {
    assertPermission(auth.currentUser, 'obj:hr_leave_balance:create');
    await this.getSettings(auth.tenant.id);
    const days = round2(input.days);
    if (days <= 0) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '发放天数必须大于 0', 422);
    }
    const year =
      input.year ?? Number(formatDateInTimeZone(new Date(), DEFAULT_TIMEZONE).slice(0, 4));
    const employee = await this.employeeInfo(auth.tenant.id, input.employeeId);
    if (!employee) throw new AppException(ERROR_CODES.NOT_FOUND, '员工不存在', 404);
    const leaveType = await this.requireRecordRow(auth.tenant.id, 'hr_leave_type', input.leaveTypeId);
    const leaveTypeData = asData(leaveType.data);
    const leaveTypeName = text(leaveTypeData.name) || '假期';
    const reason = input.reason?.trim() || '人事发放假期余额';
    const existingRows = await this.db
      .select()
      .from(records)
      .where(
        and(
          eq(records.tenantId, auth.tenant.id),
          eq(records.objectCode, 'hr_leave_balance'),
          isNull(records.deletedAt),
          sql`${records.data}->>'employee' = ${input.employeeId}`,
          sql`${records.data}->>'leave_type' = ${input.leaveTypeId}`,
          sql`${records.data}->>'year' = ${String(year)}`,
        ),
      )
      .limit(1);

    if (existingRows[0]) {
      const existing = existingRows[0];
      const existingData = asData(existing.data);
      const currentRemaining = round2(asNumber(existingData.remaining_days, 0));
      const currentUsed = round2(asNumber(existingData.used_days, 0));
      const currentTotal = round2(asNumber(existingData.total_days, currentRemaining + currentUsed));
      const newRemaining = round2(currentRemaining + days);
      const newTotal = round2(currentTotal + days);
      const nextData = {
        ...existingData,
        total_days: newTotal,
        remaining_days: newRemaining,
      };
      const result = await this.db.transaction(async (tx) => {
        const [updated] = await tx
          .update(records)
          .set({
            data: nextData,
            version: existing.version + 1,
            updatedBy: auth.currentUser.id,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(records.tenantId, auth.tenant.id),
              eq(records.id, existing.id),
              eq(records.version, existing.version),
              isNull(records.deletedAt),
            ),
          )
          .returning({ id: records.id, version: records.version });
        if (!updated) {
          throw new AppException(ERROR_CODES.META_VERSION_CONFLICT, '假期余额已被修改，请重试', 409);
        }
        const [ledger] = await tx
          .insert(hrLeaveLedger)
          .values({
            tenantId: auth.tenant.id,
            balanceId: existing.id,
            employeeId: input.employeeId,
            leaveTypeId: input.leaveTypeId,
            requestId: null,
            entryType: 'grant',
            changeDays: formatDays(days),
            balanceAfter: formatDays(newRemaining),
            reason,
            actorId: auth.currentUser.id,
            detailJson: { year, days, action: 'grant' },
          })
          .returning();
        return { updated, ledger };
      });
      await this.auditRecord(auth, 'hr.leave.grant', input.employeeId, {
        balanceId: existing.id,
        leaveTypeId: input.leaveTypeId,
        year,
        days,
        remainingDays: newRemaining,
      });
      return {
        duplicate: false,
        balance: {
          id: existing.id,
          employeeId: input.employeeId,
          leaveTypeId: input.leaveTypeId,
          leaveTypeName,
          year,
          totalDays: newTotal,
          usedDays: currentUsed,
          remainingDays: newRemaining,
          version: result.updated.version,
        },
        ledger: {
          id: result.ledger!.id,
          entryType: result.ledger!.entryType,
          changeDays: days,
          balanceAfter: newRemaining,
          reason,
          createdAt: result.ledger!.createdAt.toISOString(),
        },
      };
    }

    const view = await this.records.create(auth, 'hr_leave_balance', {
      submit: false,
      data: {
        title: `${employee.userName} · ${leaveTypeName} · ${year} 年度`,
        employee: input.employeeId,
        leave_type: input.leaveTypeId,
        leave_type_name: leaveTypeName,
        year,
        total_days: days,
        used_days: 0,
        remaining_days: days,
        status: 'active',
      },
    });
    await this.db
      .update(records)
      .set({
        ownerUserId: input.employeeId,
        ownerOrgId: employee.orgUnitId,
        updatedBy: auth.currentUser.id,
      })
      .where(and(eq(records.tenantId, auth.tenant.id), eq(records.id, view.id)));
    const [ledger] = await this.db
      .insert(hrLeaveLedger)
      .values({
        tenantId: auth.tenant.id,
        balanceId: view.id,
        employeeId: input.employeeId,
        leaveTypeId: input.leaveTypeId,
        requestId: null,
        entryType: 'grant',
        changeDays: formatDays(days),
        balanceAfter: formatDays(days),
        reason,
        actorId: auth.currentUser.id,
        detailJson: { year, days, action: 'grant' },
      })
      .returning();
    await this.auditRecord(auth, 'hr.leave.grant', input.employeeId, {
      balanceId: view.id,
      leaveTypeId: input.leaveTypeId,
      year,
      days,
      remainingDays: days,
    });
    return {
      duplicate: false,
      balance: {
        id: view.id,
        employeeId: input.employeeId,
        leaveTypeId: input.leaveTypeId,
        leaveTypeName,
        year,
        totalDays: days,
        usedDays: 0,
        remainingDays: days,
        version: 1,
      },
      ledger: {
        id: ledger!.id,
        entryType: ledger!.entryType,
        changeDays: days,
        balanceAfter: days,
        reason,
        createdAt: ledger!.createdAt.toISOString(),
      },
    };
  }

  async listLeaveBalances(auth: AuthContext, query: HrLeaveBalanceQueryInput) {
    assertPermission(auth.currentUser, 'obj:hr_leave_balance:read');
    const plan = await this.iam.getDataScopePlan(auth.tenant.id, auth.currentUser.id, 'hr_leave_balance');
    const conditions = [
      eq(records.tenantId, auth.tenant.id),
      eq(records.objectCode, 'hr_leave_balance'),
      isNull(records.deletedAt),
      plan.condition,
    ];
    if (query.employeeId) conditions.push(sql`${records.data}->>'employee' = ${query.employeeId}`);
    if (query.year) conditions.push(sql`${records.data}->>'year' = ${String(query.year)}`);
    const rows = await this.db
      .select({ id: records.id, data: records.data, version: records.version, updatedAt: records.updatedAt })
      .from(records)
      .where(and(...conditions))
      .orderBy(desc(records.updatedAt))
      .limit(200);
    const employeeIds = rows.map((row) => text(asData(row.data).employee));
    const names = await this.nameMap(auth.tenant.id, employeeIds);
    return {
      items: rows.map((row) => {
        const data = asData(row.data);
        const employeeId = text(data.employee);
        const leaveTypeId = text(data.leave_type);
        return {
          id: row.id,
          employeeId,
          employeeName: names.get(employeeId) ?? employeeId,
          leaveTypeId,
          leaveTypeName: text(data.leave_type_name) || leaveTypeId,
          year: asNumber(data.year),
          totalDays: asNumber(data.total_days),
          usedDays: asNumber(data.used_days),
          remainingDays: asNumber(data.remaining_days),
          status: text(data.status) || 'active',
          version: row.version,
          updatedAt: row.updatedAt.toISOString(),
        };
      }),
    };
  }

  async listLeaveLedger(auth: AuthContext, query: HrLedgerQueryInput) {
    assertPermission(auth.currentUser, 'obj:hr_leave_balance:read');
    await this.getSettings(auth.tenant.id);
    const plan = await this.iam.getDataScopePlan(auth.tenant.id, auth.currentUser.id, 'hr_leave_balance');
    const roles = plan.access.roleCodes ?? [];
    const canViewTeam = plan.unrestricted || roles.includes('hr_admin') || roles.includes('hr_supervisor');
    if (!canViewTeam && query.employeeId && query.employeeId !== auth.currentUser.id) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '无权查看他人假期流水', 403);
    }
    if (query.employeeId && query.employeeId !== auth.currentUser.id) {
      await this.assertEmployeeVisible(auth, query.employeeId);
    }
    if (query.balanceId) {
      const balanceRows = await this.db
        .select({ id: records.id })
        .from(records)
        .where(
          and(
            eq(records.tenantId, auth.tenant.id),
            eq(records.objectCode, 'hr_leave_balance'),
            eq(records.id, query.balanceId),
            isNull(records.deletedAt),
            plan.condition,
          ),
        )
        .limit(1);
      if (!balanceRows[0]) {
        throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '无权查看该假期余额流水', 403);
      }
    }
    const conditions = [eq(hrLeaveLedger.tenantId, auth.tenant.id)];
    if (query.balanceId) conditions.push(eq(hrLeaveLedger.balanceId, query.balanceId));
    if (query.employeeId) {
      conditions.push(eq(hrLeaveLedger.employeeId, query.employeeId));
    } else if (!canViewTeam) {
      conditions.push(eq(hrLeaveLedger.employeeId, auth.currentUser.id));
    }
    const rows = await this.db
      .select()
      .from(hrLeaveLedger)
      .where(and(...conditions))
      .orderBy(desc(hrLeaveLedger.createdAt))
      .limit(query.limit);
    const names = await this.nameMap(auth.tenant.id, [
      ...rows.map((row) => row.employeeId),
      ...rows.map((row) => row.actorId ?? ''),
    ]);
    return {
      items: rows.map((row) => ({
        id: row.id,
        balanceId: row.balanceId,
        employeeId: row.employeeId,
        employeeName: names.get(row.employeeId) ?? row.employeeId,
        leaveTypeId: row.leaveTypeId,
        requestId: row.requestId,
        entryType: row.entryType,
        changeDays: Number(row.changeDays),
        balanceAfter: Number(row.balanceAfter),
        reason: row.reason,
        actorId: row.actorId,
        actorName: row.actorId ? names.get(row.actorId) ?? row.actorId : null,
        detail: row.detailJson,
        createdAt: row.createdAt.toISOString(),
      })),
    };
  }

  // ---------------------------------------------------------------- approval callbacks

  private async handleLeaveApproved(auth: AuthContext, requestId: string) {
    const tenantId = auth.tenant.id;
    const row = await this.requireRecordRow(tenantId, 'hr_leave_request', requestId);
    const data = asData(row.data);
    const employeeId = typeof data.employee === 'string' ? data.employee : row.ownerUserId;
    const balanceId = typeof data.balance_id === 'string' ? data.balance_id : '';
    if (!UUID_PATTERN.test(balanceId)) {
      throw new AppException(ERROR_CODES.AUTO_ACTION_FAILED, '请假申请缺少有效的假期余额', 400);
    }
    const duration = round2(asNumber(data.duration_days, 0));
    if (duration <= 0) {
      throw new AppException(ERROR_CODES.AUTO_ACTION_FAILED, '请假申请缺少有效天数', 400);
    }
    const result = await this.db.transaction(async (tx) => {
      const existingLedger = await tx
        .select({ id: hrLeaveLedger.id })
        .from(hrLeaveLedger)
        .where(
          and(
            eq(hrLeaveLedger.tenantId, tenantId),
            eq(hrLeaveLedger.requestId, requestId),
            eq(hrLeaveLedger.entryType, 'deduct'),
          ),
        )
        .limit(1);
      if (existingLedger[0]) {
        return { duplicate: true, requestId };
      }
      const balanceRows = await tx
        .select()
        .from(records)
        .where(
          and(
            eq(records.tenantId, tenantId),
            eq(records.objectCode, 'hr_leave_balance'),
            eq(records.id, balanceId),
            isNull(records.deletedAt),
          ),
        )
        .limit(1);
      const balanceRow = balanceRows[0];
      if (!balanceRow) {
        throw new AppException(ERROR_CODES.NOT_FOUND, '假期余额记录不存在', 404);
      }
      const balanceData = asData(balanceRow.data);
      const currentRemaining = round2(asNumber(balanceData.remaining_days, 0));
      if (duration > currentRemaining) {
        throw new AppException(
          ERROR_CODES.HR_BALANCE_INSUFFICIENT,
          `假期余额不足：剩余 ${currentRemaining} 天，需扣减 ${duration} 天`,
          409,
          { remainingDays: currentRemaining, requestedDays: duration },
        );
      }
      const currentUsed = round2(asNumber(balanceData.used_days, 0));
      const nextRemaining = round2(currentRemaining - duration);
      const nextUsed = round2(currentUsed + duration);
      const nextBalanceData = {
        ...balanceData,
        remaining_days: nextRemaining,
        used_days: nextUsed,
      };
      const [updatedBalance] = await tx
        .update(records)
        .set({
          data: nextBalanceData,
          version: balanceRow.version + 1,
          updatedBy: auth.currentUser.id,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(records.tenantId, tenantId),
            eq(records.id, balanceId),
            eq(records.version, balanceRow.version),
            isNull(records.deletedAt),
          ),
        )
        .returning({ id: records.id, version: records.version });
      if (!updatedBalance) {
        throw new AppException(ERROR_CODES.META_VERSION_CONFLICT, '假期余额已被修改，请重试', 409);
      }
      const leaveTypeId = validUuid(data.leave_type, validUuid(balanceData.leave_type, balanceId));
      const [ledger] = await tx
        .insert(hrLeaveLedger)
        .values({
          tenantId,
          balanceId,
          employeeId,
          leaveTypeId,
          requestId,
          entryType: 'deduct',
          changeDays: formatDays(-duration),
          balanceAfter: formatDays(nextRemaining),
          reason: '请假审批通过扣减假期余额',
          actorId: auth.currentUser.id,
          detailJson: {
            leaveStart: data.start_date ?? null,
            leaveEnd: data.end_date ?? null,
            durationDays: duration,
          },
        })
        .returning();
      const [updatedRequest] = await tx
        .update(records)
        .set({
          data: { ...data, status: 'approved' },
          flowStatus: 'approved',
          version: row.version + 1,
          updatedBy: auth.currentUser.id,
          updatedAt: new Date(),
        })
        .where(and(eq(records.tenantId, tenantId), eq(records.id, requestId)))
        .returning({ id: records.id });
      if (!updatedRequest) {
        throw new AppException(ERROR_CODES.NOT_FOUND, '请假申请不存在', 404);
      }
      return {
        duplicate: false,
        requestId,
        balanceId,
        deductedDays: duration,
        remainingDays: nextRemaining,
        ledgerId: ledger!.id,
      };
    });
    const startDate = text(data.start_date);
    const endDate = text(data.end_date) || startDate;
    for (const month of monthsForRange(startDate, endDate)) {
      await this.recomputeMonthlyAttendance(tenantId, employeeId, month, auth.currentUser.id);
    }
    return result as unknown as Record<string, unknown>;
  }

  private async handleOvertimeApproved(auth: AuthContext, requestId: string) {
    const tenantId = auth.tenant.id;
    const row = await this.requireRecordRow(tenantId, 'hr_overtime_request', requestId);
    const data = asData(row.data);
    const employeeId = typeof data.employee === 'string' ? data.employee : row.ownerUserId;
    if (data.status !== 'approved') {
      await this.db
        .update(records)
        .set({
          data: { ...data, status: 'approved' },
          flowStatus: 'approved',
          version: row.version + 1,
          updatedBy: auth.currentUser.id,
          updatedAt: new Date(),
        })
        .where(and(eq(records.tenantId, tenantId), eq(records.id, requestId)));
    }
    const month = text(data.overtime_date).slice(0, 7);
    const monthly = month
      ? await this.recomputeMonthlyAttendance(tenantId, employeeId, month, auth.currentUser.id)
      : null;
    return { requestId, employeeId, overtimeDate: data.overtime_date ?? null, monthly };
  }

  private async handleMakeupApproved(auth: AuthContext, requestId: string) {
    const tenantId = auth.tenant.id;
    const row = await this.requireRecordRow(tenantId, 'hr_makeup_request', requestId);
    const data = asData(row.data);
    const employeeId = typeof data.employee === 'string' ? data.employee : row.ownerUserId;
    const existing = await this.db
      .select({ id: records.id })
      .from(records)
      .where(
        and(
          eq(records.tenantId, tenantId),
          eq(records.objectCode, 'hr_attendance_record'),
          isNull(records.deletedAt),
          sql`${records.data}->>'source_request_id' = ${requestId}`,
        ),
      )
      .limit(1);
    let attendanceId = existing[0]?.id ?? null;
    if (!attendanceId) {
      const employee = await this.employeeInfo(tenantId, employeeId);
      const view = await this.records.create(auth, 'hr_attendance_record', {
        submit: false,
        data: {
          title: `${text(data.work_date)} 补卡 ${data.punch_type === 'clock_in' ? '上班' : '下班'}`,
          employee: employeeId,
          dept: employee?.orgUnitId ?? null,
          attendance_group: data.attendance_group,
          work_date: data.work_date,
          punch_type: data.punch_type,
          punch_at: data.punch_at,
          location_status: 'makeup',
          result: 'normal',
          is_field: false,
          exception_reason: '补卡审批通过',
          source: 'makeup',
          source_request_id: requestId,
          ...(data.reason ? { remark: data.reason } : {}),
        },
      });
      attendanceId = view.id;
      await this.db
        .update(records)
        .set({
          ownerUserId: employeeId,
          ownerOrgId: employee?.orgUnitId ?? null,
          updatedBy: auth.currentUser.id,
        })
        .where(and(eq(records.tenantId, tenantId), eq(records.id, view.id)));
    }
    if (data.status !== 'approved') {
      await this.db
        .update(records)
        .set({
          data: { ...data, status: 'approved' },
          flowStatus: 'approved',
          version: row.version + 1,
          updatedBy: auth.currentUser.id,
          updatedAt: new Date(),
        })
        .where(and(eq(records.tenantId, tenantId), eq(records.id, requestId)));
    }
    const month = text(data.work_date).slice(0, 7);
    const monthly = month
      ? await this.recomputeMonthlyAttendance(tenantId, employeeId, month, auth.currentUser.id)
      : null;
    return { requestId, employeeId, attendanceRecordId: attendanceId, monthly };
  }

  // ---------------------------------------------------------------- performance

  async publishPlan(auth: AuthContext, planId: string) {
    assertPermission(auth.currentUser, 'obj:hr_perf_plan:update');
    await this.getSettings(auth.tenant.id);
    const tenantId = auth.tenant.id;
    const plan = await this.requireRecordRow(tenantId, 'hr_perf_plan', planId);
    const planData = asData(plan.data);
    if (text(planData.status) === 'published') {
      throw new AppException(ERROR_CODES.HR_EVALUATION_STATE_INVALID, '考核计划已发布', 409);
    }
    const period = text(planData.period).trim();
    if (!/^\d{4}-\d{2}$/.test(period)) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '考核计划周期格式必须为 YYYY-MM', 422);
    }
    const scopeDeptId = text(planData.scope_dept);
    if (!UUID_PATTERN.test(scopeDeptId)) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '考核计划缺少适用范围部门', 422);
    }
    const scopeOrgRows = await this.db
      .select({ id: orgUnits.id, name: orgUnits.name, path: orgUnits.path })
      .from(orgUnits)
      .where(and(eq(orgUnits.tenantId, tenantId), eq(orgUnits.id, scopeDeptId)))
      .limit(1);
    const scopeOrg = scopeOrgRows[0];
    if (!scopeOrg) throw new AppException(ERROR_CODES.NOT_FOUND, '适用范围部门不存在', 404);

    let metricName = text(planData.metric_name).trim();
    const metricId = text(planData.metric_id);
    if (UUID_PATTERN.test(metricId)) {
      const metric = await this.getRecordRow(tenantId, 'hr_perf_metric', metricId);
      if (metric) metricName = text(asData(metric.data).name) || metricName;
    }
    if (!metricName) metricName = '综合绩效';

    const employmentRows = await this.db
      .select({
        userId: employments.userId,
        orgUnitId: employments.orgUnitId,
        managerId: employments.managerId,
        isPrimary: employments.isPrimary,
        userName: users.name,
        orgLeaderId: orgUnits.leaderId,
      })
      .from(employments)
      .innerJoin(users, and(eq(employments.userId, users.id), eq(users.tenantId, tenantId)))
      .innerJoin(orgUnits, and(eq(employments.orgUnitId, orgUnits.id), eq(orgUnits.tenantId, tenantId)))
      .where(
        and(
          eq(employments.tenantId, tenantId),
          isNull(employments.endAt),
          eq(users.status, 'active'),
          sql`${orgUnits.path} <@ ${scopeOrg.path}::ltree`,
        ),
      )
      .orderBy(desc(employments.isPrimary), asc(users.name));
    const employees = new Map<string, (typeof employmentRows)[number]>();
    for (const row of employmentRows) {
      if (!employees.has(row.userId)) employees.set(row.userId, row);
    }

    const evaluations: Array<{
      id: string;
      employeeId: string;
      evaluatorId: string;
      deptId: string;
    }> = [];
    for (const employee of employees.values()) {
      const existing = await this.db
        .select({ id: records.id })
        .from(records)
        .where(
          and(
            eq(records.tenantId, tenantId),
            eq(records.objectCode, 'hr_perf_evaluation'),
            isNull(records.deletedAt),
            sql`${records.data}->>'plan_id' = ${planId}`,
            sql`${records.data}->>'employee' = ${employee.userId}`,
          ),
        )
        .limit(1);
      if (existing[0]) continue;
      let evaluatorId = employee.managerId ?? employee.orgLeaderId ?? auth.currentUser.id;
      if (evaluatorId === employee.userId) {
        evaluatorId = employee.orgLeaderId && employee.orgLeaderId !== employee.userId
          ? employee.orgLeaderId
          : auth.currentUser.id;
      }
      const baseSalary = asNumber(planData.default_base_salary, NaN);
      const bonusAmount = asNumber(planData.default_bonus_amount, NaN);
      const view = await this.records.create(auth, 'hr_perf_evaluation', {
        submit: false,
        data: {
          title: `${period} 绩效考核 · ${employee.userName}`,
          plan_id: planId,
          employee: employee.userId,
          evaluator: evaluatorId,
          dept: employee.orgUnitId,
          period,
          metric_name: metricName,
          ...(Number.isFinite(baseSalary) ? { base_salary: baseSalary } : {}),
          ...(Number.isFinite(bonusAmount) ? { bonus_amount: bonusAmount } : {}),
          status: 'pending',
        },
      });
      await this.db
        .update(records)
        .set({
          ownerUserId: employee.userId,
          ownerOrgId: employee.orgUnitId,
          updatedBy: auth.currentUser.id,
        })
        .where(and(eq(records.tenantId, tenantId), eq(records.id, view.id)));
      evaluations.push({
        id: view.id,
        employeeId: employee.userId,
        evaluatorId,
        deptId: employee.orgUnitId,
      });
    }

    const today = formatDateInTimeZone(new Date(), DEFAULT_TIMEZONE);
    await this.updateRecordData(
      tenantId,
      'hr_perf_plan',
      planId,
      plan.version,
      { ...planData, status: 'published', publish_date: today },
      auth.currentUser.id,
    );
    await this.auditRecord(auth, 'hr.performance.publish', planId, {
      period,
      scopeDeptId,
      createdCount: evaluations.length,
    });
    return {
      planId,
      status: 'published',
      period,
      scopeDeptId,
      createdCount: evaluations.length,
      evaluations,
    };
  }

  async getEvaluationDetail(auth: AuthContext, id: string) {
    return this.records.getDetail(auth, 'hr_perf_evaluation', id);
  }

  async selfReview(auth: AuthContext, id: string, input: HrSelfReviewInput) {
    assertPermission(auth.currentUser, 'obj:hr_perf_evaluation:read');
    const tenantId = auth.tenant.id;
    const row = await this.requireRecordRow(tenantId, 'hr_perf_evaluation', id);
    const data = asData(row.data);
    if (data.employee !== auth.currentUser.id) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '仅被考核人本人可提交自评', 403);
    }
    if (text(data.status) !== 'pending') {
      throw new AppException(
        ERROR_CODES.HR_EVALUATION_STATE_INVALID,
        `当前考核单状态为 ${text(data.status) || 'unknown'}，无法提交自评`,
        409,
      );
    }
    const selfScore = round2(input.selfScore);
    const now = new Date();
    await this.updateRecordData(
      tenantId,
      'hr_perf_evaluation',
      id,
      row.version,
      {
        ...data,
        self_score: selfScore,
        self_comment: input.selfComment ?? null,
        self_submitted_at: now.toISOString(),
        status: 'self_submitted',
      },
      auth.currentUser.id,
    );
    await this.auditRecord(auth, 'hr.performance.self_review', id, { selfScore });
    return this.records.getDetail(auth, 'hr_perf_evaluation', id);
  }

  async managerReview(auth: AuthContext, id: string, input: HrManagerReviewInput) {
    assertPermission(auth.currentUser, 'obj:hr_perf_evaluation:read');
    const tenantId = auth.tenant.id;
    const row = await this.requireRecordRow(tenantId, 'hr_perf_evaluation', id);
    const data = asData(row.data);
    if (data.evaluator !== auth.currentUser.id) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '仅考评人可提交终评', 403);
    }
    if (text(data.status) !== 'self_submitted') {
      throw new AppException(
        ERROR_CODES.HR_EVALUATION_STATE_INVALID,
        `当前考核单状态为 ${text(data.status) || 'unknown'}，无法提交终评`,
        409,
      );
    }
    const managerScore = round2(input.managerScore);
    const finalGrade = gradeFor(managerScore);
    const now = new Date();
    await this.updateRecordData(
      tenantId,
      'hr_perf_evaluation',
      id,
      row.version,
      {
        ...data,
        manager_score: managerScore,
        manager_comment: input.managerComment ?? null,
        manager_reviewed_at: now.toISOString(),
        final_score: managerScore,
        final_grade: finalGrade,
        status: 'manager_reviewed',
      },
      auth.currentUser.id,
    );
    await this.auditRecord(auth, 'hr.performance.manager_review', id, {
      managerScore,
      finalGrade,
    });
    return this.records.getDetail(auth, 'hr_perf_evaluation', id);
  }

  async appealEvaluation(auth: AuthContext, id: string, input: HrAppealInput) {
    assertPermission(auth.currentUser, 'obj:hr_perf_evaluation:read');
    const tenantId = auth.tenant.id;
    const row = await this.requireRecordRow(tenantId, 'hr_perf_evaluation', id);
    const data = asData(row.data);
    if (data.employee !== auth.currentUser.id) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '仅被考核人本人可发起申诉', 403);
    }
    if (text(data.status) !== 'manager_reviewed') {
      throw new AppException(
        ERROR_CODES.HR_EVALUATION_STATE_INVALID,
        `当前考核单状态为 ${text(data.status) || 'unknown'}，无法发起申诉`,
        409,
      );
    }
    const now = new Date();
    await this.updateRecordData(
      tenantId,
      'hr_perf_evaluation',
      id,
      row.version,
      {
        ...data,
        status: 'appealed',
        appeal_reason: input.reason,
        appealed_at: now.toISOString(),
      },
      auth.currentUser.id,
    );
    await this.auditRecord(auth, 'hr.performance.appeal', id, { reason: input.reason });
    return this.records.getDetail(auth, 'hr_perf_evaluation', id);
  }

  async resolveAppeal(auth: AuthContext, id: string, input: HrResolveAppealInput) {
    assertPermission(auth.currentUser, 'obj:hr_perf_evaluation:read');
    const tenantId = auth.tenant.id;
    const row = await this.requireRecordRow(tenantId, 'hr_perf_evaluation', id);
    const data = asData(row.data);
    const roles = await this.currentRoleCodes(tenantId, auth.currentUser.id, 'hr_perf_evaluation');
    const canResolve =
      data.evaluator === auth.currentUser.id ||
      auth.currentUser.isConfigAdmin ||
      roles.includes('hr_admin') ||
      roles.includes('super_admin');
    if (!canResolve) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '仅考评人或人事可处理申诉', 403);
    }
    if (text(data.status) !== 'appealed') {
      throw new AppException(
        ERROR_CODES.HR_EVALUATION_STATE_INVALID,
        `当前考核单状态为 ${text(data.status) || 'unknown'}，无法处理申诉`,
        409,
      );
    }
    const now = new Date();
    const nextData: Record<string, unknown> = {
      ...data,
      appeal_resolution: input.resolution,
      status: 'archived',
      archived_at: now.toISOString(),
    };
    if (input.finalScore !== undefined) {
      const finalScore = round2(input.finalScore);
      nextData.manager_score = finalScore;
      nextData.final_score = finalScore;
      nextData.final_grade = gradeFor(finalScore);
    }
    await this.updateRecordData(
      tenantId,
      'hr_perf_evaluation',
      id,
      row.version,
      nextData,
      auth.currentUser.id,
    );
    await this.auditRecord(auth, 'hr.performance.resolve_appeal', id, {
      resolution: input.resolution,
      ...(input.finalScore !== undefined ? { finalScore: round2(input.finalScore) } : {}),
    });
    return this.records.getDetail(auth, 'hr_perf_evaluation', id);
  }

  async archiveEvaluation(auth: AuthContext, id: string) {
    assertPermission(auth.currentUser, 'obj:hr_perf_evaluation:read');
    const tenantId = auth.tenant.id;
    const row = await this.requireRecordRow(tenantId, 'hr_perf_evaluation', id);
    const data = asData(row.data);
    const roles = await this.currentRoleCodes(tenantId, auth.currentUser.id, 'hr_perf_evaluation');
    const canArchive =
      data.evaluator === auth.currentUser.id ||
      auth.currentUser.isConfigAdmin ||
      roles.includes('hr_admin') ||
      roles.includes('super_admin');
    if (!canArchive) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '仅考评人或人事可归档考核单', 403);
    }
    if (text(data.status) !== 'manager_reviewed') {
      throw new AppException(
        ERROR_CODES.HR_EVALUATION_STATE_INVALID,
        `当前考核单状态为 ${text(data.status) || 'unknown'}，无法归档`,
        409,
      );
    }
    const now = new Date();
    await this.updateRecordData(
      tenantId,
      'hr_perf_evaluation',
      id,
      row.version,
      { ...data, status: 'archived', archived_at: now.toISOString() },
      auth.currentUser.id,
    );
    await this.auditRecord(auth, 'hr.performance.archive', id, { period: data.period ?? null });
    return this.records.getDetail(auth, 'hr_perf_evaluation', id);
  }

  async performanceDistribution(
    auth: AuthContext,
    query: { planId?: string; deptId?: string } = {},
  ) {
    const settings = await this.getSettings(auth.tenant.id);
    if (!settings.performanceDistributionEnabled) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '部门绩效分布统计未启用', 409);
    }
    assertPermission(auth.currentUser, 'obj:hr_perf_evaluation:read');
    const plan = await this.iam.getDataScopePlan(auth.tenant.id, auth.currentUser.id, 'hr_perf_evaluation');
    const roles = plan.access.roleCodes ?? [];
    if (
      !plan.unrestricted &&
      !roles.includes('super_admin') &&
      !roles.includes('hr_admin') &&
      !roles.includes('hr_supervisor') &&
      !roles.includes('gm')
    ) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '仅主管或人事可查看部门绩效分布', 403);
    }
    const conditions = [
      eq(records.tenantId, auth.tenant.id),
      eq(records.objectCode, 'hr_perf_evaluation'),
      isNull(records.deletedAt),
      sql`${records.data}->>'status' = 'archived'`,
      plan.condition,
    ];
    if (query.planId) conditions.push(sql`${records.data}->>'plan_id' = ${query.planId}`);
    if (query.deptId) conditions.push(sql`${records.data}->>'dept' = ${query.deptId}`);
    const rows = await this.db
      .select({ data: records.data })
      .from(records)
      .where(and(...conditions));
    const byDept = new Map<
      string,
      { total: number; sumScore: number; grades: Record<string, number> }
    >();
    const overallGrades: Record<string, number> = { A: 0, B: 0, C: 0, D: 0 };
    let overallTotal = 0;
    let overallScore = 0;
    for (const row of rows) {
      const data = asData(row.data);
      const deptId = text(data.dept) || 'unknown';
      const score = asNumber(data.final_score, asNumber(data.manager_score, 0));
      const grade = text(data.final_grade) || gradeFor(score);
      const bucket = byDept.get(deptId) ?? { total: 0, sumScore: 0, grades: { A: 0, B: 0, C: 0, D: 0 } };
      bucket.total += 1;
      bucket.sumScore += score;
      bucket.grades[grade] = (bucket.grades[grade] ?? 0) + 1;
      byDept.set(deptId, bucket);
      overallTotal += 1;
      overallScore += score;
      overallGrades[grade] = (overallGrades[grade] ?? 0) + 1;
    }
    const deptNames = await this.orgNameMap(auth.tenant.id, [...byDept.keys()]);
    const departments = [...byDept.entries()]
      .map(([deptId, bucket]) => ({
        deptId,
        deptName: deptNames.get(deptId) ?? (deptId === 'unknown' ? '未分配部门' : deptId),
        total: bucket.total,
        averageScore: bucket.total > 0 ? round2(bucket.sumScore / bucket.total) : 0,
        grades: bucket.grades,
      }))
      .sort((left, right) => left.deptName.localeCompare(right.deptName, 'zh-CN'));
    return {
      planId: query.planId ?? null,
      deptId: query.deptId ?? null,
      total: overallTotal,
      averageScore: overallTotal > 0 ? round2(overallScore / overallTotal) : 0,
      grades: overallGrades,
      departments,
      scope: { unrestricted: plan.unrestricted, orgIds: plan.access.orgIds },
    };
  }

  // ---------------------------------------------------------------- summary / automation dispatcher

  async summary(auth: AuthContext) {
    assertPermission(auth.currentUser, 'obj:hr_attendance_group:read');
    const settings = await this.getSettings(auth.tenant.id);
    const countRows = await this.db
      .select({ objectCode: records.objectCode, total: count() })
      .from(records)
      .where(
        and(
          eq(records.tenantId, auth.tenant.id),
          inArray(records.objectCode, [...HR_OBJECTS]),
          isNull(records.deletedAt),
        ),
      )
      .groupBy(records.objectCode);
    const counts: Record<string, number> = {};
    for (const code of HR_OBJECTS) counts[code] = 0;
    for (const row of countRows) counts[row.objectCode] = Number(row.total);
    const ledgerRows = await this.db
      .select({ total: count() })
      .from(hrLeaveLedger)
      .where(eq(hrLeaveLedger.tenantId, auth.tenant.id));
    return {
      enabled: true,
      settings,
      counts,
      ledgerEntries: Number(ledgerRows[0]?.total ?? 0),
    };
  }

  private actionString(input: Record<string, unknown>, key: string): string {
    const value = input[key];
    if (typeof value !== 'string' || !value.trim()) {
      throw new AppException(ERROR_CODES.AUTO_ACTION_FAILED, `HR 插件动作缺少参数：${key}`, 400);
    }
    return value.trim();
  }

  async executeAction(
    auth: AuthContext,
    actionCode: string,
    input: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    await this.getSettings(auth.tenant.id);
    if (actionCode === 'hr.leave.on_approved') {
      return this.handleLeaveApproved(auth, this.actionString(input, 'requestId'));
    }
    if (actionCode === 'hr.overtime.on_approved') {
      return (await this.handleOvertimeApproved(
        auth,
        this.actionString(input, 'requestId'),
      )) as unknown as Record<string, unknown>;
    }
    if (actionCode === 'hr.makeup.on_approved') {
      return (await this.handleMakeupApproved(
        auth,
        this.actionString(input, 'requestId'),
      )) as unknown as Record<string, unknown>;
    }
    if (actionCode === 'hr.attendance.monthly.recalculate') {
      const result = await this.recomputeMonthlyAttendance(
        auth.tenant.id,
        this.actionString(input, 'employeeId'),
        this.actionString(input, 'month'),
        auth.currentUser.id,
      );
      return result as unknown as Record<string, unknown>;
    }
    if (actionCode === 'hr.performance.distribution') {
      const planId = typeof input.planId === 'string' ? input.planId : undefined;
      const deptId = typeof input.deptId === 'string' ? input.deptId : undefined;
      return (await this.performanceDistribution(auth, {
        ...(planId ? { planId } : {}),
        ...(deptId ? { deptId } : {}),
      })) as unknown as Record<string, unknown>;
    }
    throw new AppException(ERROR_CODES.AUTO_ACTION_FAILED, `插件动作不存在：${actionCode}`, 400);
  }

  private async auditRecord(
    auth: AuthContext,
    action: string,
    targetId: string,
    detail: Record<string, unknown>,
  ) {
    try {
      await this.audit.record({
        tenantId: auth.tenant.id,
        userId: auth.currentUser.id,
        channel: auth.via,
        action,
        targetType: 'hr_record',
        targetId,
        detail,
        result: 'ok',
        ip: auth.session.ip,
      });
    } catch (error) {
      this.logger.warn(`HR 审计写入失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }
}