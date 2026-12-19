import { StatusTag as UiStatusTag } from '@atlas/ui-web';
import { getStatusMeta } from '@/config/status';

interface StatusTagProps {
  status: string;
  className?: string;
}

/** 领域状态标签：统一通过字典映射后委托给 @atlas/ui-web StatusTag（12px 规范）。 */
export function StatusTag({ status, className }: StatusTagProps) {
  const meta = getStatusMeta(status);
  return <UiStatusTag label={meta.label} tone={meta.tone} className={className} />;
}
