import { Loader2 } from 'lucide-react';

interface FullPageLoadingProps {
  label?: string;
}

export function FullPageLoading({ label = '正在加载' }: FullPageLoadingProps) {
  return (
    <div className="grid min-h-screen place-items-center bg-canvas">
      <div className="flex items-center gap-3 text-sm text-ink-2">
        <Loader2 className="h-5 w-5 animate-spin text-primary" aria-hidden="true" />
        <span>{label}</span>
      </div>
    </div>
  );
}
