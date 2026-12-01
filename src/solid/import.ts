/**
 * Import command. Adds exact B-rep CAD bodies (STEP, IGES, BREP, SMB, USD)
 * into the parametric timeline as a feature.
 */
import { z } from 'zod';
import { BodyMeta, DocumentModel, FeatureNode } from '../core/document/types';
import { insertFeature, mintId, nextDisplayName, uniqueBodyName } from '../core/document/edit';
import { globalCommandRegistry } from '../core/commands/registry';

const ImportSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  filename: z.string().min(1),
  dataBase64: z.string().min(1),
  body: z.string().optional(),
});

function baseName(filename: string): string {
  const leaf = filename.split(/[/\\]/).pop() || 'Imported';
  return leaf.replace(/\.[^.]+$/, '') || 'Imported';
}

function withImportedBody(doc: DocumentModel, id: string, label: string): Record<string, BodyMeta> {
  if (doc.bodies[id]) return doc.bodies;
  const existingNames = Object.values(doc.bodies)
    .filter((b) => !(b.id.includes('#') && b.name === b.id))
    .map((b) => b.name);
  return {
    ...doc.bodies,
    [id]: {
      id,
      name: label ? uniqueBodyName(label, existingNames) : nextDisplayName(doc, 'body', 'Body'),
      color: '#ded8ce',
      visible: true,
      opacity: 1,
    },
  };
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
    return insertFeature({ ...doc, bodies: withImportedBody(doc, body, label) }, feat);
  },
});
