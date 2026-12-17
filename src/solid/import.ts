/**
 * Import command. Adds exact B-rep CAD bodies (STEP, IGES, BREP, SMB, USD)
 * into the parametric timeline as a feature.
 */
import { z } from 'zod';
import { AppearanceAssignment, AppearanceSpec, BodyMeta, DocumentModel, FeatureNode } from '../core/document/types';
import { deriveAppearanceAssignments } from '../core/appearance/assignments';
import { insertFeature, mintId, nextDisplayName, uniqueBodyName } from '../core/document/edit';
import { globalCommandRegistry } from '../core/commands/registry';

const ImportSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  filename: z.string().min(1),
  dataBase64: z.string().min(1),
  body: z.string().optional(),
  bodyNames: z.array(z.string()).optional(),
  bodyAppearances: z.array(z.any().nullable()).optional(),
});

function baseName(filename: string): string {
  const leaf = filename.split(/[/\\]/).pop() || 'Imported';
  return leaf.replace(/\.[^.]+$/, '') || 'Imported';
}

function withImportedBodies(
  doc: DocumentModel,
  baseId: string,
  label: string,
  bodyNames?: string[],
  bodyAppearances?: (AppearanceSpec | null)[],
): Record<string, BodyMeta> {
  const next: Record<string, BodyMeta> = { ...doc.bodies };
  const usedNames = new Set<string>(
    Object.values(doc.bodies)
      .filter((b) => !(b.id.includes('#') && b.name === b.id))
      .map((b) => b.name),
  );
  const count = Math.max(1, bodyNames?.length ?? 0, bodyAppearances?.length ?? 0);
  for (let i = 0; i < count; i += 1) {
    const id = i === 0 ? baseId : `${baseId}#${i + 1}`;
    if (next[id]) continue;
    const desired = bodyNames?.[i]?.trim() || (i === 0 ? label : '');
    const name = desired
      ? uniqueBodyName(desired, usedNames)
      : nextDisplayName({ ...doc, bodies: next }, 'body', 'Body');
    usedNames.add(name);
    const app = bodyAppearances?.[i] ?? null;
    next[id] = {
      id,
      name,
      color: app?.color ?? '#ded8ce',
      visible: true,
      opacity: app?.opacity ?? 1,
      ...(app ? { appearance: { ...app } } : {}),
    };
  }
  return next;
}

globalCommandRegistry.register({
  type: 'solid.import',
  version: 1,
  description: 'Imports a 3D CAD file (STEP, IGES, BREP, SMB, USD) as solid body geometry.',
  schema: ImportSchema,
  execute: (doc, params) => {
    const body = params.body || mintId('body_');
    const label = baseName(params.filename);
    const feat: FeatureNode = {
      id: params.id || mintId('feat_'),
      type: 'solid.import',
      typeVersion: 1,
      name: params.name || `Import ${label}`,
      suppressed: false,
      params: {
        filename: params.filename,
        dataBase64: params.dataBase64,
        body,
      },
      refs: {},
      status: 'ok',
      outputs: { bodies: [body] },
    };
    const importedApps = params.bodyAppearances as (AppearanceSpec | null)[] | undefined;
    const bodies = withImportedBodies(
      doc,
      body,
      label,
      params.bodyNames,
      importedApps,
    );
    let appearanceAssignments = doc.appearanceAssignments;
    if (importedApps && importedApps.some(Boolean)) {
      const existing = deriveAppearanceAssignments(doc);
      const added: AppearanceAssignment[] = [];
      for (let i = 0; i < importedApps.length; i += 1) {
        const app = importedApps[i];
        if (!app) continue;
        const bodyId = i === 0 ? body : `${body}#${i + 1}`;
        added.push({
          id: mintId('app_'),
          targetMode: 'body',
          bodyIds: [bodyId],
          faces: [],
          appearance: { ...app },
        });
      }
      if (added.length > 0) {
        appearanceAssignments = [...existing, ...added];
      }
    }
    return insertFeature({ ...doc, bodies, ...(appearanceAssignments ? { appearanceAssignments } : {}) }, feat);
  },
});
