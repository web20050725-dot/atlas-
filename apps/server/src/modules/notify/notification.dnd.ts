import type { NotificationCategory, NotificationPreference } from './notification.types';

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

const DND_DELIVERY_HOUR = 8;
const DND_DELIVERY_MINUTE = 30;

function zonedParts(date: Date, timeZone: string): ZonedParts {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const values: Record<string, string> = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== 'literal') values[part.type] = part.value;
  }
  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
    hour: Number(values.hour),
    minute: Number(values.minute),
  };
}

function wallClockUtc(parts: ZonedParts): number {
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
}

/** 将租户时区的墙面时间转换为 UTC Date；不依赖系统时区。 */
export function zonedTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): Date {
  const target = Date.UTC(year, month - 1, day, hour, minute);
  let timestamp = target;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const parts = zonedParts(new Date(timestamp), timeZone);
    const delta = target - wallClockUtc(parts);
    if (delta === 0) break;
    timestamp += delta;
  }
  return new Date(timestamp);
}

function parseTime(value: string): { hour: number; minute: number } {
  const [hourText = '0', minuteText = '0'] = value.split(':');
  return { hour: Number(hourText), minute: Number(minuteText) };
}

function minutesOfDay(hour: number, minute: number): number {
  return hour * 60 + minute;
}

export function isWithinDnd(
  now: Date,
  preference: NotificationPreference,
  timeZone: string,
): boolean {
  if (!preference.dndEnabled) return false;
  const start = parseTime(preference.dndStart);
  const end = parseTime(preference.dndEnd);
  const startMinute = minutesOfDay(start.hour, start.minute);
  const endMinute = minutesOfDay(end.hour, end.minute);
  if (startMinute === endMinute) return false;

  const parts = zonedParts(now, timeZone);
  const current = minutesOfDay(parts.hour, parts.minute);
  if (startMinute < endMinute) {
    return current >= startMinute && current < endMinute;
  }
  return current >= startMinute || current < endMinute;
}

/**
 * 计算免打扰结束后首个可投递时间：默认次日 08:30；若结束时间晚于 08:30，
 * 则顺延到结束时间，避免配置 22:00–09:00 时仍被 08:30 唤醒。
 */
export function nextDndDeliveryAt(
  now: Date,
  preference: NotificationPreference,
  timeZone: string,
): Date {
  const parts = zonedParts(now, timeZone);
  const end = parseTime(preference.dndEnd);
  const targetMinute = Math.max(
    minutesOfDay(DND_DELIVERY_HOUR, DND_DELIVERY_MINUTE),
    minutesOfDay(end.hour, end.minute),
  );
  const targetHour = Math.floor(targetMinute / 60);
  const targetMin = targetMinute % 60;

  const currentMinute = minutesOfDay(parts.hour, parts.minute);
  let year = parts.year;
  let month = parts.month;
  let day = parts.day;
  if (currentMinute >= targetMinute) {
    const nextDay = new Date(Date.UTC(year, month - 1, day + 1));
    year = nextDay.getUTCFullYear();
    month = nextDay.getUTCMonth() + 1;
    day = nextDay.getUTCDate();
  }
  return zonedTimeToUtc(year, month, day, targetHour, targetMin, timeZone);
}

export function shouldDelayForDnd(
  category: NotificationCategory,
  urgent: boolean,
  now: Date,
  preference: NotificationPreference,
  timeZone: string,
): boolean {
  if (urgent) return false;
  if (category !== 'guide' && category !== 'record') return false;
  return isWithinDnd(now, preference, timeZone);
}

/** 通知连续 24 小时的本地自然日起点，用于 guide 每日最多一次。 */
export function startOfLocalDay(now: Date, timeZone: string): Date {
  const parts = zonedParts(now, timeZone);
  return zonedTimeToUtc(parts.year, parts.month, parts.day, 0, 0, timeZone);
}
