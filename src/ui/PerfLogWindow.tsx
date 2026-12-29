import React, { useState } from 'react';
import { Activity, Box, Check, Copy, Cpu, Flame, RefreshCw, Trash2 } from 'lucide-react';
import { useDocumentStore } from '../core/commands/store';
import { useT } from '../i18n';
import { useKernelStore } from '../kernel/client';
import { formatPerfLogText, formatPerfMs, usePerfLogStore } from '../session/perfLogStore';
import { KERNEL_VERSION } from './BuildStamp';
import { useSettingsStore } from './settingsStore';
import { cssVar } from './theme';
import { ToolHudShell } from './ToolHudShell';

export const PerfLogWindow: React.FC = () => {
  const t = useT();
  const showPerfLog = useSettingsStore((s) => s.showPerfLog);
  const setShowPerfLog = useSettingsStore((s) => s.setShowPerfLog);
  const entries = usePerfLogStore((s) => s.entries);
  const clear = usePerfLogStore((s) => s.clear);
  const designName = useDocumentStore((s) => s.document.name);
  const kernelStatus = useKernelStore((s) => s.status);
  const [copied, setCopied] = useState(false);
  const rebuilding = kernelStatus === 'regenerating' || kernelStatus === 'loading_model';

  if (!showPerfLog) return null;

  const handleBenchmarkRebuild = () => {
    if (rebuilding) return;
    useKernelStore.getState().benchmarkRegen(useDocumentStore.getState().document);
  };

  const handleCopy = () => {
    const text = formatPerfLogText(entries, KERNEL_VERSION, designName);
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      });
    }
  };

  const latest = entries[0] ?? null;
  const latestIsKernel = latest ? latest.engine === 'kernel' : false;
  const latestIsForge = latestIsKernel && Boolean(latest?.detail && /\bForge\b/.test(latest.detail));
  const latestEngineLabel = latestIsForge ? 'Forge' : latestIsKernel ? 'Kernos' : 'Mesh';
  const latestMsColor = latest
    ? latest.ms >= 250
      ? '#f87171'
      : latest.ms >= 80
        ? '#fbbf24'
        : '#4ade80'
    : cssVar('text-muted');
  const minimizedIcon = !latest ? (
    <Activity size={13} />
  ) : latestIsForge ? (
    <Flame size={13} style={{ color: '#c084fc' }} />
  ) : latestIsKernel ? (
    <Cpu size={13} style={{ color: '#fbbf24' }} />
  ) : (
    <Box size={13} style={{ color: '#38bdf8' }} />
  );
  const minimizedSummary = latest ? (
    <>
      <span
        style={{
          maxWidth: 112,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          fontSize: 11.5,
          fontWeight: 600,
          color: cssVar('text'),
        }}
      >
        {latest.op}
      </span>
      <span
        style={{
          flexShrink: 0,
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
          fontSize: 11,
          fontWeight: 600,
          color: latestMsColor,
        }}
      >
        {formatPerfMs(latest.ms)}
      </span>
    </>
  ) : (
    <span style={{ fontSize: 11, color: cssVar('text-muted') }}>{t('ws.perf.zeroOps')}</span>
  );
  const minimizedTooltip = latest
    ? t('ws.perf.restoreWithDetail', {
        engine: latestEngineLabel,
        op: latest.op,
        ms: formatPerfMs(latest.ms),
      })
    : t('ws.perf.restore');

  return (
    <ToolHudShell
      category="solid"
      title={t('ws.perf.title')}
      toolId="perf-log"
      icon={<Activity size={13} />}
      as="div"
      verticalWidth={310}
      defaultHeight={280}
      minWidth={220}
      minHeight={140}
      variant="panel"
      minimizedTitle={latest ? '' : t('ws.perf.shortTitle')}
      minimizedIcon={minimizedIcon}
      minimizedSummary={minimizedSummary}
      minimizedTooltip={minimizedTooltip}
      onClose={() => setShowPerfLog(false)}
      closeLabel={t('ws.perf.hideLog')}
      closeTitle={t('ws.perf.hideLog')}
      dataTestId="perf-log-window"
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          paddingBottom: 6,
          borderBottom: `1px solid ${cssVar('border')}`,
        }}
      >
        <span style={{ fontSize: 10.5, color: cssVar('text-muted') }}>
          {t(entries.length === 1 ? 'ws.perf.opCount' : 'ws.perf.opsCount', {
            version: KERNEL_VERSION,
            count: entries.length,
          })}
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            type="button"
            onClick={handleBenchmarkRebuild}
            disabled={rebuilding}
            aria-label={t('ws.perf.rebuildAria')}
            title={t('ws.perf.rebuildTitle')}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '3px 6px',
              borderRadius: 6,
              border: `1px solid ${cssVar('border-strong')}`,
              background: cssVar('surface-raised'),
              color: cssVar('accent'),
              fontSize: 11,
              fontWeight: 500,
              cursor: rebuilding ? 'default' : 'pointer',
              opacity: rebuilding ? 0.45 : 1,
            }}
          >
            <RefreshCw size={11} />
          </button>
          <button
            type="button"
            onClick={handleCopy}
            disabled={entries.length === 0}
            title={t('ws.perf.copyTitle')}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '3px 7px',
              borderRadius: 6,
              border: `1px solid ${cssVar('border-strong')}`,
              background: cssVar('surface-raised'),
              color: copied ? '#4ade80' : cssVar('text'),
              fontSize: 11,
              fontWeight: 500,
              cursor: entries.length === 0 ? 'default' : 'pointer',
              opacity: entries.length === 0 ? 0.45 : 1,
            }}
          >
            {copied ? <Check size={11} /> : <Copy size={11} />}
            {copied ? t('common.copied') : t('common.copy')}
          </button>
          <button
            type="button"
            onClick={clear}
            disabled={entries.length === 0}
            title={t('ws.perf.clearTitle')}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '3px 7px',
              borderRadius: 6,
              border: `1px solid ${cssVar('border-strong')}`,
              background: cssVar('surface-raised'),
              color: cssVar('text-muted'),
              fontSize: 11,
              fontWeight: 500,
              cursor: entries.length === 0 ? 'default' : 'pointer',
              opacity: entries.length === 0 ? 0.45 : 1,
            }}
          >
            <Trash2 size={11} />
            {t('ws.perf.clear')}
          </button>
        </div>
      </div>

      <div
        className="gcad-tool-hud-scroll"
        onPointerDown={(e) => e.stopPropagation()}
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 3,
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          paddingTop: 6,
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
          fontSize: 11,
          userSelect: 'text',
          WebkitUserSelect: 'text',
          cursor: 'text',
        }}
      >
        {entries.length === 0 ? (
          <div style={{ color: cssVar('text-faint'), fontFamily: 'inherit', fontSize: 11, padding: '8px 2px' }}>
            {t('ws.perf.empty')}
          </div>
        ) : (
          entries.map((entry) => {
            const isKernel = entry.engine === 'kernel';
            const isForge = isKernel && Boolean(entry.detail && /\bForge\b/.test(entry.detail));
            const cleanDetail = isForge && entry.detail
              ? entry.detail.replace(/\bForge\s*·\s*/g, '').replace(/^Forge$/, '').trim()
              : entry.detail;
            const msColor =
              entry.ms >= 250
                ? '#f87171'
                : entry.ms >= 80
                  ? '#fbbf24'
                  : '#4ade80';
            return (
              <div
                key={entry.id}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 2,
                  padding: '3px 5px',
                  borderRadius: 5,
                  background: 'rgba(255, 255, 255, 0.03)',
                  userSelect: 'text',
                  WebkitUserSelect: 'text',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span
                    style={{
                      flexShrink: 0,
                      fontSize: 9.5,
                      fontWeight: 700,
                      letterSpacing: '0.03em',
                      padding: '1px 5px',
                      borderRadius: 4,
                      background: isForge
                        ? 'rgba(168, 85, 247, 0.22)'
                        : isKernel
                          ? 'rgba(251, 191, 36, 0.16)'
                          : 'rgba(56, 189, 248, 0.16)',
                      color: isForge ? '#c084fc' : isKernel ? '#fbbf24' : '#38bdf8',
                    }}
                  >
                    {isForge ? 'FORGE' : isKernel ? 'KERNEL' : 'MESH'}
                  </span>
                  {' '}
                  <span
                    title={entry.detail ? `${entry.op} — ${entry.detail}` : entry.op}
                    style={{
                      flex: 1,
                      minWidth: 0,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      color: cssVar('text'),
                      fontFamily: 'system-ui, -apple-system, sans-serif',
                      fontSize: 11,
                    }}
                  >
                    {entry.op}
                    {cleanDetail ? (
                      <span style={{ color: cssVar('text-muted'), marginLeft: 4, fontSize: 10 }}>
                        {` ${cleanDetail}`}
                      </span>
                    ) : null}
                  </span>
                  {' '}
                  <span
                    style={{
                      flexShrink: 0,
                      fontWeight: 600,
                      color: msColor,
                      textAlign: 'right',
                      minWidth: 50,
                    }}
                  >
                    {formatPerfMs(entry.ms)}
                  </span>
                </div>
                {entry.breakdown && entry.breakdown.length > 0 ? (
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 1,
                      paddingLeft: 10,
                      marginTop: 2,
                      borderLeft: `1px solid ${cssVar('border')}`,
                    }}
                  >
                    {entry.breakdown.map((item, idx) => {
                      const subColor =
                        item.ms >= 250
                          ? '#f87171'
                          : item.ms >= 80
                            ? '#fbbf24'
                            : cssVar('text-muted');
                      return (
                        <div
                          key={`${entry.id}-${idx}`}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                            fontSize: 10,
                            lineHeight: 1.35,
                          }}
                        >
                          <span
                            style={{
                              flex: 1,
                              minWidth: 0,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                              color: cssVar('text-muted'),
                              fontFamily: 'system-ui, -apple-system, sans-serif',
                            }}
                          >
                            {item.label}
                            {item.tag ? (
                              <span style={{ color: '#c084fc', marginLeft: 4, fontSize: 9, fontWeight: 600 }}>
                                {item.tag}
                              </span>
                            ) : null}
                          </span>
                          <span style={{ flexShrink: 0, color: subColor, minWidth: 46, textAlign: 'right' }}>
                            {formatPerfMs(item.ms)}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            );
          })
        )}
      </div>
    </ToolHudShell>
  );
};
