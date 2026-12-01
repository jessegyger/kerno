/**
 * Undo tools for the assistant.
 * edit.begin / edit.commit fold several commands into one undo step.
 * Without a scope, each command stays one undo, including a person's own edits.
 */
import { z } from 'zod';
import { globalCommandRegistry } from './registry';
import { useDocumentStore } from './store';

let scopeMark: number | null = null;
let scopeLabel = 'AI build';

function labelOf(params: unknown): string | undefined {
  if (!params || typeof params !== 'object' || !('label' in params)) return undefined;
  const label = (params as { label?: unknown }).label;
  return typeof label === 'string' && label.trim() ? label.trim() : undefined;
}

export function runEditTool(
  name: string,
  params: unknown,
): { ok: boolean; output: string; mutates: boolean } | null {
  if (name === 'edit.begin') {
    if (scopeMark !== null) {
      return { ok: false, output: 'An undo scope is already open. Commit or cancel it first.', mutates: false };
    }
    scopeMark = useDocumentStore.getState().undoStack.length;
    scopeLabel = labelOf(params) ?? 'AI build';
    return {
      ok: true,
      output:
        'Undo scope started. Commands until edit.commit are one undo step. Without a scope, each command stays one undo.',
      mutates: false,
    };
  }
  if (name === 'edit.commit') {
    if (scopeMark === null) return { ok: false, output: 'No undo scope is open.', mutates: false };
    const count = useDocumentStore.getState().collapseUndoSince(scopeMark, scopeLabel);
    scopeMark = null;
    return {
      ok: true,
      output: count <= 1 ? 'Committed one undo step.' : `Committed ${count} commands as one undo step.`,
      mutates: false,
    };
  }
  if (name === 'edit.cancel') {
    if (scopeMark === null) return { ok: false, output: 'No undo scope is open.', mutates: false };
    useDocumentStore.getState().discardUndoSince(scopeMark);
    scopeMark = null;
    return { ok: true, output: 'Cancelled the undo scope. Those commands were undone.', mutates: true };
  }
  if (name === 'edit.undo') {
    const requested =
      params && typeof params === 'object' && 'steps' in params && typeof (params as { steps?: unknown }).steps === 'number'
        ? Math.max(1, Math.floor((params as { steps: number }).steps))
        : 1;
    if (useDocumentStore.getState().undoStack.length === 0) {
      return { ok: false, output: 'Nothing to undo.', mutates: false };
    }
    const labels: string[] = [];
    for (let index = 0; index < requested && useDocumentStore.getState().undoStack.length > 0; index += 1) {
      labels.push(useDocumentStore.getState().undoStack.at(-1)?.label ?? 'edit');
      useDocumentStore.getState().undo();
    }
    if (scopeMark !== null && useDocumentStore.getState().undoStack.length < scopeMark) scopeMark = null;
    return { ok: true, output: `Undid ${labels.length}: ${labels.join(', ')}.`, mutates: true };
  }
  return null;
}

const note = z.object({ label: z.string().optional() });

globalCommandRegistry.register({
  type: 'edit.begin',
  version: 1,
  description:
    'Starts an undo scope. Commands until edit.commit become one undo step. Leave this unused when each command should stay its own undo.',
  schema: note,
  execute: (doc) => doc,
});

globalCommandRegistry.register({
  type: 'edit.commit',
  version: 1,
  description: 'Ends the open undo scope and keeps every command inside it as one undo step.',
  schema: note,
  execute: (doc) => doc,
});

globalCommandRegistry.register({
  type: 'edit.cancel',
  version: 1,
  description: 'Ends the open undo scope and undoes every command inside it.',
  schema: note,
  execute: (doc) => doc,
});

globalCommandRegistry.register({
  type: 'edit.undo',
  version: 1,
  description: 'Undoes the last undo step, or the last few steps. A committed scope undoes as one step.',
  schema: z.object({ steps: z.number().int().positive().optional(), label: z.string().optional() }),
  execute: (doc) => doc,
});
