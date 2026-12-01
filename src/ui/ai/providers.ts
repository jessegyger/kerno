/**
 * Claude, Gemini, DeepSeek, Grok, and ChatGPT.
 * Each lists its own models after a key is saved. A failed list is reported, not replaced.
 * The browser calls the provider directly. If the browser blocks that, the
 * request is relayed and the key is not stored.
 */
import { AI_PROVIDER_IDS, AI_RELAY_HOSTS, type AiProviderId } from '../../cloud/aiRelay';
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

const NON_CHAT = /embed|whisper|dall-e|dalle|tts|transcribe|moderation|imagen|image|audio|realtime|\baqa\b|veo/i;

/** Models returned for this key. A failed or empty query yields nothing. */
export function modelChoices(listed: string[] | null): string[] {
  if (!listed) return [];
  const live = listed.map((id) => id.trim()).filter((id) => id.length > 0 && !id.includes('/'));
  return live.filter((id) => !NON_CHAT.test(id)).slice(0, 80);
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
  if (provider === 'gemini') return '/v1beta/models?pageSize=100';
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
      if (name && !name.includes('/')) ids.push(name);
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

/**
 * Tool results stay attached to the assistant tool_calls that produced them.
 * A later user turn never starts on, or contains, an orphan tool message.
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
      out.push(message);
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
      if (message.text.trim()) out.push({ ...message, toolCalls: undefined });
    } else {
      out.push({ ...message, toolCalls: kept });
      out.push(...tools);
    }
    index = next - 1;
  }
  return out;
}

function openAiMessages(system: string, messages: TranscriptMessage[], reasoning = false): unknown[] {
  const out: unknown[] = [{ role: 'system', content: system }];
  for (const message of messages) {
    if (message.role === 'user') out.push({ role: 'user', content: message.text });
    else if (message.role === 'tool') {
      out.push({ role: 'tool', tool_call_id: message.toolCallId ?? '', content: message.text });
    } else {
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
    }
  }
  return out;
}

function claudeMessages(messages: TranscriptMessage[], thinking: boolean): unknown[] {
  const out: unknown[] = [];
  let index = 0;
  while (index < messages.length) {
    const message = messages[index];
    if (message.role === 'user') {
      out.push({ role: 'user', content: message.text });
      index += 1;
      continue;
    }
    if (message.role === 'assistant') {
      out.push({
        role: 'assistant',
        content: thinking && message.replay ? message.replay : claudeAssistantContent(message),
      });
      index += 1;
      continue;
    }
    const blocks: unknown[] = [];
    while (index < messages.length && messages[index].role === 'tool') {
      const tool = messages[index];
      blocks.push({
        type: 'tool_result',
        tool_use_id: tool.toolCallId ?? '',
        content: tool.text,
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

function geminiContents(messages: TranscriptMessage[]): unknown[] {
  const contents: { role: string; parts: unknown[] }[] = [];
  for (const message of messages) {
    if (message.role === 'user') {
      contents.push({ role: 'user', parts: [{ text: message.text }] });
    } else if (message.role === 'assistant') {
      const parts: unknown[] = [];
      if (message.text) parts.push({ text: message.text });
      for (const call of message.toolCalls ?? []) {
        parts.push({ functionCall: { name: call.name, args: call.arguments ?? {} } });
      }
      if (parts.length === 0) parts.push({ text: '' });
      contents.push({ role: 'model', parts });
    } else {
      contents.push({
        role: 'user',
        parts: [
          {
            functionResponse: {
              name: message.toolName ?? 'tool',
              response: { result: message.text },
            },
          },
        ],
      });
    }
  }
  return contents;
}

function providerFacing(tools: ChatTool[], messages: TranscriptMessage[]): {
  tools: ChatTool[];
  messages: TranscriptMessage[];
} {
  const aliases = toolAliases(tools.map((tool) => tool.name));
  return {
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
}): ProviderRequest {
  const { provider, model, apiKey, system, thinking } = input;
  const { tools, messages } = providerFacing(input.tools, pairedTranscript(input.messages));
  let body: unknown;
  if (provider === 'claude') {
    body = {
      model,
      max_tokens: thinking ? 8000 : 4096,
      system,
      messages: claudeMessages(messages, thinking),
      tools: tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.parameters,
      })),
      stream: true,
      ...(thinking ? { thinking: { type: 'enabled', budget_tokens: 2048 } } : {}),
    };
  } else if (provider === 'gemini') {
    body = {
      systemInstruction: { parts: [{ text: system }] },
      contents: geminiContents(messages),
      tools: [
        {
          functionDeclarations: tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
          })),
        },
      ],
      ...(thinking ? { generationConfig: { thinkingConfig: { thinkingBudget: 2048 } } } : {}),
    };
  } else {
    const payload: Record<string, unknown> = {
      model,
      messages: openAiMessages(system, messages, provider === 'deepseek'),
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
    if (thinking && provider === 'chatgpt' && /^(o\d|gpt-5)/.test(model)) payload.reasoning_effort = 'medium';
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
    return {
      text: texts.join('\n').trim(),
      ...(thoughts.length > 0 ? { thinking: thoughts.join('\n').trim() } : {}),
      toolCalls,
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
  snapshot: { thinking: string; text: string; toolCalls: Array<{ id: string; name: string; arguments: string }>; replay?: unknown },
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
    onDelta?: (partial: { thinking: string; text: string }) => void;
    signal?: AbortSignal;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<ModelTurn> {
  const run = async (thinking: boolean) => {
    const request = buildChatRequest({ ...input, thinking });
    return fetchProviderResponse(request, fetchImpl, input.signal);
  };
  let response = await run(input.thinking);
  if (response.status >= 400 && input.thinking) {
    const errText = await response.text();
    if (/thinking|reasoning/i.test(errText)) response = await run(false);
    else throw new Error(providerErrorMessage(errText, input.apiKey));
  }
  if (response.status >= 400) {
    throw new Error(providerErrorMessage(await response.text(), input.apiKey));
  }
  return readModelTurn(
    response,
    input.provider,
    input.tools.map((tool) => tool.name),
    input.thinking,
    input.onDelta,
  );
}

export async function listProviderModels(
  provider: AiProviderId,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string[]> {
  const response = await sendToProvider(
    {
      provider,
      path: modelListPath(provider),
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
  return parseListedModels(provider, payload);
}

export { AI_PROVIDER_IDS };
