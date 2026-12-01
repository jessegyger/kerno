import { describe, expect, it } from 'vitest';
import { preferenceSyncBody } from '../../cloud/plans';
import {
  aiSyncSlice,
  defaultAiSettings,
  hasSavedKey,
  chatTarget,
  loadAiSettings,
  mergeAiSync,
  saveAiSettings,
  shouldOpenAiSettings,
} from './settings';

function memory() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}

describe('AI settings on this device', () => {
  it('keeps API keys out of the sync payload until sync is turned on', () => {
    const settings = defaultAiSettings();
    settings.keys.claude = 'sk-local';
    settings.syncApiKeys = false;
    expect(aiSyncSlice(settings).apiKeys).toBeUndefined();
    expect(hasSavedKey(settings)).toBe(true);

    const stored = preferenceSyncBody({
      updatedAt: '2026-11-19T00:00:00.000Z',
      ai: { ...aiSyncSlice(settings), apiKeys: { claude: 'sk-local' } },
    });
    expect(stored.ai?.apiKeys).toBeUndefined();
    expect(JSON.stringify(stored)).not.toContain('sk-local');
  });

  it('sends keys only after sync is turned on, and a cloud payload without keys leaves local keys', () => {
    const settings = defaultAiSettings();
    settings.keys.gemini = 'gem-key';
    settings.syncApiKeys = true;
    const slice = aiSyncSlice(settings);
    expect(slice.apiKeys).toEqual({ gemini: 'gem-key' });
    const stored = preferenceSyncBody({ updatedAt: '2026-11-19T00:00:00.000Z', ai: slice });
    expect(stored.ai?.apiKeys).toEqual({ gemini: 'gem-key' });

    const merged = mergeAiSync(settings, {
      provider: 'grok',
      thinking: false,
      syncApiKeys: false,
      models: { grok: 'grok-3' },
    });
    expect(merged.provider).toBe('gemini');
    expect(merged.thinking).toBe(false);
    expect(merged.keys.gemini).toBe('gem-key');
    expect(merged.models.grok).toBe('grok-3');
  });

  it('sends a saved DeepSeek key even when the picker still says Claude', () => {
    const settings = defaultAiSettings();
    settings.provider = 'claude';
    settings.keys.deepseek = 'sk-deepseek';
    settings.models.deepseek = 'deepseek-chat';
    expect(chatTarget(settings)).toEqual({
      provider: 'deepseek',
      key: 'sk-deepseek',
      model: 'deepseek-chat',
    });
    const cloud = mergeAiSync(settings, { provider: 'claude', syncApiKeys: false });
    expect(cloud.provider).toBe('deepseek');
    expect(cloud.keys.deepseek).toBe('sk-deepseek');
  });

  it('round-trips keys in local storage', () => {
    const store = memory();
    const settings = defaultAiSettings();
    settings.keys.chatgpt = 'sk-test';
    settings.provider = 'chatgpt';
    saveAiSettings(settings, store);
    const loaded = loadAiSettings(store);
    expect(loaded.keys.chatgpt).toBe('sk-test');
    expect(loaded.provider).toBe('chatgpt');
    expect(loaded.syncApiKeys).toBe(false);
    expect(loaded.models.claude).toBe('');
  });

  it('opens Settings only when no key exists, and never while typing', () => {
    expect(shouldOpenAiSettings(false, 'open')).toBe(true);
    expect(shouldOpenAiSettings(false, 'send')).toBe(true);
    expect(shouldOpenAiSettings(false, 'type')).toBe(false);
    expect(shouldOpenAiSettings(true, 'open')).toBe(false);
    expect(shouldOpenAiSettings(true, 'send')).toBe(false);
    expect(shouldOpenAiSettings(true, 'type')).toBe(false);
  });
});
