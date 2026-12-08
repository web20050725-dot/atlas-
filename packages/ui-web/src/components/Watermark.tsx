import { useMemo } from 'react';
import { cn } from '../lib/cn';

export interface WatermarkProps {
  text: string;
  subtext?: string;
  className?: string;
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export function watermarkDataUrl(text: string, subtext?: string): string {
  const first = escapeXml(text.slice(0, 40));
  const second = escapeXml((subtext ?? '').slice(0, 40));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="280" height="180" viewBox="0 0 280 180"><g transform="rotate(-24 140 90)" fill="rgba(17,24,39,0.07)" font-family="Inter, PingFang SC, sans-serif" font-size="12"><text x="26" y="88">${first}</text><text x="26" y="106">${second}</text></g></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

/** 防拍水印层：固定覆盖，不拦截交互；内容经过 XML 转义，不渲染 HTML。 */
export function Watermark({ text, subtext, className }: WatermarkProps) {
  const backgroundImage = useMemo(() => watermarkDataUrl(text, subtext), [subtext, text]);

  return (
    <div
      aria-hidden="true"
      data-testid="atlas-watermark"
      className={cn('pointer-events-none fixed inset-0 z-40', className)}
      style={{ backgroundImage, backgroundRepeat: 'repeat' }}
    />
  );
}
