import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import { FileText, ShieldAlert } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { collabApi } from '@/features/collab/api';
import { PreviewRenderer } from '@/features/collab/components/PreviewRenderer';

export default function PublicDocSharePage() {
  const { token = '' } = useParams();
  const shareQuery = useQuery({
    queryKey: ['public-doc-share', token],
    queryFn: () => collabApi.publicShare(token),
    enabled: Boolean(token),
    retry: false,
  });

  if (shareQuery.isLoading) {
    return <div className="grid min-h-screen place-items-center bg-canvas text-sm text-ink-3">正在加载分享文档…</div>;
  }

  if (shareQuery.isError || !shareQuery.data) {
    const rawMessage = shareQuery.error instanceof Error ? shareQuery.error.message : '';
    const isExpired =
      typeof rawMessage === 'string' &&
      (rawMessage.includes('过期') || rawMessage.includes('失效') || rawMessage.includes('撤销'));
    return (
      <div className="grid min-h-screen place-items-center bg-canvas p-4">
        <Card className="w-full max-w-md">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <ShieldAlert className="h-5 w-5 text-rose-600" /> 分享链接不可用
            </CardTitle>
            <CardDescription>
              {isExpired ? '该分享链接已过期或已被撤销，请联系分享人重新生成。' : rawMessage || '分享链接不存在或已失效。'}
            </CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }

  const data = shareQuery.data;
  return (
    <div className="min-h-screen bg-canvas p-4">
      <div className="mx-auto max-w-4xl space-y-4">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <FileText className="h-5 w-5" /> {data.document.title}
            </CardTitle>
            <CardDescription>
              {data.document.filename} · v{data.document.version} · 外部分享只读预览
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