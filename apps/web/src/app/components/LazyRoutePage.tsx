import { lazy, Suspense, type ComponentType, type LazyExoticComponent } from 'react';
import { FullPageLoading } from '@/app/pages/FullPageLoading';
import PlaceholderPage from '@/app/pages/PlaceholderPage';
import { IMPLEMENTED_PAGES } from '@/config/modules';

const lazyPages = new Map<string, LazyExoticComponent<ComponentType>>();
for (const [name, loader] of Object.entries(IMPLEMENTED_PAGES)) {
  lazyPages.set(name, lazy(loader));
}

/** 已登记页面按需加载；未登记页面降级为占位页。 */
export function LazyRoutePage({ name }: { name: string }) {
  const Component = lazyPages.get(name);
  if (!Component) {
    return <PlaceholderPage />;
  }
  return (
    <Suspense fallback={<FullPageLoading label="正在加载页面" />}>
      <Component />
    </Suspense>
  );
}
