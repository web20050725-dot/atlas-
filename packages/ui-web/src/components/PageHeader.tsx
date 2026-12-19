import type { ReactNode } from 'react';
import { cn } from '../lib/cn';

export interface PageHeaderProps {
  title: string;
  description?: string;
  breadcrumb?: ReactNode;
  actions?: ReactNode;
  className?: string;
}

/** 全站唯一页面级标题、面包屑与操作区，严格遵循 22px H1 + 13px 描述规范。 */
export function PageHeader({
  title,
  description,
  breadcrumb,
  actions,
  className,
}: PageHeaderProps) {
  return (
    <header className={cn('flex flex-col gap-2', className)}>
      {breadcrumb ? <div className="text-xs leading-4 text-ink-2">{breadcrumb}</div> : null}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0 space-y-0.5">
          <h1 className="truncate text-[22px] font-bold leading-[30px] tracking-[-0.02em] text-ink">
            {title}
          </h1>
          {description ? <p className="text-[13px] leading-5 text-ink-2">{description}</p> : null}
        </div>
        {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2.5">{actions}</div> : null}
      </div>
    </header>
  );
}
