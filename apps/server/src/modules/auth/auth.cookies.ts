import type { FastifyReply } from 'fastify';
import { env } from '../../common/config/env';
import { appendSetCookie, serializeCookie } from '../../common/http/cookies';

export const SESSION_COOKIE = 'atlas_sid';
export const CSRF_COOKIE = 'atlas_csrf';
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const SESSION_RENEW_THRESHOLD_MS = 3 * 24 * 60 * 60 * 1000;

const COOKIE_OPTIONS = {
  path: '/',
  sameSite: 'Lax' as const,
  secure:
    env.ATLAS_COOKIE_SECURE === 'false'
      ? false
      : env.ATLAS_COOKIE_SECURE === 'true'
        ? true
        : env.NODE_ENV === 'production',
};

export function setSessionCookies(
  reply: FastifyReply,
  sessionToken: string,
  csrfToken: string,
): void {
  setSessionCookie(reply, sessionToken);
  appendSetCookie(
    reply,
    serializeCookie(CSRF_COOKIE, csrfToken, {
      ...COOKIE_OPTIONS,
      httpOnly: false,
      maxAgeSeconds: SESSION_TTL_MS / 1000,
    }),
  );
}

export function setSessionCookie(reply: FastifyReply, sessionToken: string): void {
  appendSetCookie(
    reply,
    serializeCookie(SESSION_COOKIE, sessionToken, {
      ...COOKIE_OPTIONS,
      httpOnly: true,
      maxAgeSeconds: SESSION_TTL_MS / 1000,
    }),
  );
}

export function clearSessionCookies(reply: FastifyReply): void {
  appendSetCookie(
    reply,
    serializeCookie(SESSION_COOKIE, '', { path: '/', httpOnly: true, maxAgeSeconds: 0 }),
  );
  appendSetCookie(
    reply,
    serializeCookie(CSRF_COOKIE, '', { path: '/', httpOnly: false, maxAgeSeconds: 0 }),
  );
}
