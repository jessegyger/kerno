import { isMeshImportFilename } from '../core/io/meshImport';
import { registerFeatureEvaluator, type BuiltBody } from '../kernel/featureEval';

registerFeatureEvaluator('solid.import', (adapter, _doc, feature, bodies) => {
  const filename = typeof feature.params.filename === 'string' ? feature.params.filename : '';
  const dataBase64 = typeof feature.params.dataBase64 === 'string' ? feature.params.dataBase64 : '';
  const baseBodyId = typeof feature.params.body === 'string' ? feature.params.body : `${feature.id}_body`;
  if (!filename || !dataBase64) {
    throw new Error('Import feature is missing file data.');
  }
  if (isMeshImportFilename(filename)) {
    // Mesh imports (STL, OBJ, 3MF) are materialized in the mesh stage by applyImportedMeshBodiesToSolids.
    return { kind: 'pass' };
  }

  const imported = adapter.importBodiesFromBase64(dataBase64, filename, feature.id);
  const next = bodies.slice();
  const touched: string[] = [];

  imported.forEach((item, index) => {
    const bodyId = index === 0 ? baseBodyId : `${baseBodyId}#${index + 1}`;
    const existingIdx = next.findIndex((b) => b.bodyId === bodyId);
    const entry: BuiltBody = { bodyId, shape: item.shape, nameTable: item.nameTable };
    if (existingIdx >= 0) next[existingIdx] = entry;
    else next.push(entry);
    touched.push(bodyId);
  });

  return { kind: 'solid', bodies: next, touched };
});
