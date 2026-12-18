import type { DocPreviewResult, PublicDocShareResult } from '@/features/collab/api';

type Preview = DocPreviewResult['preview'] | PublicDocShareResult['preview'];

export function PreviewRenderer({ preview, contentUrl }: { preview: Preview; contentUrl: string }) {
  if (preview.kind === 'image') {
    return (
      <div className="rounded-control border border-line bg-muted p-2">
        <img src={contentUrl} alt="文档图片预览" className="mx-auto max-h-[560px] rounded object-contain" />
      </div>
    );
  }
  if (preview.kind === 'pdf') {
    return (
      <div className="space-y-2">
        <p className="text-xs text-ink-3">PDF 安全文本预览（共 {preview.pageCount} 页）</p>
        <pre className="max-h-[520px] overflow-auto whitespace-pre-wrap rounded-control border border-line bg-white p-3 text-xs leading-6 text-ink">
          {preview.text || '该 PDF 未提取到文本内容（可能为扫描件），请下载查看原件。'}
        </pre>
        {preview.truncated && <p className="text-xs text-ink-3">内容较长，仅展示前部分文本。</p>}
      </div>
    );
  }
  if (preview.kind === 'docx') {
    return (
      <div className="space-y-2">
        <p className="text-xs text-ink-3">DOCX 纯文本安全预览</p>
        <pre className="max-h-[520px] overflow-auto whitespace-pre-wrap rounded-control border border-line bg-white p-3 text-sm leading-6 text-ink">
          {preview.text || '未解析出文本内容，请下载查看原件。'}
        </pre>
        {preview.truncated && <p className="text-xs text-ink-3">内容较长，仅展示前部分文本。</p>}
      </div>
    );
  }
  if (preview.kind === 'xlsx') {
    return (
      <div className="space-y-3">
        <p className="text-xs text-ink-3">XLSX 表格预览（最多展示前 20 个工作表、每表 200 行）</p>
        {preview.sheets.map((sheet) => (
          <div key={sheet.name} className="overflow-auto rounded-control border border-line">
            <div className="border-b border-line bg-muted px-3 py-1.5 text-xs font-medium text-ink-2">
              {sheet.name}
            </div>
            <table className="w-full border-collapse text-xs">
              <tbody>
                {sheet.rows.map((row, rowIndex) => (
                  <tr key={rowIndex} className="border-t border-line">
                    {row.map((cell, cellIndex) => (
                      <td key={cellIndex} className="border-r border-line px-2 py-1 text-ink whitespace-nowrap last:border-r-0">
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
        {preview.truncated && <p className="text-xs text-ink-3">表格内容较多，仅展示部分数据。</p>}
      </div>
    );
  }
  if (preview.kind === 'text') {
    return (
      <pre className="max-h-[520px] overflow-auto whitespace-pre-wrap rounded-control border border-line bg-white p-3 text-xs leading-6 text-ink">
        {preview.text}
      </pre>
    );
  }
  return <p className="rounded-control bg-muted p-4 text-sm text-ink-2">{preview.message}</p>;
}