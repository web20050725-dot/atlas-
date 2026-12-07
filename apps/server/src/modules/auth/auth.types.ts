import type { CurrentUser } from '@atlas/shared-types';
import type { userSessions, users } from '../../common/db/schema/auth';
import type { tenants } from '../../common/db/schema/system';

export type SessionRow = typeof userSessions.$inferSelect;
export type UserRow = typeof users.$inferSelect;
export type TenantRow = typeof tenants.$inferSelect;

export interface AuthContext {
  user: UserRow;
  tenant: TenantRow;
  session: SessionRow;
  currentUser: CurrentUser;
  via: 'cookie' | 'bearer' | 'wechat_clawbot';
  csrfToken?: string;
}

export interface AuthenticatedRequest {
  auth?: AuthContext;
  currentUser?: CurrentUser;
}

export type AuthClientType = 'web' | 'h5' | 'mp_weixin' | 'mp_dingtalk' | 'mp_feishu' | 'wecom';

export interface LoginContext {
  ip: string;
  deviceInfo?: string;
  traceId: string;
  clientType: AuthClientType;
}

export interface LoginOutcome {
  user: CurrentUser;
  sessionToken: string;
  cookie: boolean;
  csrfToken?: string;
}
