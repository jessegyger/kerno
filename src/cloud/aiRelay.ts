/**
 * Provider metadata for BYOK (bring-your-own-key) AI requests.
 */

export const AI_PROVIDER_IDS = ['claude', 'gemini', 'deepseek', 'grok', 'chatgpt'] as const;

export type AiProviderId = (typeof AI_PROVIDER_IDS)[number];

export const AI_RELAY_HOSTS: Record<AiProviderId, string> = {
  claude: 'api.anthropic.com',
  gemini: 'generativelanguage.googleapis.com',
  deepseek: 'api.deepseek.com',
  grok: 'api.x.ai',
  chatgpt: 'api.openai.com',
};

export function isAiProviderId(value: string): value is AiProviderId {
  return (AI_PROVIDER_IDS as readonly string[]).includes(value);
}

/** A path on the provider's own host. Rejects anything that could leave that host. */
export function aiRelayTarget(provider: string, path: string): { host: string; path: string } | null {
  if (!isAiProviderId(provider)) return null;
  if (!path.startsWith('/') || path.startsWith('//')) return null;
  if (path.includes('..') || path.includes('\\') || path.includes('@') || /[\s]/.test(path)) return null;
  return { host: AI_RELAY_HOSTS[provider], path };
}
