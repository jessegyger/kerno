/**
 * Replays a real exported design through gcad's own pipeline, step by step, using the
 * saved manifest. This is how the importer is checked against a design that actually
 * exists instead of against a hand-written fixture.
 *
 * Off by default because it runs the kernel once per step:
 *
 *   $env:GCAD_REPLAY='1'; $env:GCAD_REPLAY_STEPS='25'; pnpm vitest run src/fusion/replay
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { globalCommandRegistry } from '../core/commands/registry';
import { createNewDocument, type DocumentModel } from '../core/document/types';
import { documentLoops } from '../sketch/loops';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { regenerateDocument } from '../kernel/regen';
import '../core/commands/coreCommands';
import '../sketch/commands';
import '../solid/extrude';
import '../solid/fillet';
import '../solid/chamfer';
import '../solid/move';
import '../solid/combine';
import '../solid/mirror';
import '../solid/splitBody';
import '../solid/removeFaces';
import '../solid/removeFacesEval';
import '../solid/removeBodyEval';
import { readManifest } from './manifest';
import { asOffsetFacesStep, offsetShrinkNudge, commandsFor, featureGcadId, planManifest, sketchGcadId } from './translate';

// Any design of the Fusion library can be replayed: point GCAD_REPLAY_FIXTURE at its
// manifest.json (the library keeps one per design under designs/<key>/).
const FIXTURE =
  process.env.GCAD_REPLAY_FIXTURE?.trim() ||
  join(
    process.env.LOCALAPPDATA ?? process.env.HOME ?? '',
    'gcad-testdata',
    'womens-wallet.manifest.json',
  );
const enabled = process.env.GCAD_REPLAY === '1' && existsSync(FIXTURE);

describe.skipIf(!enabled)('replaying a real design', () => {
  it('applies the early steps without failing', async () => {
    const manifest = readManifest(JSON.parse(readFileSync(FIXTURE, 'utf8')));
    const plan = planManifest(manifest);
    const limit = Math.min(Number(process.env.GCAD_REPLAY_STEPS ?? 25), plan.length);
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    let doc: DocumentModel = createNewDocument('replay');
    let failures = 0;

    for (let index = 0; index < limit; index += 1) {
      const step = plan[index];
      const label = `${index + 1} ${step.type} ${step.label}`;
      if (step.build.kind === 'unsupported') {
        // eslint-disable-next-line no-console
        console.log(label, '-> skipped:', step.build.reason.slice(0, 90));
        continue;
      }
      try {
        const loopsForSketch = (sourceDoc: DocumentModel) => (sketchId: string) =>
          documentLoops(
            {
              ...sourceDoc,
              features: sourceDoc.features.filter((feature) => feature.type !== 'sketch' || feature.id === sketchId),
            },
            true,
          );
        const commands =
          step.build.kind === 'commands'
            ? step.build.commands
            : commandsFor(step, manifest, {
                loops: documentLoops(doc, true),
                loopsForSketch: loopsForSketch(doc),
                solids: regenerateDocument(doc, adapter).solids,
              });
        for (const command of commands) {
          if (command.type === 'solid.extrude' && (command.params as { faces?: unknown }).faces) {
            // A face pull: which face gcad was told to move, and where.
            // eslint-disable-next-line no-console
            console.log('   face pull', JSON.stringify((command.params as { faces: unknown }).faces));
          }
          doc = globalCommandRegistry.execute(doc, command);
        }
      } catch (error) {
        const refused = error instanceof Error ? error.message : String(error);
        // Same rule as the importer: a face gcad cannot name is left out, not fatal.
        if (/has no name in gcad yet/i.test(refused)) {
          // eslint-disable-next-line no-console
          console.log(label, '-> left out:', refused.slice(0, 90));
          continue;
        }
        failures += 1;
        // eslint-disable-next-line no-console
        console.log(label, '-> refused:', refused);
        // The inputs, so a refusal can be understood without another round trip.
        const loops = documentLoops(doc, true);
        for (const loop of loops) {
          // eslint-disable-next-line no-console
          console.log('   region', loop.sketchId, 'ids', loop.lineIds.length, 'holes', loop.holes.length, 'area', (loop as { area?: number }).area?.toFixed(3) ?? '?', JSON.stringify(loop.lineIds));
        }
        // Every body's box, so a body that drifted can be compared with Fusion's.
        for (const solid of regenerateDocument(doc, adapter).solids) {
          let min = [Infinity, Infinity, Infinity];
          let max = [-Infinity, -Infinity, -Infinity];
          for (const face of solid.faces) {
            const p = face.positions;
            for (let i = 0; i + 2 < p.length; i += 3) {
              for (let axis = 0; axis < 3; axis += 1) {
                min[axis] = Math.min(min[axis], p[i + axis]);
                max[axis] = Math.max(max[axis], p[i + axis]);
              }
            }
          }
          // eslint-disable-next-line no-console
          console.log(
            '   body',
            solid.bodyId.slice(0, 12),
            JSON.stringify({ min: min.map((v) => +v.toFixed(2)), max: max.map((v) => +v.toFixed(2)) }),
            'faces',
            solid.faces.length,
          );
        }
        try {
          const probe = commandsFor(step, manifest, { loops, solids: regenerateDocument(doc, adapter).solids });
          // eslint-disable-next-line no-console
          console.log('   would send', JSON.stringify(probe.map((command) => command.params)).slice(0, 400));
        } catch (inner) {
          // eslint-disable-next-line no-console
          console.log('   planner says', inner instanceof Error ? inner.message : String(inner));
        }
        break;
      }
      const result = (() => {
        try {
          return regenerateDocument(doc, adapter);
        } catch (error) {
          // eslint-disable-next-line no-console
          console.log(label, '-> rebuild threw:', error instanceof Error ? error.message : String(error));
          return null;
        }
      })();
      if (!result) {
        failures += 1;
        break;
      }
      const id = step.type === 'sketch' ? sketchGcadId(step.index) : featureGcadId(step.index);
      const report = result.features.find((feature) => feature.id === id);
      if (index >= 60) {
        // Which body grows, and after which step. One line per body: its box height.
        const boxes = result.solids.map((solid) => {
          let minZ = Infinity;
          let maxZ = -Infinity;
          let minX = Infinity;
          let maxX = -Infinity;
          for (const face of solid.faces) {
            for (let i = 0; i < face.positions.length; i += 3) {
              minZ = Math.min(minZ, face.positions[i + 2]);
              maxZ = Math.max(maxZ, face.positions[i + 2]);
              minX = Math.min(minX, face.positions[i]);
              maxX = Math.max(maxX, face.positions[i]);
            }
          }
          return `${solid.bodyId.slice(5, 10)}[x${minX.toFixed(0)}-${maxX.toFixed(0)} z${minZ.toFixed(1)}-${maxZ.toFixed(1)}]`;
        });
        // eslint-disable-next-line no-console
        console.log('  ', String(index + 1).padStart(3), step.type.padEnd(14), boxes.join(' '));
      }
      // Watch the body Fusion calls "Card Pocket 2": its top must stay at z = 3.
      {
        let top = 0;
        for (const face of result.solids.flatMap((solid) => solid.faces)) {
          const p = face.positions;
          let minX = Infinity;
          let maxX = -Infinity;
          let minY = Infinity;
          let maxY = -Infinity;
          for (let i = 0; i + 2 < p.length; i += 3) {
            minX = Math.min(minX, p[i]);
            maxX = Math.max(maxX, p[i]);
            minY = Math.min(minY, p[i + 1]);
            maxY = Math.max(maxY, p[i + 1]);
          }
          if (minX <= 5 && maxX >= 5 && minY <= 5 && maxY >= 5) {
            for (let i = 2; i < p.length; i += 3) top = Math.max(top, p[i]);
          }
        }
        if (top > 3.45) {
          // eslint-disable-next-line no-console
          console.log('   !! body over (37,44) reached z =', top.toFixed(2), 'after step', index + 1);
        }
      }
      // eslint-disable-next-line no-console
      console.log(label, '->', report?.status ?? 'no report', report?.statusMessage ?? '', `bodies=${result.solids.length}`);
      if (report?.status === 'error') {
        // Exactly what the importer does: a refused face pull past the whole thickness
        // is applied again at half the distance. A flush cut keeps the distance it was given.
        const source = manifest.steps[step.index];
        const message = report.statusMessage ?? '';
        const offsets = asOffsetFacesStep(source);
        const shrink = source ? offsetShrinkNudge(source, message) : null;
        if (offsets && shrink) {
          // Same as the importer: pull half way, since the full pull is refused.
          const rawDistance = offsets.distance ?? '';
          const numeric = Number(rawDistance.replace(/[^0-9.-]/g, ''));
          const unitText = rawDistance.replace(/[0-9.-]/g, '').trim() || 'mm';
          const half = `${(numeric / 2).toFixed(3)} ${unitText}`;
          doc = { ...doc, features: doc.features.filter((feature) => feature.id !== id) };
          const partial = commandsFor(
            step,
            manifest,
            { loops: documentLoops(doc, true), solids: regenerateDocument(doc, adapter).solids },
            { distance: half },
          );
          for (const command of partial) doc = globalCommandRegistry.execute(doc, command);
          const state = regenerateDocument(doc, adapter).features.find((feature) => feature.id === id);
          // eslint-disable-next-line no-console
          console.log(label, '-> half pull', state?.status ?? 'no report');
          if (state?.status !== 'error') continue;
        }
        const room = /largest possible setback here: ([\d.]+)/i.exec(message);
        if (room) {
          const limit = `${Number(room[1]).toFixed(3)} mm`;
          doc = { ...doc, features: doc.features.filter((feature) => feature.id !== id) };
          const retry = commandsFor(
            step,
            manifest,
            { loops: documentLoops(doc, true), solids: regenerateDocument(doc, adapter).solids },
            { distance: limit },
          );
          for (const command of retry) doc = globalCommandRegistry.execute(doc, command);
          const state = regenerateDocument(doc, adapter).features.find((feature) => feature.id === id);
          // eslint-disable-next-line no-console
          console.log(label, '-> clamped:', limit, state?.status ?? 'no report');
          if (state?.status !== 'error') continue;
        }
        // Same rule as the importer: a step gcad cannot express is left out, not fatal.
        const faceStep = Boolean(source && 'type' in source && (source.type === 'offsetfaces' || source.type === 'deleteface'));
        if (/offset faces do not close the part again|could not find the face Fusion used/i.test(message) || (faceStep && (/^(fuse|cut):/i.test(message) || /could not close the gap/i.test(message))) || (Boolean(source && 'type' in source && (source.type === 'chamfer' || source.type === 'fillet')) && /largest possible setback|too large/i.test(message))) {
          // eslint-disable-next-line no-console
          console.log(label, '-> left out:', message.slice(0, 90));
          continue;
        }
        failures += 1;
        break;
      }
    }

    expect(failures).toBe(0);
  }, 600_000);
});
