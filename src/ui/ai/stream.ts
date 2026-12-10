/**
 * Server-sent events from Claude, Gemini, DeepSeek, Grok, and ChatGPT.
 * Thinking text is accumulated only when the caller asked for it.
 */
import type { AiProviderId } from '../../cloud/aiRelay';

export interface StreamToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface StreamSnapshot {
  thinking: string;
  text: string;
  toolCalls: StreamToolCall[];
  replay?: unknown;
  finishReason?: string;
  finishMessage?: string;
  streamError?: string;
  blockReason?: string;
  chunkCount?: number;
  partKeys?: string[];
}

interface ClaudeBlock {
  type: 'thinking' | 'text' | 'tool_use';
  thinking: string;
  signature: string;
  text: string;
  id: string;
  name: string;
  inputJson: string;
}

export function takeSseData(buffer: string): { data: string[]; rest: string } {
  const normalized = buffer.replace(/\r\n/g, '\n');
  const parts = normalized.split('\n\n');
  const rest = parts.pop() ?? '';
  const data: string[] = [];
  for (const part of parts) {
    const lines = part
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart());
    if (lines.length === 0) continue;
    data.push(lines.join('\n'));
  }
  return { data, rest };
}

/** Keep text that already streamed when a later thinking update arrives without it. */
export function mergeStreamedLine(
  previous: { text?: string; thinking?: string } | undefined,
  next: { text: string; thinking?: string },
): { text: string; thinking?: string } {
  const text = next.text.trim().length > 0 ? next.text : (previous?.text ?? '');
  const thinking = next.thinking && next.thinking.trim().length > 0 ? next.thinking : previous?.thinking;
  return { text, ...(thinking ? { thinking } : {}) };
}

export function replyAlreadyShown(shown: string[], displayText: string): boolean {
  const target = displayText.trim();
  if (!target) return true;
  const lines = shown.map((line) => line.trim()).filter((line) => line.length > 0);
  if (lines.join('\n') === target) return true;
  const parts = target.split('\n').map((part) => part.trim()).filter((part) => part.length > 0);
  return parts.every((part) => lines.includes(part));
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

export function openProviderStream(provider: AiProviderId, showThinking: boolean) {
  let raw = '';
  let pending = '';
  let mode: 'unknown' | 'sse' | 'json' = 'unknown';
  let thinking = '';
  let text = '';
  let finishReason: string | undefined;
  let finishMessage: string | undefined;
  let streamError: string | undefined;
  let blockReason: string | undefined;
  let chunkCount = 0;
  const partKeySet = new Set<string>();
  const tools = new Map<number, StreamToolCall>();
  const claudeBlocks: ClaudeBlock[] = [];
  const geminiParts: Array<Record<string, unknown>> = [];

  const snapshot = (): StreamSnapshot => {
    const toolCalls = [...tools.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, call]) => call)
      .filter((call) => call.name.length > 0);
    let replay: unknown;
    if (provider === 'claude' && claudeBlocks.some((block) => block.type === 'thinking')) {
      replay = claudeBlocks.map((block) => {
        if (block.type === 'thinking') {
          return {
            type: 'thinking',
            thinking: block.thinking,
            ...(block.signature ? { signature: block.signature } : {}),
          };
        }
        if (block.type === 'text') return { type: 'text', text: block.text };
        let input: unknown = {};
        try {
          input = block.inputJson ? (JSON.parse(block.inputJson) as unknown) : {};
        } catch {
          input = {};
        }
        return { type: 'tool_use', id: block.id, name: block.name, input };
      });
    } else if (provider === 'gemini' && geminiParts.length > 0) {
      replay = geminiParts.map((part) => ({ ...part }));
    }
    return {
      thinking,
      text,
      toolCalls,
      ...(replay !== undefined ? { replay } : {}),
      ...(finishReason ? { finishReason } : {}),
      ...(finishMessage ? { finishMessage } : {}),
      ...(streamError ? { streamError } : {}),
      ...(blockReason ? { blockReason } : {}),
      ...(chunkCount > 0 ? { chunkCount } : {}),
      ...(partKeySet.size > 0 ? { partKeys: [...partKeySet] } : {}),
    };
  };

  const ensureTool = (index: number): StreamToolCall => {
    const current = tools.get(index) ?? { id: '', name: '', arguments: '' };
    tools.set(index, current);
    return current;
  };

  const applyOpenAi = (root: Record<string, unknown>) => {
    const choices = Array.isArray(root.choices) ? root.choices : [];
    const choice = asRecord(choices[0]);
    const delta = asRecord(choice?.delta) ?? asRecord(choice?.message);
    if (!delta) return;
    const reason = delta.reasoning_content ?? delta.reasoning;
    if (showThinking && typeof reason === 'string') thinking += reason;
    if (typeof delta.content === 'string') text += delta.content;
    const calls = Array.isArray(delta.tool_calls) ? delta.tool_calls : [];
    calls.forEach((entry, fallback) => {
      const row = asRecord(entry);
      if (!row) return;
      const index = typeof row.index === 'number' ? row.index : fallback;
      const call = ensureTool(index);
      if (typeof row.id === 'string' && row.id) call.id = row.id;
      const fn = asRecord(row.function);
      if (typeof fn?.name === 'string') call.name += fn.name;
      if (typeof fn?.arguments === 'string') call.arguments += fn.arguments;
    });
  };

  const applyClaude = (root: Record<string, unknown>) => {
    if (root.type === 'content_block_start') {
      const block = asRecord(root.content_block);
      const index = typeof root.index === 'number' ? root.index : claudeBlocks.length;
      const kind = block?.type;
      const created: ClaudeBlock = {
        type: kind === 'thinking' || kind === 'tool_use' ? kind : 'text',
        thinking: '',
        signature: '',
        text: '',
        id: typeof block?.id === 'string' ? block.id : '',
        name: typeof block?.name === 'string' ? block.name : '',
        inputJson: '',
      };
      claudeBlocks[index] = created;
      if (created.type === 'tool_use') {
        const call = ensureTool(index);
        call.id = created.id;
        call.name = created.name;
      }
      return;
    }
    if (root.type !== 'content_block_delta') return;
    const index = typeof root.index === 'number' ? root.index : 0;
    const block = claudeBlocks[index];
    const delta = asRecord(root.delta);
    if (!block || !delta) return;
    if (delta.type === 'thinking_delta' && showThinking && typeof delta.thinking === 'string') {
      block.thinking += delta.thinking;
      thinking += delta.thinking;
    }
    if (delta.type === 'signature_delta' && typeof delta.signature === 'string') block.signature += delta.signature;
    if (delta.type === 'text_delta' && typeof delta.text === 'string') {
      block.text += delta.text;
      text += delta.text;
    }
    if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
      block.inputJson += delta.partial_json;
      const call = ensureTool(index);
      call.arguments += delta.partial_json;
      if (!call.id) call.id = block.id;
      if (!call.name) call.name = block.name;
    }
  };

  const applyGemini = (root: Record<string, unknown>) => {
    chunkCount += 1;
    const feedback = asRecord(root.promptFeedback);
    if (typeof feedback?.blockReason === 'string' && feedback.blockReason) {
      blockReason = feedback.blockReason;
    }
    const candidates = Array.isArray(root.candidates) ? root.candidates : [];
    const first = asRecord(candidates[0]);
    if (typeof first?.finishReason === 'string' && first.finishReason) {
      finishReason = first.finishReason;
    }
    if (typeof first?.finishMessage === 'string' && first.finishMessage) {
      finishMessage = first.finishMessage;
    }
    const content = asRecord(first?.content);
    const parts = Array.isArray(content?.parts) ? content.parts : [];
    for (const entry of parts) {
      const part = asRecord(entry);
      if (!part) continue;
      for (const k of Object.keys(part)) partKeySet.add(k);
      const call = asRecord(part.functionCall) ?? asRecord(part.function_call);
      if (typeof part.text === 'string' && !call) {
        if (part.thought === true) {
          if (showThinking) thinking += part.text;
        } else text += part.text;
        const prev = geminiParts[geminiParts.length - 1];
        if (
          prev &&
          typeof prev.text === 'string' &&
          !prev.functionCall &&
          Boolean(prev.thought) === Boolean(part.thought) &&
          !prev.thoughtSignature
        ) {
          prev.text = `${prev.text}${part.text}`;
          if (typeof part.thoughtSignature === 'string') prev.thoughtSignature = part.thoughtSignature;
        } else {
          geminiParts.push({ ...part });
        }
        continue;
      }
      if (typeof part.text === 'string' && part.text.length > 0) {
        if (part.thought === true) {
          if (showThinking) thinking += part.text;
        } else text += part.text;
      }
      if (call && typeof call.name === 'string') {
        const index = tools.size;
        tools.set(index, {
          id: typeof call.id === 'string' && call.id ? call.id : `gem_${index}_${call.name}`,
          name: call.name,
          arguments: JSON.stringify(call.args ?? {}),
        });
        geminiParts.push({ ...part, functionCall: call });
      } else if (typeof part.thoughtSignature === 'string') {
        geminiParts.push({ ...part });
      }
    }
  };

  const applyEvent = (payload: string) => {
    if (!payload || payload === '[DONE]') return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload) as unknown;
    } catch {
      return;
    }
    const root = asRecord(parsed);
    if (!root) return;
    // Capture in-stream provider errors (e.g., Gemini 503 high demand sent after HTTP 200 SSE headers)
    const errObj = asRecord(root.error);
    if (errObj && typeof errObj.message === 'string' && errObj.message.trim()) {
      streamError = errObj.message.trim();
      return;
    }
    if (provider === 'claude') applyClaude(root);
    else if (provider === 'gemini') applyGemini(root);
    else applyOpenAi(root);
  };

  const consume = (): StreamSnapshot[] => {
    const taken = takeSseData(pending);
    pending = taken.rest;
    const shots: StreamSnapshot[] = [];
    for (const item of taken.data) {
      const beforeThinking = thinking;
      const beforeText = text;
      applyEvent(item);
      if (thinking !== beforeThinking || text !== beforeText) shots.push(snapshot());
    }
    return shots;
  };

  return {
    push(chunk: string): StreamSnapshot[] {
      raw += chunk;
      if (mode === 'unknown') {
        const head = raw.trimStart();
        if (!head) return [];
        mode = head.startsWith('{') || head.startsWith('[') ? 'json' : 'sse';
      }
      if (mode === 'json') return [];
      pending += chunk;
      return consume();
    },
    jsonBody(): string | null {
      return mode === 'json' ? raw : null;
    },
    finish(): StreamSnapshot {
      if (mode === 'sse' && pending.trim()) {
        pending = pending.endsWith('\n\n') ? pending : `${pending}\n\n`;
        consume();
      }
      return snapshot();
    },
  };
}
