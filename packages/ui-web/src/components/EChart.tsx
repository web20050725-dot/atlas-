import { useEffect, useRef } from 'react';
import * as echarts from 'echarts';
import type { EChartsOption } from 'echarts';
import { cn } from '../lib/cn';

export interface EChartProps {
  option: EChartsOption;
  height?: number | string;
  className?: string;
  loading?: boolean;
  ariaLabel?: string;
}

/**
 * 统一 ECharts 容器：负责 init、ResizeObserver 与 dispose。
 * 颜色由调用方从 designTokens 注入，组件不内嵌品牌色。
 */
export function EChart({
  option,
  height = 320,
  className,
  loading = false,
  ariaLabel,
}: EChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const chart = echarts.init(container, undefined, { renderer: 'canvas' });
    chartRef.current = chart;

    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            chart.resize();
          });
    observer?.observe(container);

    return () => {
      observer?.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    chartRef.current?.setOption(option, true);
  }, [option]);

  useEffect(() => {
    if (!chartRef.current) return;
    if (loading) {
      chartRef.current.showLoading('default', {
        text: '加载中',
        color: 'var(--atlas-primary)',
        textColor: 'var(--atlas-ink-2)',
        maskColor: 'var(--atlas-surface)',
      });
    } else {
      chartRef.current.hideLoading();
    }
  }, [loading]);

  return (
    <div className={cn('relative w-full', className)} style={{ height }}>
      <div
        ref={containerRef}
        role="img"
        aria-label={ariaLabel ?? '图表'}
        aria-busy={loading}
        className="h-full w-full"
      />
      {loading ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-surface/60 text-sm text-ink-2">
          加载中…
        </div>
      ) : null}
    </div>
  );
}
