import { beforeEach, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import { globalCommandRegistry } from '../core/commands/registry';
import { createNewDocument } from '../core/document/types';
import { parseGcad, serializeGcad } from '../core/document/format';
import {
  FILAMENT_PRESETS,
  PRINTER_PRESETS,
  bodyPrintUpAxis,
  createDocumentPrintProfile,
  defaultLayerHeightForNozzle,
  defaultLineWidthForNozzle,
  effectiveLayerHeightMm,
  effectiveLineWidthMm,
  effectiveNozzleMm,
  getDefaultDocumentPrintProfile,
  layerHeightsForNozzle,
  matchesFilamentQuery,
  matchesPrinterQuery,
  profileMaterials,
  resolveBodyPrintProfile,
} from './printProfiles';
import {
  PRINT_PROFILES_STORAGE_KEY,
  resetPrintProfileStoreForTest,
  usePrintProfileStore,
} from '../session/printProfileStore';

describe('Print Profiles presets & search', () => {
  it('includes major printer and filament brands including Generic, Bambu, Overture, and SainSmart', () => {
    const printerBrands = new Set(PRINTER_PRESETS.map((p) => p.brand));
    expect(printerBrands.has('Bambu Lab')).toBe(true);
    expect(printerBrands.has('Prusa')).toBe(true);
    expect(printerBrands.has('Creality')).toBe(true);
    expect(printerBrands.has('Voron')).toBe(true);
    expect(printerBrands.has('Elegoo')).toBe(true);

    const filamentBrands = new Set(FILAMENT_PRESETS.map((f) => f.brand));
    expect(filamentBrands.has('Generic')).toBe(true);
    expect(filamentBrands.has('Bambu Lab')).toBe(true);
    expect(filamentBrands.has('Overture')).toBe(true);
    expect(filamentBrands.has('SainSmart')).toBe(true);
    expect(filamentBrands.has('Polymaker')).toBe(true);
    expect(filamentBrands.has('Prusament')).toBe(true);
    expect(filamentBrands.has('eSUN')).toBe(true);
  });

  it('supports case-insensitive multi-token search across printers and filaments', () => {
    const p1s = PRINTER_PRESETS.find((p) => p.presetId === 'bambu-p1s')!;
    const mk4s = PRINTER_PRESETS.find((p) => p.presetId === 'prusa-mk4s')!;
    expect(matchesPrinterQuery(p1s, 'bambu p1s')).toBe(true);
    expect(matchesPrinterQuery(p1s, '256x256')).toBe(true);
    expect(matchesPrinterQuery(p1s, 'prusa')).toBe(false);
    expect(matchesPrinterQuery(mk4s, 'mk4')).toBe(true);

    const ssTpu = FILAMENT_PRESETS.find((f) => f.presetId === 'sainsmart-tpu-95a')!;
    const ovPla = FILAMENT_PRESETS.find((f) => f.presetId === 'overture-pla')!;
    const genPla = FILAMENT_PRESETS.find((f) => f.presetId === 'generic-pla')!;
    expect(matchesFilamentQuery(ssTpu, 'sainsmart tpu')).toBe(true);
    expect(matchesFilamentQuery(ssTpu, 'overture')).toBe(false);
    expect(matchesFilamentQuery(ovPla, 'overture')).toBe(true);
    expect(matchesFilamentQuery(genPla, 'generic pla')).toBe(true);
  });

  it('scales layer height presets up with nozzle diameter', () => {
    expect(layerHeightsForNozzle(0.2)).toEqual([0.04, 0.06, 0.08, 0.1, 0.12, 0.14]);
    expect(layerHeightsForNozzle(0.4)).toEqual([0.08, 0.12, 0.16, 0.2, 0.24, 0.28]);
    expect(layerHeightsForNozzle(0.6)).toContain(0.42);
    expect(layerHeightsForNozzle(0.8)).toContain(0.6);
    expect(layerHeightsForNozzle(1.0)).toContain(0.75);
    expect(defaultLayerHeightForNozzle(0.2)).toBe(0.1);
    expect(defaultLayerHeightForNozzle(0.4)).toBe(0.2);
    expect(defaultLayerHeightForNozzle(0.6)).toBe(0.3);
    expect(defaultLayerHeightForNozzle(0.8)).toBe(0.4);
    expect(defaultLayerHeightForNozzle(1.0)).toBe(0.5);
  });

  it('computes slicer-convention line widths by brand and nozzle diameter', () => {
    expect(defaultLineWidthForNozzle(0.4, 'Bambu Lab')).toBe(0.42);
    expect(defaultLineWidthForNozzle(0.6, 'Bambu Lab')).toBe(0.62);
    expect(defaultLineWidthForNozzle(0.4, 'Prusa')).toBe(0.45);
    expect(defaultLineWidthForNozzle(0.4, 'Creality')).toBe(0.4);

    const bambu = PRINTER_PRESETS.find((p) => p.presetId === 'bambu-p1s')!;
    const pla = FILAMENT_PRESETS.find((f) => f.presetId === 'generic-pla')!;
    const dp = createDocumentPrintProfile(bambu, pla);
    expect(effectiveLineWidthMm(dp)).toBe(0.42);
    const overridden = createDocumentPrintProfile(bambu, pla, { lineWidthMm: 0.48 });
    expect(effectiveLineWidthMm(overridden)).toBe(0.48);
  });
});

describe('usePrintProfileStore persistence', () => {
  beforeEach(() => {
    resetPrintProfileStoreForTest();
  });

  it('adds unlimited named printers & filaments, renames, duplicates, deletes, and reloads from localStorage', () => {
    const store = usePrintProfileStore.getState();
    const p1 = store.addPrinterFromPreset('bambu-p1s', 'Basement Printer');
    expect(p1).not.toBeNull();
    const p2 = store.addPrinterFromPreset('bambu-p1s');
    expect(p2!.name).toBe('Bambu Lab P1S');
    const p3 = store.addPrinterFromPreset('bambu-p1s');
    expect(p3!.name).toBe('Bambu Lab P1S 2');

    store.updatePrinter(p1!.id, { nozzleMm: 0.6, layerHeightMm: 0.28 });
    const dup = store.duplicatePrinter(p1!.id);
    expect(dup).not.toBeNull();
    expect(dup!.nozzleMm).toBe(0.6);

    const m1 = store.addMaterialFromPreset('sainsmart-tpu-95a', 'Black TPU 95A');
    expect(m1).not.toBeNull();
    store.updateMaterial(m1!.id, { color: '#111827', autoApplyColor: true });

    // Confirm reload works if localStorage exists (browser/jsdom)
    if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
      expect(window.localStorage.getItem(PRINT_PROFILES_STORAGE_KEY)).toBeTruthy();
      usePrintProfileStore.setState({ printers: [], materials: [] });
      usePrintProfileStore.getState().reloadFromStorage();
      expect(usePrintProfileStore.getState().printers.length).toBe(4);
      expect(usePrintProfileStore.getState().materials[0]?.name).toBe('Black TPU 95A');
    }

    store.deletePrinter(dup!.id);
    expect(usePrintProfileStore.getState().printers.length).toBe(3);
  });
});

describe('Document Print Profiles commands & .krno round-trip', () => {
  it('auto-defaults the sole profile, supports per-body overrides, quick nozzle/layer edits, optional color, and round-trips .krno', () => {
    const bambu = PRINTER_PRESETS.find((p) => p.presetId === 'bambu-p1s')!;
    const pla = FILAMENT_PRESETS.find((f) => f.presetId === 'generic-pla')!;
    const tpu = FILAMENT_PRESETS.find((f) => f.presetId === 'sainsmart-tpu-95a')!;

    let doc = createNewDocument('Multi-Material Case');
    doc.bodies = {
      body_1: { id: 'body_1', name: 'Shell', color: '#ded8ce', visible: true, opacity: 1 },
      body_2: { id: 'body_2', name: 'Gasket', color: '#ded8ce', visible: true, opacity: 1 },
    };

    // 1. Add first profile — automatically becomes default and applies to all bodies without assignment
    const dp1 = createDocumentPrintProfile(bambu, pla);
    doc = globalCommandRegistry.execute(doc, {
      type: 'doc.addPrintProfile',
      version: 1,
      params: { profile: dp1 },
    });
    expect(doc.printProfiles).toHaveLength(1);
    expect(getDefaultDocumentPrintProfile(doc)?.id).toBe(dp1.id);
    expect(resolveBodyPrintProfile(doc, 'body_1')).toEqual({
      profile: expect.objectContaining({ id: dp1.id }),
      inherited: true,
    });

    // 2. Add second profile directly from body_2 (without changing body_2 color by default)
    const dp2 = createDocumentPrintProfile(bambu, tpu, { nozzleMm: 0.6, layerHeightMm: 0.24 });
    doc = globalCommandRegistry.execute(doc, {
      type: 'doc.addPrintProfile',
      version: 1,
      params: { profile: dp2, assignBodyIds: ['body_2'], applyColor: false },
    });
    expect(doc.printProfiles).toHaveLength(2);
    expect(resolveBodyPrintProfile(doc, 'body_1')).toMatchObject({
      profile: { id: dp1.id },
      inherited: true,
    });
    expect(resolveBodyPrintProfile(doc, 'body_2')).toMatchObject({
      profile: { id: dp2.id },
      inherited: false,
    });
    expect(doc.bodies.body_2?.appearance).toBeUndefined();
    expect(effectiveNozzleMm(dp2)).toBe(0.6);
    expect(effectiveLayerHeightMm(dp2)).toBe(0.24);

    // 3. Assign with applyColor: true updates appearance to '3d-printed' with filament color
    doc = globalCommandRegistry.execute(doc, {
      type: 'body.setPrintProfile',
      version: 1,
      params: { bodyIds: ['body_2'], printProfileId: dp2.id, applyColor: true },
    });
    expect(doc.bodies.body_2?.appearance).toEqual({
      color: tpu.color,
      material: '3d-printed',
    });

    // 4. Quick update of nozzle/layer height and default promotion
    doc = globalCommandRegistry.execute(doc, {
      type: 'doc.updatePrintProfile',
      version: 1,
      params: { id: dp2.id, nozzleMm: 0.8, isDefault: true },
    });
    expect(getDefaultDocumentPrintProfile(doc)?.id).toBe(dp2.id);
    expect(effectiveNozzleMm(doc.printProfiles!.find((p: { id: string }) => p.id === dp2.id)!)).toBe(0.8);

    // 5. Multi-filament update & .krno serialize/parse round-trip preserves everything intact
    const pla2 = { ...pla, id: 'fil_pla_blue', color: '#2563eb' };
    doc = globalCommandRegistry.execute(doc, {
      type: 'doc.updatePrintProfile',
      version: 1,
      params: {
        id: dp2.id,
        materials: [
          { ...tpu, id: tpu.presetId },
          { ...pla2 },
        ],
      },
    });
    const parsed = parseGcad(serializeGcad(doc));
    expect(parsed.printProfiles).toHaveLength(2);
    const parsedDp2 = parsed.printProfiles!.find((p) => p.id === dp2.id)!;
    expect(profileMaterials(parsedDp2)).toHaveLength(2);
    expect(profileMaterials(parsedDp2)[1]?.color).toBe('#2563eb');
    expect(parsed.bodies.body_2?.printProfileId).toBe(dp2.id);
    expect(resolveBodyPrintProfile(parsed, 'body_2')?.profile.material.presetId).toBe('sainsmart-tpu-95a');

    // 6. Removing profile clears dangling body assignment and promotes remaining profile to default
    doc = globalCommandRegistry.execute(doc, {
      type: 'doc.removePrintProfile',
      version: 1,
      params: { id: dp2.id },
    });
    expect(doc.printProfiles).toHaveLength(1);
    expect(doc.bodies.body_2?.printProfileId).toBeUndefined();
    expect(getDefaultDocumentPrintProfile(doc)?.id).toBe(dp1.id);
  });

  it('sets, round-trips, and resets per-body Print Orientation', () => {
    let doc = createNewDocument('Print Orientation Test');
    doc.bodies = {
      body_1: { id: 'body_1', name: 'Bracket', color: '#ded8ce', visible: true, opacity: 1 },
    };

    // Default orientation is World +Z up
    expect(bodyPrintUpAxis(doc.bodies.body_1)).toEqual([0, 0, 1]);

    // Set a side face (+X normal) as the bottom face -> print-up becomes -X
    doc = globalCommandRegistry.execute(doc, {
      type: 'body.setPrintOrientation',
      version: 1,
      params: {
        bodyId: 'body_1',
        orientation: {
          bottomNormal: [2, 0, 0],
          bottomPoint: [10, 0, 5],
          faceName: 'F1',
        },
      },
    });
    expect(doc.bodies.body_1?.printOrientation?.bottomNormal).toEqual([1, 0, 0]);
    expect(bodyPrintUpAxis(doc.bodies.body_1)).toEqual([-1, 0, 0]);

    // Round-trip through .krno serialization
    const parsed = parseGcad(serializeGcad(doc));
    expect(parsed.bodies.body_1?.printOrientation).toEqual({
      bottomNormal: [1, 0, 0],
      bottomPoint: [10, 0, 5],
      faceName: 'F1',
    });
    expect(bodyPrintUpAxis(parsed.bodies.body_1)).toEqual([-1, 0, 0]);

    // Reset back to World Bottom (-Z)
    doc = globalCommandRegistry.execute(doc, {
      type: 'body.setPrintOrientation',
      version: 1,
      params: { bodyId: 'body_1', orientation: null },
    });
    expect(doc.bodies.body_1?.printOrientation).toBeUndefined();
    expect(bodyPrintUpAxis(doc.bodies.body_1)).toEqual([0, 0, 1]);
  });
});
