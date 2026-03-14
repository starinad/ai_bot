import { useEffect, useRef } from 'react';
import { createChart, IChartApi, ISeriesApi, Time } from 'lightweight-charts';

export interface EquityPoint {
  timestamp: number;
  equity: number;
  drawdown?: number;
}

interface EquityChartProps {
  data: EquityPoint[];
  height?: number;
  showDrawdown?: boolean;
}

export function EquityChart({ data, height = 220, showDrawdown = false }: EquityChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const equityRef = useRef<ISeriesApi<'Area'> | null>(null);
  const drawdownRef = useRef<ISeriesApi<'Area'> | null>(null);

  useEffect(() => {
    if (!containerRef.current) return;

    const chart = createChart(containerRef.current, {
      layout: {
        background: { color: 'transparent' },
        textColor: '#9ca3af',
      },
      grid: {
        vertLines: { color: '#1f2937' },
        horzLines: { color: '#1f2937' },
      },
      rightPriceScale: { borderColor: '#374151' },
      timeScale: { borderColor: '#374151', timeVisible: true },
      width: containerRef.current.clientWidth,
      height,
    });

    const equity = chart.addAreaSeries({
      lineColor: '#3b82f6',
      topColor: 'rgba(59,130,246,0.2)',
      bottomColor: 'rgba(59,130,246,0)',
      lineWidth: 2,
      priceScaleId: 'right',
    });

    equityRef.current = equity;
    chartRef.current = chart;

    if (showDrawdown) {
      const dd = chart.addAreaSeries({
        lineColor: '#ef4444',
        topColor: 'rgba(239,68,68,0.15)',
        bottomColor: 'rgba(239,68,68,0)',
        lineWidth: 1,
        priceScaleId: 'left',
      });
      chart.applyOptions({
        leftPriceScale: { visible: true, borderColor: '#374151' },
      });
      drawdownRef.current = dd;
    }

    const ro = new ResizeObserver(() => {
      if (containerRef.current) {
        chart.applyOptions({ width: containerRef.current.clientWidth });
      }
    });
    ro.observe(containerRef.current);

    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
      equityRef.current = null;
      drawdownRef.current = null;
    };
  }, [height, showDrawdown]);

  useEffect(() => {
    if (!equityRef.current || data.length === 0) return;

    const sorted = [...data].sort((a, b) => a.timestamp - b.timestamp);

    equityRef.current.setData(
      sorted.map((d) => ({
        time: Math.floor(d.timestamp / 1000) as Time,
        value: d.equity,
      })),
    );

    if (drawdownRef.current && showDrawdown) {
      drawdownRef.current.setData(
        sorted
          .filter((d) => d.drawdown !== undefined)
          .map((d) => ({
            time: Math.floor(d.timestamp / 1000) as Time,
            value: d.drawdown!,
          })),
      );
    }

    chartRef.current?.timeScale().fitContent();
  }, [data, showDrawdown]);

  return <div className="w-full" ref={containerRef} style={{ height }} />;
}
