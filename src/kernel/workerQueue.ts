/**
 * Queues `postMessage` calls sent to an ES module Web Worker until the worker
 * confirms its message handler is registered, avoiding early-startup message loss.
 */
export class WorkerPostQueue {
  private ready = false;
  private queued: Array<{ message: unknown; key?: string }> = [];

  public isReady(): boolean {
    return this.ready;
  }

  public reset(): void {
    this.ready = false;
    this.queued = [];
  }

  public markReady(worker: { postMessage: (msg: unknown) => void } | null): void {
    this.ready = true;
    if (!worker || this.queued.length === 0) return;
    const pending = this.queued;
    this.queued = [];
    for (const item of pending) {
      worker.postMessage(item.message);
    }
  }

  public post(
    worker: { postMessage: (msg: unknown) => void } | null,
    message: unknown,
    replaceKey?: string,
  ): void {
    if (!worker) return;
    if (this.ready) {
      worker.postMessage(message);
      return;
    }
    if (replaceKey) {
      this.queued = this.queued.filter((item) => item.key !== replaceKey);
    }
    this.queued.push({ message, key: replaceKey });
  }
}
