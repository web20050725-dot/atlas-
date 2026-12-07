import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AppProviders } from '@/app/providers';
import { AppRouter } from '@/app/router';
import { env } from '@/config/env';
import '@/styles/globals.css';

async function enableMocking(): Promise<void> {
  if (!env.useMock) {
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
