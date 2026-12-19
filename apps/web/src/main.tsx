import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AppProviders } from '@/app/providers';
import { AppRouter } from '@/app/router';
import { env } from '@/config/env';
import '@/styles/globals.css';

async function enableMocking(): Promise<void> {
  if (!env.useMock) {
    // 切换回真实后端时主动注销残留的 MSW Service Worker，避免拦截真实接口导致请求挂起
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      try {
        const registrations = await navigator.serviceWorker.getRegistrations();
        await Promise.all(
          registrations
            .filter((reg) => {
              const url = reg.active?.scriptURL ?? reg.waiting?.scriptURL ?? reg.installing?.scriptURL ?? '';
              return url.includes('mockServiceWorker');
            })
            .map((reg) => reg.unregister()),
        );
      } catch {
        // 忽略无 Service Worker 权限的环境错误
      }
    }
    return;
  }
  const { worker } = await import('@/mocks/browser');
  await worker.start({ onUnhandledRequest: 'bypass' });
}

async function bootstrap(): Promise<void> {
  await enableMocking();
  const root = document.getElementById('root');
  if (!root) {
    throw new Error('缺少 #root 挂载节点');
  }
  createRoot(root).render(
    <StrictMode>
      <AppProviders>
        <AppRouter />
      </AppProviders>
    </StrictMode>,
  );
}

void bootstrap();
