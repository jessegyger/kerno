/**
 * AI keys, model, thinking, and key sync. This is a tab in the app Settings dialog.
 * The chat itself does not contain these controls.
 */
import { useEffect, useState, type CSSProperties } from 'react';
import { RefreshCw } from 'lucide-react';
import { cssVar } from '../theme';
import { useAiStore } from './aiStore';
import { AI_THINKING_LEVELS, chatTarget, type AiThinkingLevel } from './settings';
import { AI_PROVIDER_IDS, PROVIDER_LABEL } from './providers';
import type { AiProviderId } from '../../cloud/aiRelay';

const THINKING_LABEL: Record<AiThinkingLevel, string> = {
  off: 'Off',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Max (XHigh)',
};

export function AiSettingsPanel() {
  const settings = useAiStore((s) => s.settings);
  const listed = useAiStore((s) => s.listed);
  const listNote = useAiStore((s) => s.listNote);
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
        Show AI chat button
      </label>
      <p style={{ margin: '-8px 0 0 0', fontSize: 12, lineHeight: 1.45, color: cssVar('text-muted') }}>
        Shows the AI sparkle button in the lower-left corner. Keys stay on this device until you turn on cloud sync.
      </p>
      <label style={field}>
        Thinking level
        <select
          aria-label="Thinking level"
          value={settings.thinkingLevel}
          onChange={(event) => setThinkingLevel(event.target.value as AiThinkingLevel)}
          style={input}
        >
          {AI_THINKING_LEVELS.map((level) => (
            <option key={level} value={level}>
              {THINKING_LABEL[level]}
            </option>
          ))}
        </select>
      </label>
      <label style={field}>
        Provider
        <select
          aria-label="AI provider"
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
          checked={settings.syncApiKeys}
          onChange={(event) => setSyncApiKeys(event.target.checked)}
        />
        Sync API keys to cloud
      </label>
      <fieldset style={providerBox}>
        <legend style={legend}>{PROVIDER_LABEL[settings.provider]}</legend>
        <label style={field}>
          API key
          <input
            aria-label={`${PROVIDER_LABEL[settings.provider]} API key`}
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
        <span>Model</span>
        {hasKey ? (
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            style={refreshBtn}
            title={`Fetch available ${label} models from API`}
          >
            <RefreshCw size={11} />
            {loading ? 'Loading…' : 'Refresh'}
          </button>
        ) : null}
      </div>
      {models.length > 0 ? (
        <select
          aria-label={`${label} model`}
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
          <option value={CUSTOM_SENTINEL}>Custom model id…</option>
        </select>
      ) : null}
      {showCustomInput ? (
        <input
          aria-label={models.length > 0 ? `${label} custom model` : `${label} model`}
          value={model}
          placeholder="Model id (e.g. gemini-4-hydrogen)"
          spellCheck={false}
          onChange={(event) => onModel(event.target.value)}
          style={input}
        />
      ) : null}
      {!hasKey ? <span style={noteStyle}>Paste this provider’s key to load its models automatically.</span> : null}
      {hasKey && loading ? (
        <span role="status" style={noteStyle}>
          Checking models…
        </span>
      ) : null}
      {failed ? (
        <span role="status" style={noteStyle}>
          {note} Type a model id if the list stays empty.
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
