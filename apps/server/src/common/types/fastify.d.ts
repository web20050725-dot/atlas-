import 'fastify';
import type { CurrentUser } from '@atlas/shared-types';
import type { AuthContext } from '../modules/auth/auth.types';

declare module 'fastify' {
  interface FastifyRequest {
    traceId: string;
    auth?: AuthContext;
    currentUser?: CurrentUser;
  }
}
