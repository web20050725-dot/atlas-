import { createHmac, timingSafeEqual } from 'node:crypto';

const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

function parseSignature(value: string | undefined): Buffer | null {
  if (!value) return null;
  const normalized = value.startsWith('sha256=') ? value.slice('sha256='.length) : value;
  if (!/^[a-f0-9]{64}$/i.test(normalized)) return null;
  return Buffer.from(normalized, 'hex');
}

function parseTimestamp(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

/**
 * 校验 OpenClaw 内网回调签名。
 *
 * 签名覆盖 `timestamp + "." + JSON.stringify(body)`，时间窗 5 分钟；
 * 同时接受 docs/05 中「仅 body」的历史形式，便于升级期兼容。
 */
export function verifyOpenClawSignature(input: {
  body: unknown;
  signature?: string;
  timestamp?: string;
  secret?: string;
  now?: number;
}): boolean {
  if (!input.secret) return false;
  const expected = parseSignature(input.signature);
  const ts = parseTimestamp(input.timestamp);
  if (!expected || ts === null) return false;
  if (Math.abs((input.now ?? Date.now()) - ts) > MAX_CLOCK_SKEW_MS) return false;

  const body = JSON.stringify(input.body ?? {});
  const candidates = [
    createHmac('sha256', input.secret).update(`${ts}.${body}`).digest(),
    createHmac('sha256', input.secret).update(body).digest(),
  ];
  return candidates.some(
    (candidate) => candidate.length === expected.length && timingSafeEqual(candidate, expected),
  );
}
