/**
 * Claude, Gemini, DeepSeek, Grok, and ChatGPT.
 * Each lists its own models after a key is saved. A failed list is reported, not replaced.
 * The browser calls the provider directly. If the browser blocks that, the
 * request is relayed and the key is not stored.
 */
import { AI_PROVIDER_IDS, AI_RELAY_HOSTS, type AiProviderId } from '../../cloud/aiRelay';
import type { AiThinkingLevel } from '../../cloud/plans';
import { providerSupportsImages, toImageDataUrl, type AiImageAttachment } from './images';
import { openProviderStream } from './stream';
import { toolAliases } from './toolNames';

export type { AiProviderId };

export const PROVIDER_LABEL: Record<AiProviderId, string> = {
  claude: 'Claude',
  gemini: 'Gemini',
  deepseek: 'DeepSeek',
  grok: 'Grok',
  chatgpt: 'ChatGPT',
};

const NON_CHAT = /embed|whisper|dall-e|dalle|tts|transcribe|moderation|imagen|image|audio|realtime|\baqa\b|veo|lyria|nano-banana|robotics|computer-use|deep-research|sora|\blive(?:-|$)/i;

const GEMINI_UNUSABLE = /^(?:gemma|learnlm|imagen|veo|lyria|nano-banana|text-|chat-|embedding-|aqa|deep-research)|^gemini-1\.0|vision/i;

function geminiModelRank(id: string): [number, number, number] {
  const ver = /^gemini-(\d+)(?:\.(\d+))?/i.exec(id);
  const majorMinor = ver
    ? Number(ver[1]) * 100 + (ver[2] ? Number(ver[2]) * 10 : 0)
    : /latest/i.test(id)
      ? 255
      : 0;
  // Prefer primary aliases over dated snapshots (-001, -05-06, -exp-)
  const isDated = /-\d{3}$|-\d{2}-\d{2}|-exp\b/i.test(id) ? 0 : 1;
  // Prefer flagship/pro/hydrogen over flash-lite
  const tier = /pro|hydrogen|ultra/i.test(id) ? 3 : /flash-lite|lite/i.test(id) ? 1 : 2;
  return [majorMinor, isDated, tier];
}

/** Models returned for this key. A failed or empty query yields nothing. */
export function modelChoices(listed: string[] | null): string[] {
  if (!listed) return [];
  const live = listed.map((id) => id.trim()).filter((id) => id.length > 0 && !id.includes('/'));
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const id of live) {
    if (NON_CHAT.test(id) || seen.has(id)) continue;
    seen.add(id);
    unique.push(id);
  }
  const allGemini = unique.length > 1 && unique.every((id) => /^gemini-/i.test(id));
  if (allGemini) {
    unique.sort((a, b) => {
      const ra = geminiModelRank(a);
      const rb = geminiModelRank(b);
      if (ra[0] !== rb[0]) return rb[0] - ra[0];
      if (ra[1] !== rb[1]) return rb[1] - ra[1];
      if (ra[2] !== rb[2]) return rb[2] - ra[2];
      return a.localeCompare(b);
    });
  }
  return unique.slice(0, 200);
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: unknown;
}

export interface ChatTool {
  name: string;
  description: string;
  parameters: unknown;
}

export interface TranscriptMessage {
  role: 'user' | 'assistant' | 'tool';
  text: string;
  images?: AiImageAttachment[];
  thinking?: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  toolName?: string;
  replay?: unknown;
}

export interface ModelTurn {
  text: string;
  thinking?: string;
  toolCalls: ToolCall[];
  replay?: unknown;
  finishReason?: string;
  finishMessage?: string;
  streamError?: string;
  blockReason?: string;
  chunkCount?: number;
  partKeys?: string[];
}

export interface ProviderRequest {
  provider: AiProviderId;
  path: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: string;
}

export function providerHeaders(provider: AiProviderId, apiKey: string, hasBody: boolean): Record<string, string> {
  const headers: Record<string, string> = {};
  if (hasBody) headers['content-type'] = 'application/json';
  if (provider === 'claude') {
    headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
    headers['anthropic-dangerous-direct-browser-access'] = 'true';
  } else if (provider === 'gemini') {
    headers['x-goog-api-key'] = apiKey;
  } else {
    headers.authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

export function modelListPath(provider: AiProviderId): string {
  if (provider === 'claude') return '/v1/models?limit=100';
  if (provider === 'gemini') return '/v1beta/models?pageSize=1000';
  if (provider === 'deepseek') return '/models';
  if (provider === 'grok') return '/v1/models';
  return '/v1/models';
}

function chatPath(provider: AiProviderId, model: string): string {
  if (provider === 'claude') return '/v1/messages';
  if (provider === 'gemini') return `/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
  if (provider === 'deepseek') return '/chat/completions';
  if (provider === 'grok') return '/v1/chat/completions';
  return '/v1/chat/completions';
}

export function providerErrorMessage(text: string, apiKey: string): string {
  let message = text.trim();
  try {
    const json = JSON.parse(text) as { error?: { message?: string }; message?: string };
    if (typeof json.error?.message === 'string') message = json.error.message;
    else if (typeof json.message === 'string') message = json.message;
  } catch {
    // The body was not JSON.
  }
  if (apiKey) message = message.split(apiKey).join('…');
  if (!message) return 'The model request failed.';
  return message.length > 280 ? `${message.slice(0, 280)}…` : message;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

export function parseListedModels(provider: AiProviderId, payload: unknown): string[] {
  const root = asRecord(payload);
  if (!root) return [];
  if (provider === 'gemini') {
    const models = Array.isArray(root.models) ? root.models : [];
    const ids: string[] = [];
    for (const entry of models) {
      const row = asRecord(entry);
      if (!row || typeof row.name !== 'string') continue;
      const methods = Array.isArray(row.supportedGenerationMethods) ? row.supportedGenerationMethods : null;
      if (methods && !methods.includes('generateContent')) continue;
      const name = row.name.replace(/^models\//, '');
      if (!name || name.includes('/')) continue;
      if (GEMINI_UNUSABLE.test(name) || NON_CHAT.test(name)) continue;
      ids.push(name);
    }
    return ids;
  }
  const data = Array.isArray(root.data) ? root.data : [];
  const ids: string[] = [];
  for (const entry of data) {
    const row = asRecord(entry);
    if (!row || typeof row.id !== 'string') continue;
    if (row.id && !row.id.includes('/')) ids.push(row.id);
  }
  return ids;
}

function clip(text: string): string {
  return text.length > 6000 ? `${text.slice(0, 6000)}…` : text;
}

function replayHasToolCall(replay: unknown): boolean {
  if (!Array.isArray(replay)) return false;
  for (const entry of replay) {
    const part = asRecord(entry);
    if (!part) continue;
    if (part.functionCall || part.function_call || part.type === 'tool_use') return true;
  }
  return false;
}

function stripReplayToolCalls(message: TranscriptMessage): TranscriptMessage {
  if (message.replay === undefined || !replayHasToolCall(message.replay)) return message;
  return { ...message, replay: undefined };
}

/**
 * Tool results stay attached to the assistant tool_calls that produced them.
 * A later user turn never starts on, or contains, an orphan tool message or
 * unanswered replay functionCall.
 */
export function pairedTranscript(messages: TranscriptMessage[]): TranscriptMessage[] {
  const out: TranscriptMessage[] = [];
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (message.role === 'tool') continue;
    if (message.role === 'user') {
      out.push(message);
      continue;
    }
    const calls = message.toolCalls ?? [];
    if (calls.length === 0) {
      out.push(stripReplayToolCalls(message));
      continue;
    }
    const wanted = new Set(calls.map((call) => call.id));
    const tools: TranscriptMessage[] = [];
    let next = index + 1;
    while (next < messages.length && messages[next].role === 'tool') {
      const tool = messages[next];
      if (tool.toolCallId && wanted.has(tool.toolCallId) && !tools.some((item) => item.toolCallId === tool.toolCallId)) {
        tools.push(tool);
      }
      next += 1;
    }
    const answered = new Set(tools.map((tool) => tool.toolCallId));
    const kept = calls.filter((call) => answered.has(call.id));
    if (kept.length === 0) {
      if (message.text.trim()) out.push({ ...message, toolCalls: undefined, replay: undefined });
    } else if (kept.length < calls.length) {
      out.push({ ...message, toolCalls: kept, replay: undefined });
      out.push(...tools);
    } else {
      out.push({ ...message, toolCalls: kept });
      out.push(...tools);
    }
    index = next - 1;
  }
  const firstUser = out.findIndex((m) => m.role === 'user');
  if (firstUser < 0) return [];
  return firstUser > 0 ? out.slice(firstUser) : out;
}

/**
 * Keep the most recent messages for context while preserving a leading user turn
 * so long multi-round tool sessions never slice off the prompt and orphan tool calls.
 */
export function trimTranscript(messages: TranscriptMessage[], maxMessages = 30): TranscriptMessage[] {
  if (messages.length <= maxMessages) return messages;
  const start = messages.length - maxMessages;
  const tail = messages.slice(start);
  if (tail.some((m) => m.role === 'user')) {
    const firstUserInTail = tail.findIndex((m) => m.role === 'user');
    return tail.slice(firstUserInTail);
  }
  // Entire tail is from a single long turn; anchor it with the most recent user message before the cut.
  let lastUserBefore = -1;
  for (let i = start - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === 'user') {
      lastUserBefore = i;
      break;
    }
  }
  if (lastUserBefore < 0) return [];
  return [messages[lastUserBefore]!, ...tail];
}

function openAiMessages(
  system: string,
  messages: TranscriptMessage[],
  reasoning = false,
  allowImages = true,
): unknown[] {
  const out: unknown[] = [{ role: 'system', content: system }];
  let index = 0;
  while (index < messages.length) {
    const message = messages[index]!;
    if (message.role === 'user') {
      if (allowImages && message.images && message.images.length > 0) {
        const content: unknown[] = [];
        if (message.text) content.push({ type: 'text', text: message.text });
        for (const img of message.images) {
          content.push({ type: 'image_url', image_url: { url: toImageDataUrl(img) } });
        }
        out.push({ role: 'user', content });
      } else {
        out.push({ role: 'user', content: message.text });
      }
      index += 1;
      continue;
    }
    if (message.role === 'tool') {
      const toolImages: AiImageAttachment[] = [];
      while (index < messages.length && messages[index]!.role === 'tool') {
        const tool = messages[index]!;
        out.push({ role: 'tool', tool_call_id: tool.toolCallId ?? '', content: tool.text });
        if (allowImages && tool.images?.length) toolImages.push(...tool.images);
        index += 1;
      }
      if (toolImages.length > 0) {
        out.push({
          role: 'user',
          content: [
            { type: 'text', text: 'Attached image(s) returned by the previous tool call.' },
            ...toolImages.map((img) => ({
              type: 'image_url',
              image_url: { url: toImageDataUrl(img) },
            })),
          ],
        });
      }
      continue;
    }
    const row: Record<string, unknown> = { role: 'assistant', content: message.text || null };
    if (reasoning && (message.thinking || (message.toolCalls && message.toolCalls.length > 0))) {
      row.reasoning_content = message.thinking ?? '';
    }
    if (message.toolCalls && message.toolCalls.length > 0) {
      row.tool_calls = message.toolCalls.map((call) => ({
        id: call.id,
        type: 'function',
        function: { name: call.name, arguments: JSON.stringify(call.arguments ?? {}) },
      }));
    }
    out.push(row);
    index += 1;
  }
  return out;
}

function claudeImageBlock(img: AiImageAttachment): Record<string, unknown> {
  return {
    type: 'image',
    source: {
      type: 'base64',
      media_type: img.mimeType,
      data: img.data,
    },
  };
}

function claudeMessages(messages: TranscriptMessage[], thinking: boolean): unknown[] {
  const out: Array<{ role: string; content: unknown }> = [];
  let index = 0;
  while (index < messages.length) {
    const message = messages[index];
    if (message.role === 'user') {
      if (message.images && message.images.length > 0) {
        const content: unknown[] = message.images.map(claudeImageBlock);
        if (message.text) content.push({ type: 'text', text: message.text });
        out.push({ role: 'user', content });
      } else {
        out.push({ role: 'user', content: message.text });
      }
      index += 1;
      continue;
    }
    if (message.role === 'assistant') {
      const blocks = Array.isArray(thinking && message.replay ? message.replay : null)
        ? (message.replay as unknown[])
        : claudeAssistantContent(message);
      const prev = out[out.length - 1];
      if (prev && prev.role === 'assistant' && Array.isArray(prev.content)) {
        prev.content = [...prev.content, ...blocks];
      } else {
        out.push({ role: 'assistant', content: blocks });
      }
      index += 1;
      continue;
    }
    const blocks: unknown[] = [];
    while (index < messages.length && messages[index].role === 'tool') {
      const tool = messages[index];
      const content: unknown =
        tool.images && tool.images.length > 0
          ? [{ type: 'text', text: tool.text }, ...tool.images.map(claudeImageBlock)]
          : tool.text;
      blocks.push({
        type: 'tool_result',
        tool_use_id: tool.toolCallId ?? '',
        content,
      });
      index += 1;
    }
    out.push({ role: 'user', content: blocks });
  }
  return out;
}

function claudeAssistantContent(message: TranscriptMessage): unknown[] {
  const content: unknown[] = [];
  if (message.text) content.push({ type: 'text', text: message.text });
  for (const call of message.toolCalls ?? []) {
    content.push({ type: 'tool_use', id: call.id, name: call.name, input: call.arguments ?? {} });
  }
  if (content.length === 0) content.push({ type: 'text', text: '' });
  return content;
}

/**
 * Converts JSON Schema 2020-12 (from zodToJsonSchema) into strict Gemini OpenAPI 3.0 Schema.
 * Strips unsupported fields like `prefixItems`, `const`, `additionalProperties`, `propertyNames`,
 * and `{ type: 'null' }` branches so Gemini function declarations never reject valid CAD tool schemas.
 */
export function sanitizeGeminiSchema(schema: unknown): Record<string, unknown> {
  const src = asRecord(schema);
  if (!src) return { type: 'string' };

  const description = typeof src.description === 'string' ? src.description : undefined;
  const format = typeof src.format === 'string' ? src.format : undefined;
  const baseMeta = {
    ...(description ? { description } : {}),
    ...(format ? { format } : {}),
  };

  // ZodLiteral: { const: val, type } -> Gemini enum (string) or primitive type
  if ('const' in src) {
    const val = src.const;
    if (typeof val === 'string') return { type: 'string', enum: [val], ...baseMeta };
    if (typeof val === 'number') return { type: 'number', ...baseMeta };
    if (typeof val === 'boolean') return { type: 'boolean', ...baseMeta };
    return { type: 'string', ...baseMeta };
  }

  // ZodUnion / ZodNullable / ZodAny: { anyOf: [...] }
  if (Array.isArray(src.anyOf)) {
    let nullable = src.nullable === true;
    const branches: Record<string, unknown>[] = [];
    const seen = new Set<string>();
    for (const rawBranch of src.anyOf) {
      const b = asRecord(rawBranch);
      if (b && b.type === 'null') {
        nullable = true;
        continue;
      }
      const clean = sanitizeGeminiSchema(rawBranch);
      const key = JSON.stringify(clean);
      if (!seen.has(key)) {
        seen.add(key);
        branches.push(clean);
      }
    }
    if (branches.length === 0) {
      return { type: 'string', ...(nullable ? { nullable: true } : {}), ...baseMeta };
    }
    if (branches.length === 1) {
      return { ...branches[0], ...(nullable ? { nullable: true } : {}), ...baseMeta };
    }
    return { anyOf: branches, ...(nullable ? { nullable: true } : {}), ...baseMeta };
  }

  // ZodEnum / ZodNativeEnum
  if (Array.isArray(src.enum)) {
    const allStrings = src.enum.every((v) => typeof v === 'string');
    if (allStrings && src.enum.length > 0) {
      return { type: 'string', enum: [...src.enum], ...baseMeta };
    }
    const allNumbers = src.enum.every((v) => typeof v === 'number');
    if (allNumbers) return { type: 'number', ...baseMeta };
    return { type: 'string', enum: src.enum.map(String), ...baseMeta };
  }

  const rawType = typeof src.type === 'string' ? src.type : undefined;

  // ZodTuple / ZodArray
  if (rawType === 'array' || Array.isArray(src.prefixItems)) {
    let items: Record<string, unknown>;
    if (Array.isArray(src.prefixItems) && src.prefixItems.length > 0) {
      const uniq: Record<string, unknown>[] = [];
      const seen = new Set<string>();
      for (const entry of src.prefixItems) {
        const clean = sanitizeGeminiSchema(entry);
        const key = JSON.stringify(clean);
        if (!seen.has(key)) {
          seen.add(key);
          uniq.push(clean);
        }
      }
      items = uniq.length === 1 ? uniq[0]! : { anyOf: uniq };
    } else if (src.items) {
      items = sanitizeGeminiSchema(src.items);
    } else {
      items = { type: 'string' };
    }
    return {
      type: 'array',
      items,
      ...(typeof src.minItems === 'number' ? { minItems: src.minItems } : {}),
      ...(typeof src.maxItems === 'number' ? { maxItems: src.maxItems } : {}),
      ...(src.nullable === true ? { nullable: true } : {}),
      ...baseMeta,
    };
  }

  // ZodObject / ZodRecord
  if (rawType === 'object' || asRecord(src.properties)) {
    const rawProps = asRecord(src.properties);
    const properties: Record<string, unknown> = {};
    if (rawProps) {
      for (const [k, v] of Object.entries(rawProps)) {
        properties[k] = sanitizeGeminiSchema(v);
      }
    }
    const propKeys = Object.keys(properties);
    const required = Array.isArray(src.required)
      ? src.required.filter((k): k is string => typeof k === 'string' && propKeys.includes(k))
      : [];
    return {
      type: 'object',
      ...(propKeys.length > 0 ? { properties } : {}),
      ...(required.length > 0 ? { required } : {}),
      ...(src.nullable === true ? { nullable: true } : {}),
      ...baseMeta,
    };
  }

  if (rawType === 'string' || rawType === 'number' || rawType === 'integer' || rawType === 'boolean') {
    return {
      type: rawType,
      ...(typeof src.minimum === 'number' ? { minimum: src.minimum } : {}),
      ...(typeof src.maximum === 'number' ? { maximum: src.maximum } : {}),
      ...(src.nullable === true ? { nullable: true } : {}),
      ...baseMeta,
    };
  }

  if (rawType === 'null') {
    return { type: 'string', nullable: true, ...baseMeta };
  }

  return { type: 'string', ...baseMeta };
}

function geminiReplayParts(
  replay: unknown,
  toProviderName: (name: string) => string,
  allowFunctionCalls: boolean,
): unknown[] | null {
  if (!Array.isArray(replay) || replay.length === 0) return null;
  const out: unknown[] = [];
  for (const entry of replay) {
    const part = asRecord(entry);
    if (!part) continue;
    const call = asRecord(part.functionCall) ?? asRecord(part.function_call);
    if (call && typeof call.name === 'string') {
      if (!allowFunctionCalls) continue;
      out.push({
        ...part,
        functionCall: { ...call, name: toProviderName(call.name) },
      });
    } else if (typeof part.text === 'string' || typeof part.thoughtSignature === 'string') {
      out.push({ ...part });
    }
  }
  return out.length > 0 ? out : null;
}

function geminiContents(messages: TranscriptMessage[], toProviderName: (name: string) => string): unknown[] {
  const contents: { role: string; parts: unknown[] }[] = [];
  let index = 0;
  while (index < messages.length) {
    const message = messages[index]!;
    if (message.role === 'user') {
      const parts: unknown[] = [];
      for (const img of message.images ?? []) {
        parts.push({ inlineData: { mimeType: img.mimeType, data: img.data } });
      }
      if (message.text || parts.length === 0) parts.push({ text: message.text });
      contents.push({ role: 'user', parts });
      index += 1;
      continue;
    }
    if (message.role === 'assistant') {
      const hasCalls = (message.toolCalls?.length ?? 0) > 0;
      const replayed = geminiReplayParts(message.replay, toProviderName, hasCalls);
      const parts: unknown[] = replayed ?? [];
      if (!replayed) {
        if (message.text) parts.push({ text: message.text });
        for (const call of message.toolCalls ?? []) {
          parts.push({ functionCall: { name: call.name, args: call.arguments ?? {} } });
        }
        if (parts.length === 0) parts.push({ text: '' });
      }
      const prev = contents[contents.length - 1];
      if (prev && prev.role === 'model') {
        prev.parts.push(...parts);
      } else {
        contents.push({ role: 'model', parts });
      }
      index += 1;
      continue;
    }
    // Group consecutive tool responses into a single 'user' turn (required by Gemini API for parallel calls)
    const parts: unknown[] = [];
    const toolImages: AiImageAttachment[] = [];
    while (index < messages.length && messages[index]!.role === 'tool') {
      const tool = messages[index]!;
      parts.push({
        functionResponse: {
          name: tool.toolName ?? 'tool',
          response: { result: tool.text },
        },
      });
      if (tool.images?.length) toolImages.push(...tool.images);
      index += 1;
    }
    for (const img of toolImages) {
      parts.push({ inlineData: { mimeType: img.mimeType, data: img.data } });
    }
    contents.push({ role: 'user', parts });
  }
  return contents;
}

function effectiveThinkingLevel(thinking: boolean, level?: AiThinkingLevel): AiThinkingLevel {
  if (!thinking || level === 'off') return 'off';
  return level ?? 'medium';
}

function geminiThinkingConfig(model: string, level: AiThinkingLevel): Record<string, unknown> | null {
  if (level === 'off') return null;
  // Legacy Gemini 1.x and 2.0 (non-thinking) do not accept thinkingConfig
  if (/^gemini-(1\.|2\.0)/i.test(model) && !/thinking/i.test(model)) return null;
  // Gemini 2.5 uses numeric thinkingBudget
  if (/^gemini-2\.5/i.test(model)) {
    const budgetMap: Record<Exclude<AiThinkingLevel, 'off'>, number> = {
      minimal: 512,
      low: 1024,
      medium: 4096,
      high: 12288,
      xhigh: 24576,
    };
    return { thinkingBudget: budgetMap[level], includeThoughts: true };
  }
  // Gemini 3, Gemini 4 (e.g. gemini-4-hydrogen), and newer use thinkingLevel
  return { thinkingLevel: level.toUpperCase(), includeThoughts: true };
}

function claudeThinkingBudget(level: Exclude<AiThinkingLevel, 'off'>): { budget_tokens: number; max_tokens: number } {
  switch (level) {
    case 'minimal':
    case 'low':
      return { budget_tokens: 1024, max_tokens: 6000 };
    case 'medium':
      return { budget_tokens: 4096, max_tokens: 10000 };
    case 'high':
      return { budget_tokens: 10240, max_tokens: 16000 };
    case 'xhigh':
      return { budget_tokens: 20480, max_tokens: 28000 };
  }
}

function openAiReasoningEffort(level: Exclude<AiThinkingLevel, 'off'>): 'low' | 'medium' | 'high' {
  if (level === 'minimal' || level === 'low') return 'low';
  if (level === 'high' || level === 'xhigh') return 'high';
  return 'medium';
}

function providerFacing(tools: ChatTool[], messages: TranscriptMessage[]): {
  tools: ChatTool[];
  messages: TranscriptMessage[];
  toProviderName: (name: string) => string;
} {
  const aliases = toolAliases(tools.map((tool) => tool.name));
  return {
    toProviderName: aliases.toProvider,
    tools: tools.map((tool) => ({ ...tool, name: aliases.toProvider(tool.name) })),
    messages: messages.map((message) => ({
      ...message,
      ...(message.toolName ? { toolName: aliases.toProvider(message.toolName) } : {}),
      ...(message.toolCalls
        ? {
            toolCalls: message.toolCalls.map((call) => ({ ...call, name: aliases.toProvider(call.name) })),
          }
        : {}),
    })),
  };
}

export function buildChatRequest(input: {
  provider: AiProviderId;
  model: string;
  apiKey: string;
  system: string;
  messages: TranscriptMessage[];
  tools: ChatTool[];
  thinking: boolean;
  thinkingLevel?: AiThinkingLevel;
  geminiLegacySchema?: boolean;
  temperature?: number;
  omitMaxOutputTokens?: boolean;
}): ProviderRequest {
  const { provider, model, apiKey, system } = input;
  const level = effectiveThinkingLevel(input.thinking, input.thinkingLevel);
  const thinking = level !== 'off';
  const { tools, messages, toProviderName } = providerFacing(input.tools, pairedTranscript(input.messages));
  let body: unknown;
  if (provider === 'claude') {
    const claudeBudget = level !== 'off' ? claudeThinkingBudget(level) : null;
    body = {
      model,
      max_tokens: claudeBudget ? claudeBudget.max_tokens : 4096,
      system,
      messages: claudeMessages(messages, thinking),
      tools: tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.parameters,
      })),
      stream: true,
      ...(claudeBudget ? { thinking: { type: 'enabled', budget_tokens: claudeBudget.budget_tokens } } : {}),
    };
  } else if (provider === 'gemini') {
    const thinkingConfig = geminiThinkingConfig(model, level);
    const useLegacyParams = input.geminiLegacySchema === true || /^gemini-1\./i.test(model);
    const generationConfig: Record<string, unknown> = {
      ...(!input.omitMaxOutputTokens ? { maxOutputTokens: 65536 } : {}),
      ...(typeof input.temperature === 'number' ? { temperature: input.temperature } : {}),
      ...(thinkingConfig ? { thinkingConfig } : {}),
    };
    body = {
      systemInstruction: { parts: [{ text: system }] },
      contents: geminiContents(messages, toProviderName),
      ...(tools.length > 0
        ? {
            tools: [
              {
                functionDeclarations: tools.map((tool) => {
                  if (useLegacyParams) {
                    const params = sanitizeGeminiSchema(tool.parameters);
                    const hasProps = Boolean(
                      asRecord(params.properties) && Object.keys(asRecord(params.properties)!).length > 0,
                    );
                    return {
                      name: tool.name,
                      description: tool.description,
                      ...(hasProps ? { parameters: params } : {}),
                    };
                  }
                  // Gemini v1beta parametersJsonSchema natively supports JSON Schema 2020-12
                  // (prefixItems tuples, anyOf unions, additionalProperties, nullability) with zero loss!
                  const rawObj = asRecord(tool.parameters);
                  const rawProps = asRecord(rawObj?.properties);
                  const hasProps = Boolean(rawProps && Object.keys(rawProps).length > 0);
                  return {
                    name: tool.name,
                    description: tool.description,
                    ...(hasProps ? { parametersJsonSchema: tool.parameters } : {}),
                  };
                }),
              },
            ],
          }
        : {}),
      ...(Object.keys(generationConfig).length > 0 ? { generationConfig } : {}),
    };
  } else {
    const payload: Record<string, unknown> = {
      model,
      messages: openAiMessages(system, messages, provider === 'deepseek', providerSupportsImages(provider)),
      stream: true,
      tools: tools.map((tool) => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        },
      })),
    };
    if (level !== 'off' && provider === 'chatgpt' && /^(o\d|gpt-5)/.test(model)) {
      payload.reasoning_effort = openAiReasoningEffort(level);
    }
    if (provider === 'deepseek') payload.thinking = { type: thinking ? 'enabled' : 'disabled' };
    body = payload;
  }
  const json = JSON.stringify(body);
  return {
    provider,
    path: chatPath(provider, model),
    method: 'POST',
    headers: providerHeaders(provider, apiKey, true),
    body: json,
  };
}

function parseArguments(value: unknown): unknown {
  if (typeof value !== 'string') return value ?? {};
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return {};
  }
}

export function parseModelTurn(provider: AiProviderId, payload: unknown): ModelTurn {
  const root = asRecord(payload);
  if (!root) return { text: '', toolCalls: [] };
  if (provider === 'claude') {
    const content = Array.isArray(root.content) ? root.content : [];
    const texts: string[] = [];
    const thoughts: string[] = [];
    const toolCalls: ToolCall[] = [];
    for (const entry of content) {
      const block = asRecord(entry);
      if (!block) continue;
      if (block.type === 'text' && typeof block.text === 'string') texts.push(block.text);
      if (block.type === 'thinking' && typeof block.thinking === 'string') thoughts.push(block.thinking);
      if (block.type === 'tool_use' && typeof block.name === 'string') {
        toolCalls.push({
          id: typeof block.id === 'string' ? block.id : `tool_${toolCalls.length}`,
          name: block.name,
          arguments: block.input ?? {},
        });
      }
    }
    return {
      text: texts.join('\n').trim(),
      ...(thoughts.length > 0 ? { thinking: thoughts.join('\n').trim() } : {}),
      toolCalls,
      replay: content,
    };
  }
  if (provider === 'gemini') {
    const candidates = Array.isArray(root.candidates) ? root.candidates : [];
    const first = asRecord(candidates[0]);
    const content = asRecord(first?.content);
    const parts = Array.isArray(content?.parts) ? content.parts : [];
    const texts: string[] = [];
    const thoughts: string[] = [];
    const toolCalls: ToolCall[] = [];
    for (const entry of parts) {
      const part = asRecord(entry);
      if (!part) continue;
      if (typeof part.text === 'string') {
        if (part.thought === true) thoughts.push(part.text);
        else texts.push(part.text);
      }
      const call = asRecord(part.functionCall);
      if (call && typeof call.name === 'string') {
        toolCalls.push({
          id: `gem_${toolCalls.length}_${call.name}`,
          name: call.name,
          arguments: call.args ?? {},
        });
      }
    }
    const finishReason = typeof first?.finishReason === 'string' && first.finishReason ? first.finishReason : undefined;
    const finishMessage = typeof first?.finishMessage === 'string' && first.finishMessage ? first.finishMessage : undefined;
    return {
      text: texts.join('\n').trim(),
      ...(thoughts.length > 0 ? { thinking: thoughts.join('\n').trim() } : {}),
      toolCalls,
      ...(parts.length > 0 ? { replay: parts } : {}),
      ...(finishReason ? { finishReason } : {}),
      ...(finishMessage ? { finishMessage } : {}),
    };
  }
  const choices = Array.isArray(root.choices) ? root.choices : [];
  const message = asRecord(asRecord(choices[0])?.message);
  const text = typeof message?.content === 'string' ? message.content.trim() : '';
  const reasoning = typeof message?.reasoning_content === 'string' ? message.reasoning_content.trim() : '';
  const calls = Array.isArray(message?.tool_calls) ? message.tool_calls : [];
  const toolCalls: ToolCall[] = [];
  for (const entry of calls) {
    const row = asRecord(entry);
    const fn = asRecord(row?.function);
    if (!fn || typeof fn.name !== 'string') continue;
    toolCalls.push({
      id: typeof row?.id === 'string' ? row.id : `tool_${toolCalls.length}`,
      name: fn.name,
      arguments: parseArguments(fn.arguments),
    });
  }
  return {
    text,
    ...(reasoning ? { thinking: reasoning } : {}),
    toolCalls,
  };
}

function isAbortError(err: unknown): boolean {
  return !!err && typeof err === 'object' && 'name' in err && (err as { name?: string }).name === 'AbortError';
}

async function fetchProviderResponse(
  request: ProviderRequest,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<Response> {
  const host = AI_RELAY_HOSTS[request.provider];
  const url = `https://${host}${request.path}`;
  const init = signal ? { signal } : {};
  try {
    return await fetchImpl(url, {
      method: request.method,
      headers: request.headers,
      body: request.body,
      ...init,
    });
  } catch (err) {
    if (isAbortError(err)) throw err;
    return fetchImpl('/api/ai/relay', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
      ...init,
    });
  }
}

export async function sendToProvider(
  request: ProviderRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<{ status: number; text: string }> {
  const response = await fetchProviderResponse(request, fetchImpl);
  return { status: response.status, text: await response.text() };
}

function turnFromSnapshot(
  snapshot: {
    thinking: string;
    text: string;
    toolCalls: Array<{ id: string; name: string; arguments: string }>;
    replay?: unknown;
    finishReason?: string;
    finishMessage?: string;
    streamError?: string;
    blockReason?: string;
    chunkCount?: number;
    partKeys?: string[];
  },
  commandNames: string[],
  showThinking: boolean,
): ModelTurn {
  const aliases = toolAliases(commandNames);
  const thinking = showThinking ? snapshot.thinking.trim() : '';
  return {
    text: clip(snapshot.text.trim()),
    ...(thinking ? { thinking } : {}),
    toolCalls: snapshot.toolCalls.map((call, index) => ({
      id: call.id || `tool_${index}`,
      name: aliases.toCommand(call.name),
      arguments: parseArguments(call.arguments),
    })),
    ...(snapshot.replay !== undefined ? { replay: snapshot.replay } : {}),
    ...(snapshot.finishReason ? { finishReason: snapshot.finishReason } : {}),
    ...(snapshot.finishMessage ? { finishMessage: snapshot.finishMessage } : {}),
    ...(snapshot.streamError ? { streamError: snapshot.streamError } : {}),
    ...(snapshot.blockReason ? { blockReason: snapshot.blockReason } : {}),
    ...(snapshot.chunkCount !== undefined ? { chunkCount: snapshot.chunkCount } : {}),
    ...(snapshot.partKeys ? { partKeys: snapshot.partKeys } : {}),
  };
}

async function readModelTurn(
  response: Response,
  provider: AiProviderId,
  commandNames: string[],
  showThinking: boolean,
  onDelta?: (partial: { thinking: string; text: string }) => void,
): Promise<ModelTurn> {
  const parser = openProviderStream(provider, showThinking);
  let published = '';
  const publish = (snapshot: { thinking: string; text: string }) => {
    if (!snapshot.thinking && !snapshot.text) return;
    const next = `${snapshot.thinking}\n${snapshot.text}`;
    if (next === published) return;
    published = next;
    onDelta?.({
      thinking: showThinking ? snapshot.thinking : '',
      text: snapshot.text,
    });
  };
  const publishShots = async (shots: Array<{ thinking: string; text: string }>) => {
    for (let index = 0; index < shots.length; index += 1) {
      publish(shots[index]);
      if (shots.length > 1 && index < shots.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
  };
  const reader = response.body?.getReader();
  if (reader) {
    const decoder = new TextDecoder();
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      await publishShots(parser.push(decoder.decode(next.value, { stream: true })));
    }
  } else {
    await publishShots(parser.push(await response.text()));
  }
  const json = parser.jsonBody();
  if (json !== null) {
    let payload: unknown;
    try {
      payload = JSON.parse(json) as unknown;
    } catch {
      throw new Error('The model returned a response that could not be read.');
    }
    const turn = parseModelTurn(provider, payload);
    const visible = {
      thinking: showThinking ? (turn.thinking ?? '') : '',
      text: turn.text,
    };
    publish(visible);
    const aliases = toolAliases(commandNames);
    return {
      text: clip(turn.text),
      ...(visible.thinking ? { thinking: visible.thinking } : {}),
      toolCalls: turn.toolCalls.map((call) => ({ ...call, name: aliases.toCommand(call.name) })),
      ...(turn.replay !== undefined ? { replay: turn.replay } : {}),
      ...(turn.finishReason ? { finishReason: turn.finishReason } : {}),
      ...(turn.finishMessage ? { finishMessage: turn.finishMessage } : {}),
    };
  }
  const snapshot = parser.finish();
  publish(snapshot);
  return turnFromSnapshot(snapshot, commandNames, showThinking);
}

export async function completeWithProvider(
  input: {
    provider: AiProviderId;
    model: string;
    apiKey: string;
    system: string;
    messages: TranscriptMessage[];
    tools: ChatTool[];
    thinking: boolean;
    thinkingLevel?: AiThinkingLevel;
    onDelta?: (partial: { thinking: string; text: string }) => void;
    signal?: AbortSignal;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<ModelTurn> {
  let activeLevel = effectiveThinkingLevel(input.thinking, input.thinkingLevel);
  let geminiLegacySchema = false;
  let omitMaxOutputTokens = false;

  const sendOnce = async (overrides?: { system?: string; temperature?: number }) => {
    const request = buildChatRequest({
      ...input,
      system: overrides?.system ?? input.system,
      thinking: activeLevel !== 'off',
      thinkingLevel: activeLevel,
      geminiLegacySchema,
      omitMaxOutputTokens,
      temperature: overrides?.temperature,
    });
    return fetchProviderResponse(request, fetchImpl, input.signal);
  };

  let response = await sendOnce();
  // Graceful automatic fallback on 400 validation errors (parametersJsonSchema, maxOutputTokens, thinkingLevel)
  for (let attempt = 0; attempt < 3 && response.status >= 400; attempt += 1) {
    const errText = await response.text();
    if (input.provider === 'gemini' && !geminiLegacySchema && /parametersJsonSchema|parameters_json_schema/i.test(errText)) {
      geminiLegacySchema = true;
      response = await sendOnce();
      continue;
    }
    if (input.provider === 'gemini' && !omitMaxOutputTokens && /maxOutputTokens|max_output_tokens/i.test(errText)) {
      omitMaxOutputTokens = true;
      response = await sendOnce();
      continue;
    }
    if (activeLevel !== 'off' && /thinking|reasoning/i.test(errText)) {
      activeLevel = activeLevel === 'xhigh' ? 'high' : activeLevel === 'minimal' ? 'low' : 'off';
      response = await sendOnce();
      continue;
    }
    throw new Error(providerErrorMessage(errText, input.apiKey));
  }
  if (response.status >= 400) {
    throw new Error(providerErrorMessage(await response.text(), input.apiKey));
  }

  let turn = await readModelTurn(
    response,
    input.provider,
    input.tools.map((tool) => tool.name),
    input.thinking && activeLevel !== 'off',
    input.onDelta,
  );

  // Surface in-stream provider errors (e.g. Gemini 503 high demand sent mid-stream)
  if (turn.streamError) {
    throw new Error(providerErrorMessage(turn.streamError, input.apiKey));
  }
  if (turn.blockReason && turn.toolCalls.length === 0 && !turn.text) {
    throw new Error(`Model blocked the request (${turn.blockReason}).`);
  }

  // If Gemini abruptly aborted with MALFORMED_FUNCTION_CALL OR stopped right after thinking with zero output, retry once cleanly
  if (
    input.provider === 'gemini' &&
    turn.toolCalls.length === 0 &&
    !turn.text &&
    (turn.finishReason === 'MALFORMED_FUNCTION_CALL' || turn.finishReason === 'STOP')
  ) {
    const retryResp = await sendOnce({
      system: `${input.system} Immediately call the modeling tools with valid JSON arguments matching the schema; do not end the turn with only thinking.`,
      temperature: 0.2,
    });
    if (retryResp.status < 400) {
      const retried = await readModelTurn(
        retryResp,
        input.provider,
        input.tools.map((tool) => tool.name),
        input.thinking && activeLevel !== 'off',
        input.onDelta,
      );
      if (retried.streamError) throw new Error(providerErrorMessage(retried.streamError, input.apiKey));
      if (retried.toolCalls.length > 0 || retried.text) turn = retried;
    }
  }

  // Never let an empty/dropped Gemini turn silently fall through to "Done."!
  if (input.provider === 'gemini' && turn.toolCalls.length === 0 && !turn.text) {
    if (typeof console !== 'undefined' && typeof console.warn === 'function') {
      console.warn('[Kerno AI] Gemini empty turn:', {
        model: input.model,
        finishReason: turn.finishReason,
        finishMessage: turn.finishMessage,
        chunkCount: turn.chunkCount,
        partKeys: turn.partKeys,
      });
    }
    if (!turn.finishReason) {
      return {
        ...turn,
        text: 'Gemini stream dropped before returning a tool call or reply (likely high server demand — please try again).',
      };
    }
    if (turn.finishReason === 'STOP') {
      return {
        ...turn,
        text: 'Gemini finished thinking without calling any tools or replying — try again or use a lower Thinking level (Low / Med).',
      };
    }
    const detail = turn.finishMessage ? `: ${turn.finishMessage}` : '';
    const hint =
      turn.finishReason === 'MAX_TOKENS'
        ? ' (thinking ran out of output tokens — try a lower Thinking level)'
        : turn.finishReason === 'MALFORMED_FUNCTION_CALL'
          ? ' (the model produced an invalid tool call — try again or lower Thinking level)'
          : '';
    return {
      ...turn,
      text: `Model stopped early (${turn.finishReason}${detail})${hint}.`,
    };
  }

  return turn;
}

export async function listProviderModels(
  provider: AiProviderId,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string[]> {
  const all: string[] = [];
  let pageToken = '';
  const maxPages = provider === 'gemini' ? 5 : 1;
  for (let page = 0; page < maxPages; page += 1) {
    const basePath = modelListPath(provider);
    const path = pageToken ? `${basePath}&pageToken=${encodeURIComponent(pageToken)}` : basePath;
    const response = await sendToProvider(
      {
        provider,
        path,
        method: 'GET',
        headers: providerHeaders(provider, apiKey, false),
      },
      fetchImpl,
    );
    if (response.status >= 400) throw new Error(providerErrorMessage(response.text, apiKey));
    let payload: unknown;
    try {
      payload = JSON.parse(response.text) as unknown;
    } catch {
      throw new Error('The model list could not be read.');
    }
    all.push(...parseListedModels(provider, payload));
    const nextToken = asRecord(payload)?.nextPageToken;
    if (typeof nextToken === 'string' && nextToken.trim()) {
      pageToken = nextToken.trim();
    } else {
      break;
    }
  }
  return all;
}

export { AI_PROVIDER_IDS };
