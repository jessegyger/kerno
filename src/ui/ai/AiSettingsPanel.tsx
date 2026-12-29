/**
 * AI keys, model, thinking, and key sync. This is a tab in the app Settings dialog.
 * The chat itself does not contain these controls.
 */
import { useEffect, useState, type CSSProperties } from 'react';
import { Check, Copy, RefreshCw, RotateCw } from 'lucide-react';
import { useT } from '../../i18n';
import { cssVar } from '../theme';
import { useAiStore } from './aiStore';
import { mcpConfigSnippet, mcpEndpointUrl, useMcpStore, type McpBridgeStatus } from './mcpBridge';
import { AI_THINKING_LEVELS, chatTarget, type AiThinkingLevel } from './settings';
import { AI_PROVIDER_IDS, PROVIDER_LABEL } from './providers';
import type { AiProviderId } from '../../cloud/aiRelay';

const THINKING_LABEL_KEY: Record<
  AiThinkingLevel,
  | 'paf.ai.thinking.off'
  | 'paf.ai.thinking.minimal'
  | 'paf.ai.thinking.low'
  | 'paf.ai.thinking.medium'
  | 'paf.ai.thinking.high'
  | 'paf.ai.thinking.xhigh'
> = {
  off: 'paf.ai.thinking.off',
  minimal: 'paf.ai.thinking.minimal',
  low: 'paf.ai.thinking.low',
  medium: 'paf.ai.thinking.medium',
  high: 'paf.ai.thinking.high',
  xhigh: 'paf.ai.thinking.xhigh',
};

export function AiSettingsPanel() {
  const t = useT();
  const settings = useAiStore((s) => s.settings);
  const listed = useAiStore((s) => s.listed);
  const listNote = useAiStore((s) => s.listNote);
  const mcpEnabled = useMcpStore((s) => s.enabled);
  const mcpAgentLive = useMcpStore((s) => s.enabled && s.status === 'connected' && (s.agentListening || s.busy));
  const setProvider = useAiStore((s) => s.setProvider);
  const setEnabled = useAiStore((s) => s.setEnabled);
  const setModel = useAiStore((s) => s.setModel);
  const setKey = useAiStore((s) => s.setKey);
  const setThinkingLevel = useAiStore((s) => s.setThinkingLevel);
  const setSyncApiKeys = useAiStore((s) => s.setSyncApiKeys);
  const refreshModels = useAiStore((s) => s.refreshModels);

  useEffect(() => {
    const current = useAiStore.getState().settings;
    const target = chatTarget(current);
    const provider = target?.provider ?? current.provider;
    if (target && target.provider !== current.provider) setProvider(target.provider);
    if (current.keys[provider].trim()) void refreshModels(provider);
  }, [refreshModels, setProvider]);

  // Also fetch live models whenever switching to a provider that already has a saved key
  useEffect(() => {
    const key = useAiStore.getState().settings.keys[settings.provider].trim();
    if (key) void refreshModels(settings.provider);
  }, [settings.provider, refreshModels]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <label style={row}>
        <input
          type="checkbox"
          checked={settings.enabled}
          onChange={(event) => setEnabled(event.target.checked)}
        />
        {t('paf.ai.showChatButton')}
      </label>
      <p style={{ margin: '-8px 0 0 0', fontSize: 12, lineHeight: 1.45, color: cssVar('text-muted') }}>
        {t('paf.ai.showChatButtonHelp')}
      </p>
      <McpBridgeSection />
      {mcpEnabled ? (
        <div
          role="status"
          style={{
            padding: '8px 10px',
            borderRadius: 8,
            border: mcpAgentLive ? '1px solid rgba(34, 197, 94, 0.35)' : `1px solid ${cssVar('border')}`,
            background: mcpAgentLive ? 'rgba(34, 197, 94, 0.08)' : cssVar('input-bg'),
            fontSize: 12,
            lineHeight: 1.4,
            color: cssVar('text'),
          }}
        >
          {t('paf.ai.mcpDisabledNoticeBefore')}
          <strong>{t('paf.ai.mcpTitle')}</strong>
          {t('paf.ai.mcpDisabledNoticeAfter')}
        </div>
      ) : null}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
          ...(mcpEnabled ? { opacity: 0.45, pointerEvents: 'none' } : {}),
        }}
        aria-disabled={mcpEnabled || undefined}
      >
        <label style={field}>
          {t('paf.ai.thinkingLevel')}
          <select
            aria-label={t('paf.ai.thinkingLevel')}
            disabled={mcpEnabled}
            value={settings.thinkingLevel}
            onChange={(event) => setThinkingLevel(event.target.value as AiThinkingLevel)}
            style={input}
          >
            {AI_THINKING_LEVELS.map((level) => (
              <option key={level} value={level}>
                {t(THINKING_LABEL_KEY[level])}
              </option>
            ))}
          </select>
        </label>
        <label style={field}>
          {t('paf.ai.provider')}
          <select
            aria-label={t('paf.ai.providerAria')}
            disabled={mcpEnabled}
            value={settings.provider}
            onChange={(event) => setProvider(event.target.value as AiProviderId)}
            style={input}
          >
            {AI_PROVIDER_IDS.map((id) => (
              <option key={id} value={id}>
                {PROVIDER_LABEL[id]}
              </option>
            ))}
          </select>
        </label>
        <label style={row}>
          <input
            type="checkbox"
            disabled={mcpEnabled}
            checked={settings.syncApiKeys}
            onChange={(event) => setSyncApiKeys(event.target.checked)}
          />
          {t('paf.ai.syncApiKeys')}
        </label>
        <fieldset style={providerBox} disabled={mcpEnabled}>
          <legend style={legend}>{PROVIDER_LABEL[settings.provider]}</legend>
          <label style={field}>
            {t('paf.ai.apiKey')}
            <input
              aria-label={t('paf.ai.providerApiKeyAria', { provider: PROVIDER_LABEL[settings.provider] })}
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={settings.keys[settings.provider]}
              onChange={(event) => setKey(settings.provider, event.target.value)}
              onBlur={() => void refreshModels(settings.provider)}
              style={input}
            />
          </label>
          <ModelField
            provider={settings.provider}
            model={settings.models[settings.provider]}
            models={listed[settings.provider] ?? []}
            note={listNote[settings.provider] ?? ''}
            hasKey={settings.keys[settings.provider].trim().length > 0}
            onModel={(model) => setModel(settings.provider, model)}
            onRefresh={() => void refreshModels(settings.provider)}
          />
        </fieldset>
      </div>
    </div>
  );
}

const MCP_STATUS_KEY: Record<
  McpBridgeStatus,
  | 'paf.ai.mcpStatus.off'
  | 'paf.ai.mcpStatus.connecting'
  | 'paf.ai.mcpStatus.connected'
  | 'paf.ai.mcpStatus.reconnecting'
  | 'paf.ai.mcpStatus.error'
> = {
  off: 'paf.ai.mcpStatus.off',
  connecting: 'paf.ai.mcpStatus.connecting',
  connected: 'paf.ai.mcpStatus.connected',
  reconnecting: 'paf.ai.mcpStatus.reconnecting',
  error: 'paf.ai.mcpStatus.error',
};

function McpBridgeSection() {
  const t = useT();
  const enabled = useMcpStore((s) => s.enabled);
  const token = useMcpStore((s) => s.token);
  const status = useMcpStore((s) => s.status);
  const agentListening = useMcpStore((s) => s.agentListening);
  const agentName = useMcpStore((s) => s.agentName);
  const busy = useMcpStore((s) => s.busy);
  const lastError = useMcpStore((s) => s.lastError);
  const callCount = useMcpStore((s) => s.callCount);
  const lastToolName = useMcpStore((s) => s.lastToolName);
  const setEnabled = useMcpStore((s) => s.setEnabled);
  const rotateToken = useMcpStore((s) => s.rotateToken);
  const [copied, setCopied] = useState<'url' | 'config' | null>(null);

  const url = mcpEndpointUrl(token);
  const agentLive = enabled && status === 'connected' && (agentListening || busy);
  const statusLabel =
    status === 'connected'
      ? busy
        ? t('paf.ai.mcpStatus.agentWorking')
        : agentListening
          ? agentName
            ? t('paf.ai.mcpStatus.agentListeningNamed', { name: agentName })
            : t('paf.ai.mcpStatus.agentListening')
          : t('paf.ai.mcpStatus.connected')
      : t(MCP_STATUS_KEY[status]);
  const statusColor = agentLive
    ? '#22c55e'
    : status === 'connected' || status === 'connecting' || status === 'reconnecting'
      ? '#eab308'
      : status === 'error'
        ? '#ef4444'
        : cssVar('text-muted');

  const copyText = async (kind: 'url' | 'config', text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(kind);
      window.setTimeout(() => setCopied((cur) => (cur === kind ? null : cur)), 2000);
    } catch {
      // Clipboard API unavailable (non-HTTPS or blocked).
    }
  };

  return (
    <fieldset style={providerBox}>
      <legend style={legend}>{t('paf.ai.mcpTitle')}</legend>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <label style={row}>
          <input
            type="checkbox"
            checked={enabled}
            onChange={(event) => setEnabled(event.target.checked)}
          />
          {t('paf.ai.enableMcp')}
        </label>
        <span
          role="status"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 11.5,
            fontWeight: 600,
            color: agentLive ? statusColor : cssVar('text-muted'),
          }}
        >
          <span
            aria-hidden
            style={{
              width: 7,
              height: 7,
              borderRadius: '50%',
              background: statusColor,
            }}
          />
          {statusLabel}
        </span>
      </div>
      <p style={{ margin: 0, fontSize: 12, lineHeight: 1.45, color: cssVar('text-muted') }}>
        {t('paf.ai.mcpDesc')}
      </p>
      <label style={field}>
        {t('paf.ai.mcpUrl')}
        <input
          aria-label={t('paf.ai.mcpUrl')}
          readOnly
          value={url}
          onFocus={(event) => event.currentTarget.select()}
          style={{ ...input, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 11.5 }}
        />
      </label>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        <button
          type="button"
          onClick={() => void copyText('url', url)}
          style={mcpActionBtn}
        >
          {copied === 'url' ? <Check size={12} /> : <Copy size={12} />}
          {copied === 'url' ? t('paf.ai.copiedUrl') : t('paf.ai.copyUrl')}
        </button>
        <button
          type="button"
          onClick={() => void copyText('config', mcpConfigSnippet(token))}
          style={mcpActionBtn}
        >
          {copied === 'config' ? <Check size={12} /> : <Copy size={12} />}
          {copied === 'config' ? t('paf.ai.copiedJson') : t('paf.ai.copyMcpConfig')}
        </button>
        <button
          type="button"
          onClick={rotateToken}
          title={t('paf.ai.rotateTokenTitle')}
          style={mcpActionBtn}
        >
          <RotateCw size={12} />
          {t('paf.ai.rotateToken')}
        </button>
      </div>
      {callCount > 0 ? (
        <span style={noteStyle}>
          {callCount === 1
            ? t('paf.ai.toolCallsOne', { count: callCount })
            : t('paf.ai.toolCallsMany', { count: callCount })}
          {lastToolName ? t('paf.ai.lastTool', { name: lastToolName }) : ''}
        </span>
      ) : null}
      {lastError ? (
        <span role="status" style={{ ...noteStyle, color: '#ef4444' }}>
          {lastError}
        </span>
      ) : null}
    </fieldset>
  );
}

const CUSTOM_SENTINEL = '__custom__';

function ModelField({
  provider,
  model,
  models,
  note,
  hasKey,
  onModel,
  onRefresh,
}: {
  provider: AiProviderId;
  model: string;
  models: string[];
  note: string;
  hasKey: boolean;
  onModel: (model: string) => void;
  onRefresh: () => void;
}) {
  const t = useT();
  const label = PROVIDER_LABEL[provider];
  const loading = note === 'Checking models…';
  const failed = hasKey && models.length === 0 && note !== '' && !loading;
  const trimmed = model.trim();
  const isCustomSaved = models.length > 0 && trimmed.length > 0 && !models.includes(trimmed);
  const [customMode, setCustomMode] = useState(false);
  const showCustomInput = models.length === 0 || customMode || isCustomSaved;

  useEffect(() => {
    setCustomMode(false);
  }, [provider]);

  useEffect(() => {
    if (models.length === 0 || trimmed.length > 0) return;
    onModel(models[0]!);
  }, [models, trimmed, onModel]);

  return (
    <div style={field}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
        <span>{t('paf.ai.model')}</span>
        {hasKey ? (
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            style={refreshBtn}
            title={t('paf.ai.fetchModelsTitle', { provider: label })}
          >
            <RefreshCw size={11} />
            {loading ? t('paf.ai.loading') : t('paf.ai.refresh')}
          </button>
        ) : null}
      </div>
      {models.length > 0 ? (
        <select
          aria-label={t('paf.ai.providerModelAria', { provider: label })}
          value={showCustomInput ? CUSTOM_SENTINEL : trimmed || models[0]}
          onChange={(event) => {
            if (event.target.value === CUSTOM_SENTINEL) {
              setCustomMode(true);
            } else {
              setCustomMode(false);
              onModel(event.target.value);
            }
          }}
          style={input}
        >
          {models.map((id) => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
          <option value={CUSTOM_SENTINEL}>{t('paf.ai.customModelId')}</option>
        </select>
      ) : null}
      {showCustomInput ? (
        <input
          aria-label={
            models.length > 0
              ? t('paf.ai.providerCustomModelAria', { provider: label })
              : t('paf.ai.providerModelAria', { provider: label })
          }
          value={model}
          placeholder={t('paf.ai.modelPlaceholder')}
          spellCheck={false}
          onChange={(event) => onModel(event.target.value)}
          style={input}
        />
      ) : null}
      {!hasKey ? <span style={noteStyle}>{t('paf.ai.pasteKeyHint')}</span> : null}
      {hasKey && loading ? (
        <span role="status" style={noteStyle}>
          {t('paf.ai.checkingModels')}
        </span>
      ) : null}
      {failed ? (
        <span role="status" style={noteStyle}>
          {t('paf.ai.failedModelsHint', { note })}
        </span>
      ) : null}
    </div>
  );
}

const row: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 8,
  fontSize: 13,
  color: cssVar('text'),
};

const field: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  fontSize: 12,
  color: cssVar('text-muted'),
};

const input: CSSProperties = {
  width: '100%',
  height: 32,
  borderRadius: 7,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('input-bg'),
  color: cssVar('text'),
  font: 'inherit',
  fontSize: 13,
  padding: '0 8px',
};

const providerBox: CSSProperties = {
  margin: 0,
  padding: '10px 12px 12px',
  borderRadius: 10,
  border: `1px solid ${cssVar('border')}`,
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
};

const legend: CSSProperties = {
  padding: '0 4px',
  fontSize: 12.5,
  fontWeight: 600,
  color: cssVar('text'),
};

const noteStyle: CSSProperties = {
  fontSize: 12,
  lineHeight: 1.4,
  color: cssVar('text-muted'),
};

const refreshBtn: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  height: 22,
  padding: '0 7px',
  borderRadius: 5,
  border: `1px solid ${cssVar('border')}`,
  background: 'transparent',
  color: cssVar('text-muted'),
  fontSize: 11,
  cursor: 'pointer',
};

const mcpActionBtn: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  height: 28,
  padding: '0 10px',
  borderRadius: 6,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('input-bg'),
  color: cssVar('text'),
  font: 'inherit',
  fontSize: 12,
  cursor: 'pointer',
};
