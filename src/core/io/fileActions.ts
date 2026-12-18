import type { KernelExportOptions } from '../../kernel/adapter';
import { exportDocumentFile, useKernelStore } from '../../kernel/client';
import { useDesignStore } from '../../session/designStore';
import { useDocumentStore } from '../commands/store';
import { serializeGcad } from '../document/format';
import { exportSolidsToBinaryStl } from './stl';

export function sanitizeFileName(name: string, fallback = 'part'): string {
  const cleaned = name.trim().replace(/[^a-zA-Z0-9._-]+/g, '_');
  return cleaned || fallback;
}

function downloadBlob(blob: Blob, filename: string): void {
  if (typeof document === 'undefined') return;
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Download prepared bytes, copying them out of any transferred buffer. */
export function downloadBytes(bytes: Uint8Array, filename: string, mime: string): void {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  downloadBlob(new Blob([copy.buffer], { type: mime }), filename);
}

const MIME_BY_EXT: Record<string, string> = {
  gcad: 'application/json',
  json: 'application/json',
  step: 'application/step',
  stp: 'application/step',
  stl: 'model/stl',
  obj: 'model/obj',
  glb: 'model/gltf-binary',
  gltf: 'model/gltf+json',
  brep: 'text/plain',
  smb: 'application/octet-stream',
  smp: 'application/octet-stream',
  usd: 'text/plain',
  usda: 'text/plain',
  dxf: 'application/dxf',
  svg: 'image/svg+xml',
};

import { assetKindForExtension } from './assetLibrary';
import { useAssetStore } from '../../session/assetStore';

export const IMPORTABLE_CAD_EXTENSIONS = [
  'step',
  'stp',
  'igs',
  'iges',
  'brep',
  'smb',
  'smp',
  'usda',
  'usd',
  'stl',
  'obj',
  '3mf',
] as const;
export const IMPORTABLE_ASSET_EXTENSIONS = ['svg', 'png', 'jpg', 'jpeg', 'webp'] as const;
export const IMPORT_ACCEPT_ATTR =
  '.krno,.gcad,.json,.svg,.png,.jpg,.jpeg,.webp,.step,.stp,.igs,.iges,.brep,.smb,.smp,.usda,.usd,.stl,.obj,.3mf';

/**
 * Downloads the open design as a `.krno` file. Saving into the library is
 * automatic and separate: this is the copy that leaves the app.
 */
export async function exportGcadFile(baseName?: string): Promise<void> {
  const doc = useDocumentStore.getState().document;
  const json = serializeGcad(doc);
  const stem = sanitizeFileName(baseName ?? doc.name);
  const lower = stem.toLowerCase();
  const filename = lower.endsWith('.krno')
    ? stem
    : lower.endsWith('.gcad')
      ? `${stem.slice(0, -5)}.krno`
      : `${stem}.krno`;
  downloadBlob(new Blob([json], { type: 'application/json' }), filename);
}

function designNameFromFilename(filename?: string): string | undefined {
  if (!filename) return undefined;
  const stem = filename.replace(/\.(krno|gcad|json)$/i, '').trim();
  return stem || undefined;
}

/**
 * A `.krno` or `.gcad` file opened from disk becomes a new design in the library. It gets a
 * fresh document id, so importing the same file twice cannot overwrite the first.
 */
export async function openGcadText(json: string, fallbackName?: string): Promise<void> {
  await useDesignStore.getState().importDocument(json, fallbackName);
}

export async function openGcadFile(file: File): Promise<void> {
  const text = await file.text();
  await openGcadText(text, designNameFromFilename(file.name));
}

export async function importAnyFile(file: File): Promise<void> {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'krno' || ext === 'gcad' || ext === 'json') {
    await openGcadFile(file);
    return;
  }
  if (assetKindForExtension(ext)) {
    await useAssetStore.getState().stageImportedFile(file);
    return;
  }
  throw new Error(
    `Unsupported file type '.${ext || 'unknown'}'. Supported formats: .krno, .gcad, .svg, .png, .jpg, .webp, .step, .stp, .igs, .iges, .brep, .smb, .smp, .usda, .usd, .stl, .obj, .3mf.`,
  );
}

export async function newGcadDocument(): Promise<void> {
  await useDesignStore.getState().newDesign();
}

export function exportStlFile(): boolean {
  const solids = useKernelStore.getState().solids;
  if (solids.length === 0) return false;
  const doc = useDocumentStore.getState().document;
  const stl = exportSolidsToBinaryStl(solids);
  const copy = new Uint8Array(stl.byteLength);
  copy.set(stl);
  downloadBlob(new Blob([copy.buffer], { type: 'model/stl' }), `${sanitizeFileName(doc.name)}.stl`);
  return true;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export async function exportModelFormat(
  filename: string,
  options?: KernelExportOptions,
  bodyIds?: string[],
): Promise<void> {
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'krno' || ext === 'gcad' || ext === 'json') {
    await exportGcadFile(filename);
    return;
  }
  const doc = useDocumentStore.getState().document;
  const data = await exportDocumentFile(doc, filename, options, bodyIds);
  const mime = MIME_BY_EXT[ext] ?? 'application/octet-stream';
  if (typeof data === 'string') {
    downloadBlob(new Blob([data], { type: mime }), filename);
    return;
  }
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  downloadBlob(new Blob([copy.buffer], { type: mime }), filename);
}

/**
 * Exports a single body as STEP and opens it in a fresh design via `solid.import`.
 */
export async function newDesignFromBody(bodyId: string, bodyName: string): Promise<void> {
  const doc = useDocumentStore.getState().document;
  const label = bodyName.trim() || 'Part';
  const safeStem = sanitizeFileName(label, 'part');
  const filename = `${safeStem}.step`;
  const data = await exportDocumentFile(
    doc,
    filename,
    { unit: 'mm', name: label, assembly: false },
    [bodyId],
  );
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const dataBase64 = bytesToBase64(bytes);
  await useDesignStore.getState().newDesign(label);
  useDocumentStore.getState().dispatch({
    type: 'solid.import',
    version: 1,
    params: {
      filename,
      dataBase64,
      name: label,
    },
    meta: { source: 'ui', label: `Import ${label}` },
  });
  await useDesignStore.getState().forceSave();
}
