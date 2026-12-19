import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import { FileText, ShieldAlert } from 'lucide-react';
import { StatusTag } from '@atlas/ui-web';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { collabApi } from '@/features/collab/api';
import { PreviewRenderer } from '@/features/collab/components/PreviewRenderer';

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export default function PublicDocSharePage() {
  const { token = '' } = useParams();
  const shareQuery = useQuery({
    queryKey: ['public-doc-share', token],
    queryFn: () => collabApi.publicShare(token),
    enabled: Boolean(token),
    retry: false,
  });

  if (shareQuery.isLoading) {
    return <div className="grid min-h-screen place-items-center text-sm text-ink-3">正在加载分享文档…</div>;
  }

  if (shareQuery.isError || !shareQuery.data) {
    const rawMessage = shareQuery.error instanceof Error ? shareQuery.error.message : '';
    const isExpired =
      typeof rawMessage === 'string' &&
      (rawMessage.includes('过期') || rawMessage.includes('失效') || rawMessage.includes('撤销'));
    return (
      <div className="grid min-h-screen place-items-center p-4">
        <Card className="w-full max-w-md">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <ShieldAlert className="h-5 w-5 text-danger" /> 分享链接不可用
            </CardTitle>
            <CardDescription className="text-sm">
              {isExpired ? '该分享链接已过期或已被撤销，请联系分享人重新生成。' : rawMessage || '分享链接不存在或已失效。'}
            </CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }

  const data = shareQuery.data;
  return (
    <div className="min-h-screen px-4 py-6 sm:px-6">
      <div className="mx-auto max-w-4xl space-y-5">
        <header className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="grid h-8 w-8 place-items-center rounded-full bg-primary text-sm font-bold text-white shadow-xs">
              A
            </span>
            <div>
              <p className="text-sm font-semibold text-ink">Atlas 文档分享</p>
              <p className="text-xs text-ink-3">受控外部分享 · 仅限只读查阅</p>
            </div>
          </div>
          <StatusTag tone="info" className="num" label={`v${data.document.version}`} />
        </header>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-[15px]">
              <FileText className="h-4 w-4 text-primary" /> {data.document.title}
            </CardTitle>
            <CardDescription className="num">
              {data.document.filename} · {formatSize(data.document.sizeBytes)}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <PreviewRenderer preview={data.preview} contentUrl={data.contentUrl} />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
