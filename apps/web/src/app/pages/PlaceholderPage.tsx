import { useLocation } from 'react-router-dom';
import { EmptyState } from '@/components/ui/empty-state';
import { PageHeader } from '@/components/ui/page-header';
import { findNavItemByPath } from '@/config/modules';

export default function PlaceholderPage() {
  const location = useLocation();
  const item = findNavItemByPath(location.pathname);

  return (
    <div className="space-y-6">
      <PageHeader
        title={item?.label ?? '待实现页面'}
        description="该路由已在 modules.ts 登记，业务页面将在后续 WP 中实现。"
      />
      <EmptyState
        title="页面待实现"
        description={`路由 ${location.pathname} 已纳入路由与权限 SSOT；接入业务模块后会自动替换为真实页面。`}
      />
    </div>
  );
}
