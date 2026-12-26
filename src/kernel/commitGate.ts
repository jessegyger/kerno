/**
 * Ask the kernel whether a solid edit is sound before it is written.
 * With no worker (tests, and the moment before the worker exists) the edit is applied immediately.
 * A rejection shows the error, drops the preview, and leaves the model unchanged.
 */
import type { DocumentModel } from '../core/document/types';
import type { Command } from '../core/commands/registry';
import { useDocumentStore } from '../core/commands/store';
import { mintId } from '../core/document/edit';
import { failureMessage, kernelTouchedIds } from './failedEdit';
import { isProbeCancelledMessage, kernelCanProbe, probeFeatureReports, useKernelStore } from './client';

export type FeatureProbe = (
  doc: DocumentModel,
) => Promise<{ features: { id: string; status?: string; statusMessage?: string }[]; error?: string }>;

let probeOverride: FeatureProbe | null = null;
let busy = false;

export function setCommitProbe(probe: FeatureProbe | null): void {
  probeOverride = probe;
  busy = false;
}

function ensureStableFeatureId(cmd: Command): void {
  if (!cmd.type.startsWith('solid.') || !cmd.params || typeof cmd.params !== 'object') return;
  const params = cmd.params as Record<string, unknown>;
  if (typeof params.id !== 'string' || params.id.length === 0) {
    params.id = mintId('feat_');
  }
}

async function unsoundReason(cmd: Command): Promise<string | null> {
  ensureStableFeatureId(cmd);
  const store = useDocumentStore.getState();
  const dry = store.dryRun(cmd);
  if (!dry.ok) return dry.error;
  const ids = kernelTouchedIds(store.document, dry.doc);
  if (ids.length === 0) return null;
  const probe = probeOverride ?? probeFeatureReports;
  const probed = await probe({ ...dry.doc, rollbackIndex: null });
  if (probed.error) return probed.error;
  return failureMessage(probed.features, ids);
}

export function runAcceptedCommand(
  cmd: Command,
  apply: () => void,
  cancel: (message: string) => void,
): void {
  if (probeOverride === null && !kernelCanProbe()) {
    apply();
    return;
  }
  if (busy) return;
  busy = true;
  const kernelBefore = useKernelStore.getState();
  const prevStatus = kernelBefore.status;
  const setProbingStatus = prevStatus === 'ready' || prevStatus === 'idle';
  useKernelStore.setState({
    commitProbing: true,
    ...(kernelBefore.commitError !== null ? { commitError: null } : {}),
    ...(setProbingStatus ? { status: 'regenerating', progress: 0.12, progressDetail: null } : {}),
  });
  const restoreIdleIfStillProbing = () => {
    if (!setProbingStatus) return;
    if (useKernelStore.getState().status === 'regenerating') {
      useKernelStore.setState({ status: prevStatus, progress: null, progressDetail: null });
    }
  };
  void unsoundReason(cmd)
    .then((message) => {
      if (message) {
        restoreIdleIfStillProbing();
        if (isProbeCancelledMessage(message)) {
          useKernelStore.setState({ previewCommitHeld: false, previewBusy: false });
          return;
        }
        useKernelStore.getState().failCommit(message);
        cancel(message);
        return;
      }
      apply();
    })
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      restoreIdleIfStillProbing();
      if (isProbeCancelledMessage(message)) {
        useKernelStore.setState({ previewCommitHeld: false, previewBusy: false });
        return;
      }
      useKernelStore.getState().failCommit(message);
      cancel(message);
    })
    .finally(() => {
      busy = false;
      useKernelStore.setState({ commitProbing: false });
    });
}

