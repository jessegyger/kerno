import { solveStressAnalysis, type StressSolveInput, type StressSolveResult } from './stressSolver';

export interface StressWorkerRequest {
  id: number;
  input: StressSolveInput;
}

export type StressWorkerResponse =
  | { id: number; type: 'progress'; fraction: number }
  | { id: number; type: 'result'; result: StressSolveResult }
  | { id: number; type: 'error'; message: string };

self.onmessage = (event: MessageEvent<StressWorkerRequest>) => {
  const { id, input } = event.data;
  try {
    const result = solveStressAnalysis(input, (fraction) => {
      const msg: StressWorkerResponse = { id, type: 'progress', fraction };
      self.postMessage(msg);
    });
    const msg: StressWorkerResponse = { id, type: 'result', result };
    self.postMessage(msg, {
      transfer: [
        result.vertexDisplacements.buffer,
        result.vertexFailureIndex.buffer,
        result.vertexVonMisesMpa.buffer,
      ],
    });
  } catch (err) {
    const msg: StressWorkerResponse = {
      id,
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(msg);
  }
};
