/**
 * One model turn. Writes go through the document commands, one undo step each,
 * and the next write waits until regeneration has finished.
 */
import type { AiImageAttachment } from './images';
import { pairedTranscript, type ToolCall, type TranscriptMessage } from './providers';
import { waitUntilKernelIdle, type KernelGate } from './regenGate';

export interface ToolResult {
  ok: boolean;
  output: string;
  mutates: boolean;
  dryRun?: boolean;
  /** Optional images returned by read-only visual inspection tools (e.g. viewport.screenshot). */
  images?: AiImageAttachment[];
  /** The person pressed Stop. The document is left as it is. */
  stopped?: boolean;
}

export const STOPPED_TEXT = 'Stopped.';

export function isAbortError(err: unknown): boolean {
  return !!err && typeof err === 'object' && 'name' in err && (err as { name?: string }).name === 'AbortError';
}

/** Undo depth and feature count at the start of one chat turn. */
export interface AttemptGuard {
  startDepth: number;
  startFeatures: number;
  depth: () => number;
  features: () => number;
  undoTo: (depth: number) => void;
}

/** A failed command that already changed the document. Only the current round goes back. */
export function undoFailedAttempt(
  guard: AttemptGuard,
  result: ToolResult,
  rollbackDepth: number = guard.startDepth,
): string | null {
  if (result.ok || !result.mutates) return null;
  const emptied = guard.startFeatures > 0 && guard.features() === 0;
  const changed = guard.depth() > rollbackDepth || emptied;
  if (!changed) return null;
  const targetDepth = emptied && rollbackDepth > guard.startDepth ? guard.startDepth : rollbackDepth;
  guard.undoTo(targetDepth);
  return `That attempt was undone. ${result.output}`;
}

/** Deletes that succeeded must not leave an empty document. */
export function undoEmptiedDocument(guard: AttemptGuard): string | null {
  if (guard.startFeatures === 0 || guard.features() > 0) return null;
  guard.undoTo(guard.startDepth);
  return 'That attempt was undone because it removed the model.';
}

export interface AgentTurnResult {
  messages: TranscriptMessage[];
  displayText: string;
  thinking?: string;
  stopped?: boolean;
}

export function splitDryRun(args: unknown): { dryRun: boolean; params: unknown } {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return { dryRun: false, params: args ?? {} };
  const record = { ...(args as Record<string, unknown>) };
  const dryRun = record.dryRun === true;
  delete record.dryRun;
  return { dryRun, params: record };
}

export function activityLabel(description: string | undefined, name: string): string {
  const sentence = description?.split(/(?<=\.)\s/)[0]?.trim();
  const label = sentence || name;
  return label.length > 90 ? `${label.slice(0, 88)}…` : label;
}

export async function applyModelCommand(opts: {
  name: string;
  args: unknown;
  label: string;
  invoke: (name: string, params: unknown, dryRun: boolean) => ToolResult;
  wait: (settleMs: number) => Promise<{ ok: true } | { ok: false; error: string; stopped?: boolean }>;
  onActivity: (text: string | null) => void;
  isStopped?: () => boolean;
}): Promise<ToolResult> {
  if (opts.isStopped?.()) return { ok: false, output: STOPPED_TEXT, mutates: false, stopped: true };
  const { dryRun, params } = splitDryRun(opts.args);
  const probed = opts.invoke(opts.name, params, true);
  if (!probed.mutates || !probed.ok || dryRun) {
    if (probed.mutates) opts.onActivity(opts.label);
    return probed;
  }
  opts.onActivity(opts.label);
  const ready = await opts.wait(0);
  if (!ready.ok) {
    if (ready.stopped || opts.isStopped?.()) return { ok: false, output: STOPPED_TEXT, mutates: false, stopped: true };
    return { ok: false, output: ready.error, mutates: true };
  }
  if (opts.isStopped?.()) return { ok: false, output: STOPPED_TEXT, mutates: false, stopped: true };
  const result = opts.invoke(opts.name, params, false);
  if (!result.ok) return result;
  const settled = await opts.wait(360);
  if (!settled.ok) {
    if (settled.stopped || opts.isStopped?.()) return { ok: false, output: STOPPED_TEXT, mutates: false, stopped: true };
    return { ok: false, output: settled.error, mutates: true };
  }
  return result;
}

export async function runAgentTurn(opts: {
  history: TranscriptMessage[];
  userText: string;
  userImages?: AiImageAttachment[];
  thinking: boolean;
  complete: (input: { messages: TranscriptMessage[] }) => Promise<{
    text: string;
    thinking?: string;
    toolCalls: ToolCall[];
    replay?: unknown;
  }>;
  runTool: (name: string, args: unknown) => Promise<ToolResult>;
  onActivity: (text: string | null) => void;
  /** When set, a failed or emptying attempt is undone and the error is sent back. */
  guard?: AttemptGuard;
  /** The person pressed Stop. Repeated tool failures also end the turn. */
  isStopped?: () => boolean;
}): Promise<AgentTurnResult> {
  const userMessage: TranscriptMessage = {
    role: 'user',
    text: opts.userText,
    ...(opts.userImages && opts.userImages.length > 0 ? { images: opts.userImages } : {}),
  };
  const messages: TranscriptMessage[] = pairedTranscript([...opts.history, userMessage]);
  let display = '';
  const thoughts: string[] = [];
  let lastError: string | null = null;
  let failedTries = 0;
  /** A few bad calls are a retry. Past this, the turn stops and says what is still wrong. */
  const maxFailedTries = 4;

  const stopped = (): AgentTurnResult => {
    messages.push({ role: 'assistant', text: STOPPED_TEXT });
    opts.onActivity(null);
    return {
      messages,
      displayText: STOPPED_TEXT,
      stopped: true,
      ...(thoughts.length > 0 ? { thinking: thoughts.join('\n') } : {}),
    };
  };

  for (;;) {
    if (opts.isStopped?.()) return stopped();
    opts.onActivity(null);
    let turn: { text: string; thinking?: string; toolCalls: ToolCall[]; replay?: unknown };
    try {
      turn = await opts.complete({ messages });
    } catch (err) {
      if (opts.isStopped?.() || isAbortError(err)) return stopped();
      const message = err instanceof Error ? err.message : 'The model request failed.';
      messages.push({ role: 'assistant', text: message });
      opts.onActivity(null);
      return { messages, displayText: message };
    }
    if (opts.isStopped?.()) return stopped();
    if (turn.thinking) thoughts.push(turn.thinking);
    messages.push({
      role: 'assistant',
      text: turn.text,
      ...(turn.thinking ? { thinking: turn.thinking } : {}),
      ...(turn.toolCalls.length > 0 ? { toolCalls: turn.toolCalls } : {}),
      ...(turn.replay !== undefined ? { replay: turn.replay } : {}),
    });
    if (turn.text.trim()) display = display ? `${display}\n${turn.text.trim()}` : turn.text.trim();
    if (turn.toolCalls.length === 0) {
      opts.onActivity(null);
      return {
        messages,
        displayText: display || lastError || 'Done.',
        ...(thoughts.length > 0 ? { thinking: thoughts.join('\n') } : {}),
      };
    }
    const roundStartDepth = opts.guard?.depth() ?? 0;
    let roundFailed = false;
    for (let index = 0; index < turn.toolCalls.length; index += 1) {
      const call = turn.toolCalls[index]!;
      if (opts.isStopped?.()) return stopped();
      const result = await opts.runTool(call.name, call.arguments ?? {});
      if (result.stopped || opts.isStopped?.()) return stopped();
      const undone = opts.guard ? undoFailedAttempt(opts.guard, result, roundStartDepth) : null;
      if (undone) {
        const text = `${undone} Use the ids the tools returned, or sketch.list, and try again.`;
        messages.push({
          role: 'tool',
          text,
          toolCallId: call.id,
          toolName: call.name,
        });
        for (const rest of turn.toolCalls.slice(index + 1)) {
          messages.push({
            role: 'tool',
            text: 'Not run. The previous attempt was undone.',
            toolCallId: rest.id,
            toolName: rest.name,
          });
        }
        lastError = undone;
        roundFailed = true;
        break;
      }
      if (!result.ok) {
        lastError = result.output;
        roundFailed = true;
      }
      messages.push({
        role: 'tool',
        text: result.ok ? result.output : `${result.output} Fix the call and try again.`,
        toolCallId: call.id,
        toolName: call.name,
        ...(result.images && result.images.length > 0 ? { images: result.images } : {}),
      });
    }
    if (roundFailed) {
      failedTries += 1;
      if (failedTries >= maxFailedTries && lastError) {
        const still = `Still wrong after ${failedTries} tries. ${lastError}`;
        messages.push({ role: 'assistant', text: still });
        opts.onActivity(null);
        return {
          messages,
          displayText: still,
          ...(thoughts.length > 0 ? { thinking: thoughts.join('\n') } : {}),
        };
      }
    }
    const emptied = opts.guard ? undoEmptiedDocument(opts.guard) : null;
    if (emptied) {
      lastError = emptied;
      failedTries += 1;
      if (failedTries >= maxFailedTries) {
        const still = `Still wrong after ${failedTries} tries. ${emptied}`;
        messages.push({ role: 'assistant', text: still });
        opts.onActivity(null);
        return {
          messages,
          displayText: still,
          ...(thoughts.length > 0 ? { thinking: thoughts.join('\n') } : {}),
        };
      }
      messages.push({
        role: 'user',
        text: `${emptied} The model is restored. Try again without removing it.`,
      });
      continue;
    }
    if (!roundFailed) failedTries = 0;
  }
}

export async function settleKernel(
  read: () => KernelGate,
  settleMs: number,
  signal?: AbortSignal,
): Promise<{ ok: true } | { ok: false; error: string; stopped?: boolean }> {
  return waitUntilKernelIdle(read, { settleMs, signal });
}
