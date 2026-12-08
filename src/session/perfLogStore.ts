import { create } from 'zustand';

export type PerfEngine = 'kernel' | 'mesh';

export interface PerfBreakdownItem {
  label: string;
  ms: number;
  tag?: string;
}

export interface PerfLogEntry {
  id: number;
  timestamp: number;
  engine: PerfEngine;
  op: string;
  ms: number;
  detail?: string;
  breakdown?: PerfBreakdownItem[];
}

const MAX_ENTRIES = 200;
let nextId = 1;
const lastThrottleByKey = new Map<string, number>();

interface PerfLogState {
  entries: PerfLogEntry[];
  record: (
    engine: PerfEngine,
    op: string,
    ms: number,
    detail?: string,
    breakdown?: PerfBreakdownItem[],
  ) => void;
  recordThrottled: (
    key: string,
    engine: PerfEngine,
    op: string,
    ms: number,
    detail?: string,
    minIntervalMs?: number,
  ) => void;
  clear: () => void;
}

export const usePerfLogStore = create<PerfLogState>((set) => ({
  entries: [],
  record: (engine, op, ms, detail, breakdown) => {
    const entry: PerfLogEntry = {
      id: nextId++,
      timestamp: Date.now(),
      engine,
      op,
      ms: Number.isFinite(ms) ? Math.max(0, ms) : 0,
      ...(detail ? { detail } : {}),
      ...(breakdown && breakdown.length > 0 ? { breakdown } : {}),
    };
    set((state) => ({
      entries: [entry, ...state.entries].slice(0, MAX_ENTRIES),
    }));
  },
  recordThrottled: (key, engine, op, ms, detail, minIntervalMs = 220) => {
    const now = performance.now();
    const prev = lastThrottleByKey.get(key) ?? -Infinity;
    if (now - prev < minIntervalMs) return;
    lastThrottleByKey.set(key, now);
    const entry: PerfLogEntry = {
      id: nextId++,
      timestamp: Date.now(),
      engine,
      op,
      ms: Number.isFinite(ms) ? Math.max(0, ms) : 0,
      ...(detail ? { detail } : {}),
    };
    set((state) => ({
      entries: [entry, ...state.entries].slice(0, MAX_ENTRIES),
    }));
  },
  clear: () => {
    lastThrottleByKey.clear();
    set({ entries: [] });
  },
}));

export function formatPerfMs(ms: number): string {
  if (ms < 10) return `${ms.toFixed(1)} ms`;
  return `${Math.round(ms)} ms`;
}

export function formatPerfLogText(
  entries: readonly PerfLogEntry[],
  kernelVersion: string,
  designName?: string,
): string {
  const header = [
    `Kerno Performance Log (${kernelVersion})`,
    ...(designName ? [`Design: ${designName}`] : []),
    `Entries: ${entries.length} (most recent first)`,
    '---',
  ];
  const rows = entries.flatMap((e) => {
    const t = new Date(e.timestamp).toLocaleTimeString(undefined, {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    const eng = e.engine === 'kernel' ? 'KERNEL' : 'MESH  ';
    const msStr = formatPerfMs(e.ms).padStart(8);
    const extra = e.detail ? ` — ${e.detail}` : '';
    const line = `[${t}] ${eng}  ${msStr}  ${e.op}${extra}`;
    if (!e.breakdown || e.breakdown.length === 0) return [line];
    const subLines = e.breakdown.map(
      (b) => `                  ${formatPerfMs(b.ms).padStart(8)}  ↳ ${b.label}${b.tag ? ` (${b.tag})` : ''}`,
    );
    return [line, ...subLines];
  });
  return [...header, ...rows].join('\n');
}
