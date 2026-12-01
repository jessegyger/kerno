import { useKernelStore } from '../../kernel/client';
import { DocumentModel } from '../document/types';
import { globalObservationRegistry, globalQueryRegistry } from './queries';
import { Command, globalCommandRegistry } from './registry';
import { useDocumentStore } from './store';

export interface BridgeCommandCall {
  type: string;
  version?: number;
  params: unknown;
  label?: string;
  dryRun?: boolean;
}

export interface BridgeTransactionCall {
  label: string;
  commands: Array<{ type: string; version?: number; params: unknown; label?: string }>;
  dryRun?: boolean;
}

export type BridgeCommandResult =
  | { ok: true; dryRun: boolean; doc: DocumentModel }
  | { ok: false; dryRun: boolean; doc: DocumentModel; error: string };

function asAiCommand(call: { type: string; version?: number; params: unknown; label?: string }): Command {
  return {
    type: call.type,
    version: call.version ?? 1,
    params: call.params,
    meta: {
      source: 'ai',
      ...(call.label ? { label: call.label } : {}),
    },
  };
}

export interface GcadBridge {
  listTools: () => ReturnType<typeof globalCommandRegistry.exportToolSchemas>;
  callCommand: (call: BridgeCommandCall | BridgeTransactionCall) => BridgeCommandResult;
  listQueries: () => ReturnType<typeof globalQueryRegistry.exportSchemas>;
  callQuery: <R = unknown>(name: string, params?: unknown) => R;
  listObservations: () => ReturnType<typeof globalObservationRegistry.exportSchemas>;
  callObservation: <R = unknown>(name: string, params?: unknown) => R;
}

export const gcadBridge: GcadBridge = {
  listTools: () => globalCommandRegistry.exportToolSchemas(),

  callCommand: (call) => {
    const store = useDocumentStore.getState();
    const isDryRun = !!call.dryRun;

    if ('commands' in call) {
      const txn = {
        label: call.label,
        commands: call.commands.map(asAiCommand),
      };
      if (isDryRun) {
        const res = store.dryRun(txn);
        return res.ok
          ? { ok: true, dryRun: true, doc: res.doc }
          : { ok: false, dryRun: true, doc: res.doc, error: res.error };
      }
      try {
        store.dispatchTransaction(txn);
        return { ok: true, dryRun: false, doc: useDocumentStore.getState().document };
      } catch (err) {
        return {
          ok: false,
          dryRun: false,
          doc: useDocumentStore.getState().document,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }

    const cmd = asAiCommand(call);
    if (isDryRun) {
      const res = store.dryRun(cmd);
      return res.ok
        ? { ok: true, dryRun: true, doc: res.doc }
        : { ok: false, dryRun: true, doc: res.doc, error: res.error };
    }
    try {
      store.dispatch(cmd, call.label);
      return { ok: true, dryRun: false, doc: useDocumentStore.getState().document };
    } catch (err) {
      return {
        ok: false,
        dryRun: false,
        doc: useDocumentStore.getState().document,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  },

  listQueries: () => globalQueryRegistry.exportSchemas(),

  callQuery: <R = unknown>(name: string, params: unknown = {}): R => {
    const doc = useDocumentStore.getState().document;
    const solids = useKernelStore.getState().solids;
    return globalQueryRegistry.execute({ doc, solids }, name, params);
  },

  listObservations: () => globalObservationRegistry.exportSchemas(),

  callObservation: <R = unknown>(name: string, params: unknown = {}): R => {
    const kernel = useKernelStore.getState();
    return globalObservationRegistry.execute(
      {
        status: kernel.status,
        solveTimeMs: kernel.lastSolveTimeMs,
        errorMessage: kernel.errorMessage,
        features: kernel.features,
      },
      name,
      params,
    );
  },
};

export function installGcadBridge(target: Record<string, unknown> = globalThis as Record<string, unknown>): GcadBridge {
  target.__GCAD_BRIDGE__ = gcadBridge;
  return gcadBridge;
}
