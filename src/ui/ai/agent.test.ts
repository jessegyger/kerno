import { describe, expect, it } from 'vitest';
import { applyModelCommand, runAgentTurn, type AttemptGuard, type ToolResult } from './agent';

describe('AI command turn', () => {
  it('makes each change one command and waits for it to settle before the next', async () => {
    const order: string[] = [];
    const result = await applyModelCommand({
      name: 'sketch.addLine',
      args: { sketch: 'sk' },
      label: 'Adds a line',
      onActivity: (text) => order.push(`activity:${text}`),
      wait: async (settleMs) => {
        order.push(`wait:${settleMs}`);
        return { ok: true };
      },
      invoke: (name, _params, dryRun) => {
        order.push(`${name}:${dryRun ? 'dry' : 'run'}`);
        return { ok: true, output: 'ok', mutates: true };
      },
    });
    expect(result.ok).toBe(true);
    expect(order).toEqual([
      'sketch.addLine:dry',
      'activity:Adds a line',
      'wait:0',
      'sketch.addLine:run',
      'wait:360',
    ]);
  });

  it('returns the rebuild error and does not claim success', async () => {
    const result = await applyModelCommand({
      name: 'solid.extrude',
      args: {},
      label: 'Extrude',
      onActivity: () => undefined,
      wait: async (settleMs) => (settleMs === 360 ? { ok: false, error: 'The extrude failed.' } : { ok: true }),
      invoke: () => ({ ok: true, output: 'Done.', mutates: true }),
    });
    expect(result).toEqual({ ok: false, output: 'The extrude failed.', mutates: true });
  });

  it('lets the model reply in the chat when a command fails', async () => {
    const ran: string[] = [];
    const result = await runAgentTurn({
      history: [],
      userText: 'Extrude the sketch',
      thinking: true,
      onActivity: () => undefined,
      complete: async ({ messages }) => {
        const tools = messages.filter((message) => message.role === 'tool');
        if (tools.length === 0) {
          return {
            text: '',
            toolCalls: [
              { id: '1', name: 'sketch.addLine', arguments: {} },
              { id: '2', name: 'solid.extrude', arguments: {} },
            ],
          };
        }
        return { text: 'The extrude failed.', toolCalls: [] };
      },
      runTool: async (name) => {
        ran.push(name);
        const failed = name === 'solid.extrude';
        const output: ToolResult = {
          ok: !failed,
          output: failed ? 'No profile.' : 'Done. This change is one undo step.',
          mutates: true,
        };
        return output;
      },
    });
    expect(ran).toEqual(['sketch.addLine', 'solid.extrude']);
    expect(result.displayText).toBe('The extrude failed.');
  });

  it('shows a request failure in the chat', async () => {
    const result = await runAgentTurn({
      history: [],
      userText: 'Hello',
      thinking: false,
      onActivity: () => undefined,
      complete: async () => {
        throw new Error('The key was rejected.');
      },
      runTool: async () => ({ ok: true, output: 'ok', mutates: false }),
    });
    expect(result.displayText).toBe('The key was rejected.');
  });

  it('feeds a failed attempt back so the model can retry', async () => {
    let depth = 3;
    const guard: AttemptGuard = {
      startDepth: 3,
      startFeatures: 4,
      depth: () => depth,
      features: () => 2,
      undoTo: (next) => {
        depth = next;
      },
    };
    const seen: string[] = [];
    const ran: string[] = [];
    const result = await runAgentTurn({
      history: [],
      userText: 'Make a hollow box',
      thinking: false,
      onActivity: () => undefined,
      guard,
      complete: async ({ messages }) => {
        const tools = messages.filter((message) => message.role === 'tool');
        if (tools.length === 0) {
          return {
            text: '',
            toolCalls: [
              { id: '1', name: 'sketch.create', arguments: {} },
              { id: '2', name: 'solid.extrude', arguments: {} },
              { id: '3', name: 'solid.shell', arguments: {} },
            ],
          };
        }
        seen.push(...tools.map((message) => message.text));
        return { text: 'Used the sketch id from the tool.', toolCalls: [] };
      },
      runTool: async (name) => {
        ran.push(name);
        if (name === 'sketch.create') {
          depth += 1;
          return { ok: true, output: 'Created sketch Sketch 1 (sk_1).', mutates: true };
        }
        return { ok: false, output: "No sketch named 'sk_boxouter'.", mutates: true };
      },
    });
    expect(depth).toBe(3);
    expect(ran).toEqual(['sketch.create', 'solid.extrude']);
    expect(seen.join('\n')).toContain("No sketch named 'sk_boxouter'");
    expect(seen.join('\n')).toContain('Not run');
    expect(result.displayText).toBe('Used the sketch id from the tool.');
  });

  it('says what is still wrong after several failed tries', async () => {
    let rounds = 0;
    const result = await runAgentTurn({
      history: [],
      userText: 'Make a hollow box',
      thinking: false,
      onActivity: () => undefined,
      complete: async () => {
        rounds += 1;
        return {
          text: '',
          toolCalls: [{ id: String(rounds), name: 'solid.extrude', arguments: {} }],
        };
      },
      runTool: async () => ({ ok: false, output: "No sketch named 'sk_boxouter'.", mutates: true }),
    });
    expect(rounds).toBe(4);
    expect(result.displayText).toContain('Still wrong after 4 tries');
    expect(result.displayText).toContain("No sketch named 'sk_boxouter'");
  });

  it('undoes a turn that removes every feature', async () => {
    let depth = 2;
    let features = 3;
    const guard: AttemptGuard = {
      startDepth: 2,
      startFeatures: 3,
      depth: () => depth,
      features: () => features,
      undoTo: (next) => {
        depth = next;
        features = 3;
      },
    };
    const result = await runAgentTurn({
      history: [],
      userText: 'Rebuild the box',
      thinking: false,
      onActivity: () => undefined,
      guard,
      complete: async ({ messages }) => {
        if (messages.some((message) => message.role === 'user' && message.text.includes('removed the model'))) {
          return { text: 'I will rebuild it.', toolCalls: [] };
        }
        return { text: '', toolCalls: [{ id: '1', name: 'feature.delete', arguments: {} }] };
      },
      runTool: async () => {
        depth += 1;
        features = 0;
        return { ok: true, output: 'Done.', mutates: true };
      },
    });
    expect(depth).toBe(2);
    expect(features).toBe(3);
    expect(result.messages.some((message) => message.text.includes('removed the model'))).toBe(true);
    expect(result.displayText).toBe('I will rebuild it.');
  });

  it('keeps going past several edits until the model finishes', async () => {
    let steps = 0;
    const result = await runAgentTurn({
      history: [],
      userText: 'Make a spur gear',
      thinking: false,
      onActivity: () => undefined,
      complete: async () => {
        steps += 1;
        if (steps < 10) {
          return { text: '', toolCalls: [{ id: String(steps), name: 'sketch.addLine', arguments: {} }] };
        }
        return { text: 'The gear is done.', toolCalls: [] };
      },
      runTool: async () => ({ ok: true, output: 'Done.', mutates: true }),
    });
    expect(steps).toBe(10);
    expect(result.displayText).toBe('The gear is done.');
    expect(result.displayText).not.toContain('Stopped after');
  });

  it('stops only when asked and leaves the edits in place', async () => {
    let stopped = false;
    let undone = false;
    const result = await runAgentTurn({
      history: [],
      userText: 'Make a spur gear',
      thinking: true,
      onActivity: () => undefined,
      isStopped: () => stopped,
      guard: {
        startDepth: 1,
        startFeatures: 2,
        depth: () => 4,
        features: () => 3,
        undoTo: () => {
          undone = true;
        },
      },
      complete: async () => ({
        text: '',
        thinking: 'Cutting the teeth.',
        toolCalls: [{ id: '1', name: 'solid.extrude', arguments: {} }],
      }),
      runTool: async () => {
        stopped = true;
        return { ok: true, output: 'Done.', mutates: true };
      },
    });
    expect(undone).toBe(false);
    expect(result.stopped).toBe(true);
    expect(result.displayText).toBe('Stopped.');
    expect(result.thinking).toContain('Cutting the teeth.');
  });

  it('preserves earlier completed rounds when a later round fails', async () => {
    let depth = 0;
    let round = 0;
    const undoTargets: number[] = [];
    const guard: AttemptGuard = {
      startDepth: 0,
      startFeatures: 0,
      depth: () => depth,
      features: () => depth,
      undoTo: (next) => {
        undoTargets.push(next);
        depth = next;
      },
    };
    const result = await runAgentTurn({
      history: [],
      userText: 'Build a multi-step test bench',
      thinking: false,
      onActivity: () => undefined,
      guard,
      complete: async () => {
        round += 1;
        if (round === 1) {
          return {
            text: '',
            toolCalls: [
              { id: 'r1_1', name: 'sketch.create', arguments: {} },
              { id: 'r1_2', name: 'solid.extrude', arguments: {} },
            ],
          };
        }
        if (round === 2) {
          // Dry-run validation failure (does not mutate depth)
          return {
            text: '',
            toolCalls: [{ id: 'r2_1', name: 'solid.extrude', arguments: { bad: true } }],
          };
        }
        if (round === 3) {
          // Partial round: first call succeeds, second call fails — must roll back only round 3 (to depth 2)
          return {
            text: '',
            toolCalls: [
              { id: 'r3_1', name: 'sketch.create', arguments: {} },
              { id: 'r3_2', name: 'solid.fillet', arguments: { bad: true } },
            ],
          };
        }
        return { text: 'Finished keeping earlier rounds.', toolCalls: [] };
      },
      runTool: async (_name, args) => {
        const isBad = Boolean((args as { bad?: boolean })?.bad);
        if (isBad) return { ok: false, output: 'Invalid parameter.', mutates: true };
        depth += 1;
        return { ok: true, output: 'Done.', mutates: true };
      },
    });
    expect(depth).toBe(2);
    expect(undoTargets).toEqual([2]);
    expect(result.displayText).toBe('Finished keeping earlier rounds.');
  });

  it('passes user reference images and tool screenshot images through the transcript', async () => {
    const refImg = { id: 'img_1', mimeType: 'image/png' as const, data: 'AAA', width: 400, height: 300 };
    const snapImg = { id: 'img_2', mimeType: 'image/jpeg' as const, data: 'BBB', width: 1024, height: 768 };
    let sawUserImage = false;
    let sawToolImage = false;
    const result = await runAgentTurn({
      history: [],
      userText: 'Recreate this part',
      userImages: [refImg],
      thinking: false,
      onActivity: () => undefined,
      complete: async ({ messages }) => {
        if (messages[0]?.images?.[0]?.data === 'AAA') sawUserImage = true;
        const toolMsg = messages.find((m) => m.role === 'tool');
        if (!toolMsg) {
          return {
            text: '',
            toolCalls: [{ id: 'snap_1', name: 'viewport.screenshot', arguments: { view: 'iso' } }],
          };
        }
        if (toolMsg.images?.[0]?.data === 'BBB') sawToolImage = true;
        return { text: 'Matches the reference.', toolCalls: [] };
      },
      runTool: async () => ({
        ok: true,
        output: 'Captured iso viewport screenshot (1024x768).',
        images: [snapImg],
        mutates: false,
      }),
    });
    expect(sawUserImage).toBe(true);
    expect(sawToolImage).toBe(true);
    expect(result.displayText).toBe('Matches the reference.');
  });
});
