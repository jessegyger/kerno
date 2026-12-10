/**
 * AI settings live on this device.
 * Cloud preference sync receives provider, model, and thinking choices.
 * API keys are included only after sync is turned on.
 */
import { AI_THINKING_LEVELS, type AiPreferenceSync, type AiThinkingLevel } from '../../cloud/plans';
import { AI_PROVIDER_IDS, type AiProviderId, isAiProviderId } from '../../cloud/aiRelay';

export { AI_THINKING_LEVELS, type AiThinkingLevel };

export function isAiThinkingLevel(value: unknown): value is AiThinkingLevel {
  return typeof value === 'string' && (AI_THINKING_LEVELS as readonly string[]).includes(value);
}

export interface AiSettings {
  enabled: boolean;
  provider: AiProviderId;
  models: Record<AiProviderId, string>;
  keys: Record<AiProviderId, string>;
  thinking: boolean;
  thinkingLevel: AiThinkingLevel;
  syncApiKeys: boolean;
  picking: boolean;
}

export const AI_STORAGE_KEY = 'gcad:ai:v1';

export function emptyKeys(): Record<AiProviderId, string> {
  const keys = {} as Record<AiProviderId, string>;
  for (const id of AI_PROVIDER_IDS) keys[id] = '';
  return keys;
}

export function defaultAiSettings(): AiSettings {
  const models = {} as Record<AiProviderId, string>;
  for (const id of AI_PROVIDER_IDS) models[id] = '';
  return {
    enabled: false,
    provider: 'claude',
    models,
    keys: emptyKeys(),
    thinking: true,
    thinkingLevel: 'medium',
    syncApiKeys: false,
    picking: true,
  };
}

export function hasSavedKey(settings: AiSettings): boolean {
  return AI_PROVIDER_IDS.some((id) => settings.keys[id].trim().length > 0);
}

/**
 * Settings opens when the chat is opened or a message is sent and no key exists.
 * Typing never opens it. A saved key, on any provider, keeps the chat in place.
 */
export function shouldOpenAiSettings(hasKey: boolean, reason: 'open' | 'send' | 'type'): boolean {
  if (hasKey || reason === 'type') return false;
  return reason === 'open' || reason === 'send';
}

export function activeKey(settings: AiSettings): string {
  return settings.keys[settings.provider].trim();
}

export interface ChatTarget {
  provider: AiProviderId;
  key: string;
  model: string;
}

/**
 * Who the chat calls.
 * The picked provider wins when its key is saved.
 * Otherwise a key saved on another provider is used, so a DeepSeek key is not ignored
 * while the picker still says Claude.
 */
export function chatTarget(settings: AiSettings): ChatTarget | null {
  const pickedKey = settings.keys[settings.provider].trim();
  const provider = pickedKey
    ? settings.provider
    : AI_PROVIDER_IDS.find((id) => settings.keys[id].trim());
  if (!provider) return null;
  return {
    provider,
    key: settings.keys[provider].trim(),
    model: settings.models[provider].trim(),
  };
}

function cleanModel(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, 120) : '';
}

export function parseAiSettings(raw: string | null): AiSettings {
  const base = defaultAiSettings();
  if (!raw) return base;
  try {
    const parsed = JSON.parse(raw) as Partial<AiSettings> & { models?: Record<string, unknown>; keys?: Record<string, unknown> };
    if (typeof parsed.enabled === 'boolean') base.enabled = parsed.enabled;
    if (typeof parsed.provider === 'string' && isAiProviderId(parsed.provider)) base.provider = parsed.provider;
    if (typeof parsed.thinking === 'boolean') {
      base.thinking = parsed.thinking;
      base.thinkingLevel = parsed.thinking ? 'medium' : 'off';
    }
    if (isAiThinkingLevel(parsed.thinkingLevel)) {
      base.thinkingLevel = parsed.thinkingLevel;
      base.thinking = parsed.thinkingLevel !== 'off';
    }
    if (typeof parsed.syncApiKeys === 'boolean') base.syncApiKeys = parsed.syncApiKeys;
    if (typeof parsed.picking === 'boolean') base.picking = parsed.picking;
    for (const id of AI_PROVIDER_IDS) {
      const model = cleanModel(parsed.models?.[id]);
      if (model) base.models[id] = model;
      if (typeof parsed.keys?.[id] === 'string') base.keys[id] = parsed.keys[id].slice(0, 400);
    }
    return base;
  } catch {
    return base;
  }
}

export function serializeAiSettings(settings: AiSettings): string {
  return JSON.stringify(settings);
}

export function loadAiSettings(storage: Pick<Storage, 'getItem'> | null): AiSettings {
  if (!storage) return defaultAiSettings();
  try {
    return parseAiSettings(storage.getItem(AI_STORAGE_KEY));
  } catch {
    return defaultAiSettings();
  }
}

export function saveAiSettings(settings: AiSettings, storage: Pick<Storage, 'setItem'> | null): void {
  if (!storage) return;
  try {
    storage.setItem(AI_STORAGE_KEY, serializeAiSettings(settings));
  } catch {
    // Ignore quota and private mode.
  }
}

/** Preference slice. Keys are omitted unless cloud sync of keys is on. */
export function aiSyncSlice(settings: AiSettings): AiPreferenceSync {
  const models: Record<string, string> = {};
  for (const id of AI_PROVIDER_IDS) models[id] = settings.models[id];
  const slice: AiPreferenceSync = {
    provider: settings.provider,
    models,
    thinking: settings.thinking,
    thinkingLevel: settings.thinkingLevel,
    syncApiKeys: settings.syncApiKeys,
  };
  if (settings.syncApiKeys) {
    const apiKeys: Record<string, string> = {};
    for (const id of AI_PROVIDER_IDS) {
      const key = settings.keys[id].trim();
      if (key) apiKeys[id] = key;
    }
    if (Object.keys(apiKeys).length > 0) slice.apiKeys = apiKeys;
  }
  return slice;
}

/** Apply a cloud slice. A payload without keys leaves the keys already on this device. */
export function mergeAiSync(local: AiSettings, incoming: AiPreferenceSync): AiSettings {
  const next: AiSettings = {
    ...local,
    models: { ...local.models },
    keys: { ...local.keys },
  };
  if (typeof incoming.provider === 'string' && isAiProviderId(incoming.provider)) {
    const cloudProvider = incoming.provider;
    const keyed = AI_PROVIDER_IDS.filter((id) => next.keys[id].trim());
    if (keyed.length === 0 || next.keys[cloudProvider].trim()) next.provider = cloudProvider;
    else if (!next.keys[next.provider].trim()) next.provider = keyed[0];
  }
  if (typeof incoming.thinking === 'boolean') {
    next.thinking = incoming.thinking;
    if (!isAiThinkingLevel(incoming.thinkingLevel)) {
      next.thinkingLevel = incoming.thinking ? (next.thinkingLevel === 'off' ? 'medium' : next.thinkingLevel) : 'off';
    }
  }
  if (isAiThinkingLevel(incoming.thinkingLevel)) {
    next.thinkingLevel = incoming.thinkingLevel;
    next.thinking = incoming.thinkingLevel !== 'off';
  }
  if (typeof incoming.syncApiKeys === 'boolean') next.syncApiKeys = incoming.syncApiKeys;
  if (incoming.models) {
    for (const id of AI_PROVIDER_IDS) {
      const model = cleanModel(incoming.models[id]);
      if (model) next.models[id] = model;
    }
  }
  if (incoming.syncApiKeys === true && incoming.apiKeys) {
    for (const id of AI_PROVIDER_IDS) {
      const key = incoming.apiKeys[id];
      if (typeof key === 'string') next.keys[id] = key.slice(0, 400);
    }
  }
  return next;
}
