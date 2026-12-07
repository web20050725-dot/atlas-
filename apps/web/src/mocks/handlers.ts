import { delay, http, HttpResponse } from 'msw';
import type { LoginRequest } from '@atlas/shared-types';
import { demoUser, invalidCredentials, mockMeta, unauthorized } from './data';

let loggedIn = false;

export const handlers = [
  http.post('/api/v1/auth/login', async ({ request }) => {
    const body = (await request.json()) as LoginRequest;
    await delay(180);
    if (body.username !== 'admin' || body.password !== 'atlas123') {
      return HttpResponse.json(invalidCredentials, { status: 401 });
    }
    loggedIn = true;
    return HttpResponse.json({ data: { user: demoUser }, meta: mockMeta });
  }),

  http.get('/api/v1/me', async () => {
    await delay(120);
    if (!loggedIn) {
      return HttpResponse.json(unauthorized, { status: 401 });
    }
    return HttpResponse.json({ data: demoUser, meta: mockMeta });
  }),

  http.post('/api/v1/auth/logout', async () => {
    loggedIn = false;
    return HttpResponse.json({ data: null, meta: mockMeta });
  }),
];
