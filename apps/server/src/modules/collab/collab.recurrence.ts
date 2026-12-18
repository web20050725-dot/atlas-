import { AppException, ERROR_CODES } from '@atlas/shared-types';

const DAY_ORDER = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const;
type DayCode = (typeof DAY_ORDER)[number];
type Frequency = 'DAILY' | 'WEEKLY' | 'MONTHLY';

 export interface RecurrenceRule {
  freq: Frequency;
  interval: number;
  count: number | null;
  until: Date | null;
  byDay: number[];
}

export interface ScheduleOccurrence {
  start: Date;
  end: Date;
}

export interface RecurrenceSource {
  startAt: Date;
  endAt: Date;
  recurrenceRule: string | null;
}

function parseUntil(raw: string): Date {
  const trimmed = raw.trim().toUpperCase();
  if (/^\d{8}$/.test(trimmed)) {
    const year = Number(trimmed.slice(0, 4));
    const month = Number(trimmed.slice(4, 6));
    const day = Number(trimmed.slice(6, 8));
    const date = new Date(Date.UTC(year, month - 1, day, 23, 59, 59, 999));
    if (Number.isNaN(date.getTime())) throw new Error('UNTIL 不合法');
    return date;
  }
  if (/^\d{8}T\d{6}Z$/.test(trimmed)) {
    const year = Number(trimmed.slice(0, 4));
    const month = Number(trimmed.slice(4, 6));
    const day = Number(trimmed.slice(6, 8));
    const hour = Number(trimmed.slice(9, 11));
    const minute = Number(trimmed.slice(11, 13));
    const second = Number(trimmed.slice(13, 15));
    const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
    if (Number.isNaN(date.getTime())) throw new Error('UNTIL 不合法');
    return date;
  }
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) throw new Error('UNTIL 不合法');
  return parsed;
}

/** 解析轻量 RRULE：FREQ=DAILY|WEEKLY|MONTHLY;INTERVAL=n;COUNT=n;BYDAY=MO,TU;UNTIL=... */
export function parseRecurrenceRule(rule: string | null | undefined): RecurrenceRule | null {
  if (!rule) return null;
  const text = rule.trim();
  if (!text || text.toLowerCase() === 'none') return null;
  const parts = text
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean);
  let freq: Frequency | null = null;
  let interval = 1;
  let count: number | null = null;
  let until: Date | null = null;
  let byDay: number[] = [];
  for (const part of parts) {
    const [rawKey, ...rest] = part.split('=');
    const key = (rawKey ?? '').trim().toUpperCase();
    const value = rest.join('=').trim();
    if (key === 'FREQ') {
      if (value !== 'DAILY' && value !== 'WEEKLY' && value !== 'MONTHLY') {
        throw new Error('FREQ 仅支持 DAILY/WEEKLY/MONTHLY');
      }
      freq = value;
    } else if (key === 'INTERVAL') {
      interval = Number(value);
      if (!Number.isInteger(interval) || interval < 1 || interval > 100) {
        throw new Error('INTERVAL 不合法');
      }
    } else if (key === 'COUNT') {
      count = Number(value);
      if (!Number.isInteger(count) || count < 1 || count > 1000) {
        throw new Error('COUNT 不合法');
      }
    } else if (key === 'UNTIL') {
      until = parseUntil(value);
    } else if (key === 'BYDAY') {
      const days = value.split(',').map((item) => item.trim().toUpperCase());
      byDay = [];
      for (const day of days) {
        const index = DAY_ORDER.indexOf(day as DayCode);
        if (index < 0) throw new Error('BYDAY 不合法');
        if (!byDay.includes(index)) byDay.push(index);
      }
      if (byDay.length === 0) throw new Error('BYDAY 不合法');
    } else {
      // 忽略未知扩展键，保持向前兼容；但核心 FREQ 必须存在。
    }
  }
  if (!freq) throw new Error('缺少 FREQ');
  return { freq, interval, count, until, byDay };
}

export function validateRecurrenceRule(rule: string | null | undefined): string | null {
  if (!rule) return null;
  const text = rule.trim();
  if (!text) return null;
  try {
    parseRecurrenceRule(text);
    return text;
  } catch (error) {
    throw new AppException(
      ERROR_CODES.VALIDATION_FAILED,
      `重复规则不合法：${error instanceof Error ? error.message : '格式错误'}`,
      400,
    );
  }
}

function startOfUtcWeek(date: Date): Date {
  const day = date.getUTCDay(); // 0=Sun..6=Sat
  const offset = (day + 6) % 7; // 距离周一的天数
  return new Date(
    Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth(),
      date.getUTCDate() - offset,
      date.getUTCHours(),
      date.getUTCMinutes(),
      date.getUTCSeconds(),
      date.getUTCMilliseconds(),
    ),
  );
}

/** 展开日程在查询区间内的实例；无重复规则时仅返回单个实例。 */
export function expandScheduleOccurrences(
  schedule: RecurrenceSource,
  rangeStart: Date,
  rangeEnd: Date,
  limit = 500,
): ScheduleOccurrence[] {
  const baseStart = schedule.startAt;
  const duration = Math.max(0, schedule.endAt.getTime() - baseStart.getTime());
  if (rangeEnd.getTime() <= rangeStart.getTime() || limit <= 0) return [];
  if (baseStart.getTime() >= rangeEnd.getTime()) return [];

  const rule = parseRecurrenceRule(schedule.recurrenceRule);
  if (!rule) {
    if (baseStart.getTime() < rangeEnd.getTime() && baseStart.getTime() + duration > rangeStart.getTime()) {
      return [{ start: baseStart, end: new Date(baseStart.getTime() + duration) }];
    }
    return [];
  }

  const occurrences: ScheduleOccurrence[] = [];
  const countLimit = Math.min(rule.count ?? Number.POSITIVE_INFINITY, 10000);
  let generated = 0;

  const pushIfInRange = (candidate: Date): boolean => {
    if (generated >= countLimit) return false;
    if (rule.until && candidate.getTime() > rule.until.getTime()) return false;
    if (candidate.getTime() < baseStart.getTime()) return true;
    generated += 1;
    const end = new Date(candidate.getTime() + duration);
    if (candidate.getTime() < rangeEnd.getTime() && end.getTime() > rangeStart.getTime()) {
      occurrences.push({ start: candidate, end });
    }
    return true;
  };

  const baseTimeMs = Date.UTC(
    1970,
    0,
    1,
    baseStart.getUTCHours(),
    baseStart.getUTCMinutes(),
    baseStart.getUTCSeconds(),
    baseStart.getUTCMilliseconds(),
  );

  if (rule.freq === 'DAILY') {
    for (let index = 0; index < 100000 && occurrences.length < limit; index += 1) {
      const candidate = new Date(baseStart.getTime() + index * rule.interval * 86_400_000);
      if (candidate.getTime() > rangeEnd.getTime() && generated > 0) break;
      if (!pushIfInRange(candidate)) break;
      if (candidate.getTime() > rangeEnd.getTime() && index === 0) break;
      if (candidate.getTime() > rangeEnd.getTime() + duration) break;
    }
  } else if (rule.freq === 'WEEKLY') {
    const baseDayIndex = (baseStart.getUTCDay() + 6) % 7; // 0=Mon
    const days = rule.byDay.length > 0 ? [...rule.byDay].sort((a, b) => a - b) : [baseDayIndex];
    const weekStart = startOfUtcWeek(baseStart);
    for (let weekIndex = 0; weekIndex < 20000 && occurrences.length < limit; weekIndex += 1) {
      const weekBase = weekStart.getTime() + weekIndex * rule.interval * 7 * 86_400_000;
      let weekBeyondRange = false;
      for (const dayIndex of days) {
        const candidate = new Date(weekBase + dayIndex * 86_400_000);
        if (candidate.getTime() > rangeEnd.getTime() + duration) {
          weekBeyondRange = true;
          break;
        }
        if (!pushIfInRange(candidate)) {
          return occurrences;
        }
        if (generated >= countLimit) return occurrences;
      }
      if (weekBeyondRange && weekIndex > 0) break;
      if (generated >= countLimit) break;
    }
  } else {
    const baseDay = baseStart.getUTCDate();
    for (let monthIndex = 0; monthIndex < 12000 && occurrences.length < limit; monthIndex += 1) {
      const targetMonth = baseStart.getUTCMonth() + monthIndex * rule.interval;
      const year = baseStart.getUTCFullYear() + Math.floor(targetMonth / 12);
      const month = ((targetMonth % 12) + 12) % 12;
      const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
      const day = Math.min(baseDay, lastDay);
      const candidate = new Date(Date.UTC(year, month, day) + baseTimeMs);
      if (candidate.getTime() > rangeEnd.getTime() + duration) break;
      if (!pushIfInRange(candidate)) break;
      if (generated >= countLimit) break;
    }
  }

  return occurrences.slice(0, limit);
}

/** 校验某个开始时间是否是日程（含重复规则）的真实实例起点。 */
export function isOccurrenceStart(schedule: RecurrenceSource, occurrenceStart: Date): boolean {
  if (Number.isNaN(occurrenceStart.getTime())) return false;
  const occurrences = expandScheduleOccurrences(
    schedule,
    new Date(occurrenceStart.getTime() - 1000),
    new Date(occurrenceStart.getTime() + 1000),
  );
  return occurrences.some((item) => item.start.getTime() === occurrenceStart.getTime());
}