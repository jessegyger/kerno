import { parseGcad, serializeGcad } from '../core/document/format';

export interface FacePullTestMeta {
  id: string;
  label: string;
  description: string;
  /** Feature count to leave active when opening in step-by-step mode (everything after this is rolled back). */
  stepStartRollback: number;
}

export const FACE_PULL_TESTS: FacePullTestMeta[] = [
  {
    id: 'chained-step',
    label: 'All Face-Pull Fixes (10 steps)',
    description: 'Strap front/side, outer wall + pocket guard, inner front/back pockets',
    stepStartRollback: 1,
  },
  {
    id: 'outer-pocket-guard',
    label: 'Outer Wall + Inner Pocket',
    description: 'Outer filleted wall (+3 / -3.8) keeping inner pocket stationary',
    stepStartRollback: 1,
  },
  {
    id: 'concave-pocket',
    label: 'Closed-Loop Concave Pocket',
    description: 'Concave fillets meeting opposite fillets cleanly (+1 / +2.5 / -1)',
    stepStartRollback: 1,
  },
  {
    id: 'boss-3way-fillet',
    label: 'Boss + 3-Way Corner Fillets',
    description: 'Native boss with sphere corner fillets pulled +Y and +Z',
    stepStartRollback: 5,
  },
];

interface RawFixtureEntry {
  id: string;
  label: string;
  description: string;
  gcadJson: string;
}

export async function loadFacePullTestJson(id: string, stepByStep = false): Promise<string> {
  const mod = (await import('./facePullFixtures.json')) as { default: RawFixtureEntry[] };
  const list = Array.isArray(mod.default) ? mod.default : [];
  const entry = list.find((item) => item.id === id);
  if (!entry) throw new Error(`Unknown test fixture: ${id}`);
  if (!stepByStep) return entry.gcadJson;
  const meta = FACE_PULL_TESTS.find((item) => item.id === id);
  const doc = parseGcad(entry.gcadJson);
  const rollback = meta ? Math.min(meta.stepStartRollback, doc.features.length) : 1;
  doc.rollbackIndex = rollback < doc.features.length ? rollback : null;
  return serializeGcad(doc);
}
