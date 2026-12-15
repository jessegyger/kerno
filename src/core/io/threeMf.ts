/**
 * Minimal 3MF writer for the print plate.
 *
 * 3MF is an OPC package (a zip). A single plate is one core model. Several
 * plates follow the 3MF production extension the way Bambu Studio writes a
 * project: one model part per plate under 3D/Objects, relationships from the
 * root model, and Metadata/model_settings.config for plate names and the
 * object-to-plate map. Studio ignores that map unless the file is stamped
 * Application BambuStudio-* and carries a project config it will load.
 *
 * Mesh positions arrive plate-centred (the plate centre is 0, 0). Studio's
 * bed origin is the front-left corner, and later plates sit on a grid of
 * bed × 1.2 (PartPlate::LOGICAL_PART_PLATE_GAP). The multi-plate writer puts
 * that shift in each build item's transform so models stay on their plate.
 */

import { encodeBambuPaintColor } from '../../print/printPaint';

export interface ThreeMfObject {
  name: string;
  positions: Float32Array;
  indices: Uint32Array;
  /** 1-based extruder/filament slot for the object's base body color (defaults to 1). */
  extruder?: number;
  /** Optional 1-based palette color slot per triangle (0 = base filament). */
  paintSlots?: Uint16Array | number[];
  /** Optional 1-based extruder index mapping for each 1-based `paintSlots` value. */
  paintExtruders?: readonly number[];
}

export interface ThreeMfPlate {
  name: string;
  objects: ThreeMfObject[];
  /**
   * Bed this plate was laid out on, in millimetres. The multi-plate writer
   * uses the first plate's size as Studio's printable area and each plate's
   * own size to undo plate-centred coordinates.
   */
  size?: { width: number; depth: number; height?: number };
}

export interface ThreeMfExportOptions {
  /** Base filament color followed by project paint colors (hex `#rrggbb`). */
  filamentColors?: string[];
  /** Emit Bambu/Orca Metadata configs even when only one plate is exported. */
  includePlateConfig?: boolean;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A zip of stored entries: local headers, central directory, end record. */
export function zipStore(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const encoder = new TextEncoder();
  const entries = files.map((file) => ({ name: encoder.encode(file.name), data: file.data }));
  let total = 22;
  for (const entry of entries) total += 30 + entry.name.length + entry.data.length + 46 + entry.name.length;

  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  let at = 0;
  const central: { name: Uint8Array; crc: number; size: number; offset: number }[] = [];

  for (const entry of entries) {
    const crc = crc32(entry.data);
    const offset = at;
    view.setUint32(at, 0x04034b50, true); at += 4;
    view.setUint16(at, 20, true); at += 2;
    view.setUint16(at, 0x0800, true); at += 2;
    view.setUint16(at, 0, true); at += 2;
    view.setUint16(at, 0, true); at += 2;
    view.setUint16(at, 0x0021, true); at += 2;
    view.setUint32(at, crc, true); at += 4;
    view.setUint32(at, entry.data.length, true); at += 4;
    view.setUint32(at, entry.data.length, true); at += 4;
    view.setUint16(at, entry.name.length, true); at += 2;
    view.setUint16(at, 0, true); at += 2;
    out.set(entry.name, at); at += entry.name.length;
    out.set(entry.data, at); at += entry.data.length;
    central.push({ name: entry.name, crc, size: entry.data.length, offset });
  }

  const centralStart = at;
  for (const entry of central) {
    view.setUint32(at, 0x02014b50, true); at += 4;
    view.setUint16(at, 20, true); at += 2;
    view.setUint16(at, 20, true); at += 2;
    view.setUint16(at, 0x0800, true); at += 2;
    view.setUint16(at, 0, true); at += 2;
    view.setUint16(at, 0, true); at += 2;
    view.setUint16(at, 0x0021, true); at += 2;
    view.setUint32(at, entry.crc, true); at += 4;
    view.setUint32(at, entry.size, true); at += 4;
    view.setUint32(at, entry.size, true); at += 4;
    view.setUint16(at, entry.name.length, true); at += 2;
    view.setUint16(at, 0, true); at += 2;
    view.setUint16(at, 0, true); at += 2;
    view.setUint16(at, 0, true); at += 2;
    view.setUint16(at, 0, true); at += 2;
    view.setUint32(at, 0, true); at += 4;
    view.setUint32(at, entry.offset, true); at += 4;
    out.set(entry.name, at); at += entry.name.length;
  }

  const centralSize = at - centralStart;
  view.setUint32(at, 0x06054b50, true); at += 4;
  view.setUint16(at, 0, true); at += 2;
  view.setUint16(at, 0, true); at += 2;
  view.setUint16(at, central.length, true); at += 2;
  view.setUint16(at, central.length, true); at += 2;
  view.setUint32(at, centralSize, true); at += 4;
  view.setUint32(at, centralStart, true); at += 4;
  view.setUint16(at, 0, true); at += 2;
  return out;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function xmlNumber(value: number): string {
  const rounded = Math.round(value * 1e4) / 1e4;
  return Object.is(rounded, -0) || rounded === 0 ? '0' : String(rounded);
}

function normalizeColorGroupHex(raw: string): string {
  const cleaned = raw.trim().replace(/^#/, '').toUpperCase();
  if (/^[0-9A-F]{6}$/.test(cleaned)) return `#${cleaned}FF`;
  if (/^[0-9A-F]{8}$/.test(cleaned)) return `#${cleaned}`;
  return '#D8D2C8FF';
}

function buildColorGroupXml(id: number, filamentColors: readonly string[]): string {
  if (filamentColors.length === 0) return '';
  const colors = filamentColors
    .map((hex) => `<m:color color="${normalizeColorGroupHex(hex)}"/>`)
    .join('');
  return `<m:colorgroup id="${id}">${colors}</m:colorgroup>`;
}

function objectHasPaintAttrs(object: ThreeMfObject): boolean {
  const baseExtruder = Math.max(1, Math.floor(object.extruder ?? 1));
  if (baseExtruder > 1) return true;
  const slots = object.paintSlots;
  if (!slots) return false;
  for (let i = 0; i < slots.length; i += 1) {
    if ((slots[i] ?? 0) > 0) return true;
  }
  return false;
}

function objectXml(
  object: ThreeMfObject,
  id: number,
  uuid?: string,
  colorGroup?: { id: number; count: number },
): string {
  const parts: string[] = [];
  const uuidAttr = uuid ? ` p:UUID="${uuid}"` : '';
  const baseExtruder = Math.max(1, Math.floor(object.extruder ?? 1));
  const baseColorIdx = colorGroup
    ? Math.min(Math.max(0, baseExtruder - 1), colorGroup.count - 1)
    : -1;
  const objColorAttrs =
    colorGroup && baseColorIdx >= 0 ? ` pid="${colorGroup.id}" pindex="${baseColorIdx}"` : '';
  parts.push(
    `<object id="${id}"${uuidAttr} type="model" name="${escapeXml(object.name || `Body ${id}`)}"${objColorAttrs}>`,
  );

  // Weld coincident vertices (at the 1e-4 mm XML output precision) so adjacent
  // B-rep faces share topology and export as a watertight manifold mesh.
  const vertCount = Math.floor(object.positions.length / 3);
  const remap = new Uint32Array(vertCount);
  const vertMap = new Map<string, number>();
  const uniqueVerts: string[] = [];
  for (let v = 0; v < vertCount; v += 1) {
    const x = xmlNumber(object.positions[v * 3]);
    const y = xmlNumber(object.positions[v * 3 + 1]);
    const z = xmlNumber(object.positions[v * 3 + 2]);
    const key = `${x},${y},${z}`;
    let mapped = vertMap.get(key);
    if (mapped === undefined) {
      mapped = uniqueVerts.length;
      vertMap.set(key, mapped);
      uniqueVerts.push(`<vertex x="${x}" y="${y}" z="${z}"/>`);
    }
    remap[v] = mapped;
  }

  parts.push('<mesh><vertices>');
  for (let i = 0; i < uniqueVerts.length; i += 1) {
    parts.push(uniqueVerts[i]);
  }
  parts.push('</vertices><triangles>');
  const slots = object.paintSlots;
  for (let i = 0, tri = 0; i + 2 < object.indices.length; i += 3, tri += 1) {
    const v1 = remap[object.indices[i]];
    const v2 = remap[object.indices[i + 1]];
    const v3 = remap[object.indices[i + 2]];
    if (v1 === v2 || v2 === v3 || v3 === v1) continue;
    const slot = slots ? (slots[tri] ?? 0) : 0;
    const extruderIndex = slot > 0 ? (object.paintExtruders?.[slot - 1] ?? slot + 1) : 0;
    const triExtruder = extruderIndex > 0 ? extruderIndex : baseExtruder;
    const paintExtruder = extruderIndex > 0 ? extruderIndex : baseExtruder > 1 ? baseExtruder : 0;
    const colorAttrs =
      colorGroup && colorGroup.count > 0
        ? (() => {
            const colorIdx = Math.min(Math.max(0, triExtruder - 1), colorGroup.count - 1);
            return ` pid="${colorGroup.id}" p1="${colorIdx}" p2="${colorIdx}" p3="${colorIdx}"`;
          })()
        : '';
    const paintAttrs =
      paintExtruder > 0
        ? (() => {
            const paintCode = encodeBambuPaintColor(paintExtruder);
            return paintCode
              ? ` paint_color="${paintCode}" slic3rpe:mmu_segmentation="${paintCode}"`
              : '';
          })()
        : '';
    parts.push(`<triangle v1="${v1}" v2="${v2}" v3="${v3}"${colorAttrs}${paintAttrs}/>`);
  }
  parts.push('</triangles></mesh></object>');
  return parts.join('');
}

export function buildThreeMfModel(
  objects: ThreeMfObject[],
  title = 'Kerno print',
  options?: { bambuMetadata?: boolean; filamentColors?: readonly string[]; transform?: string },
): string {
  const filamentColors = options?.filamentColors ?? [];
  const hasColors = filamentColors.length > 0;
  const hasPaintAttrs = objects.some(objectHasPaintAttrs);
  const colorGroupId = objects.length + 1;
  const colorGroup = hasColors ? { id: colorGroupId, count: filamentColors.length } : undefined;
  const colorGroupXml = hasColors ? buildColorGroupXml(colorGroupId, filamentColors) : '';
  const resources =
    colorGroupXml +
    objects.map((object, index) => objectXml(object, index + 1, undefined, colorGroup)).join('');
  const itemTransform = options?.transform ?? IDENTITY_TRANSFORM;
  const items = objects
    .map((_, index) => `<item objectid="${index + 1}" transform="${itemTransform}"/>`)
    .join('');
  const bambuNs = options?.bambuMetadata ? ` xmlns:BambuStudio="${BBL_XMLNS}"` : '';
  const matNs = hasColors ? ` xmlns:m="${MAT_XMLNS}"` : '';
  const slic3rNs = hasPaintAttrs ? ` xmlns:slic3rpe="${SLIC3RPE_XMLNS}"` : '';
  const bambuMeta = options?.bambuMetadata
    ? `<metadata name="Application">${BAMBU_APPLICATION}</metadata>` +
      '<metadata name="BambuStudio:3mfVersion">1</metadata>'
    : '';
  return (
    '<?xml version="1.0" encoding="UTF-8"?>' +
    `<model unit="millimeter" xml:lang="en-US" xmlns="${CORE_XMLNS}"${bambuNs}${matNs}${slic3rNs}>` +
    bambuMeta +
    `<metadata name="Title">${escapeXml(title)}</metadata>` +
    `<resources>${resources}</resources>` +
    `<build>${items}</build>` +
    '</model>'
  );
}

export function buildModelSettingsConfig(
  plates: {
    name: string;
    objectIds: number[];
    objectNames: string[];
    /** 1-based extruder slot per object. Defaults to 1. */
    extruders?: number[];
    /** Mesh object id inside the plate's model part. Defaults to 1. */
    partIds?: number[];
    /** Build-item transform for each object, in Studio's shared bed space. */
    transforms?: string[];
  }[],
): string {
  const objectBlocks: string[] = [];
  const plateBlocks: string[] = [];
  const assembleItems: string[] = [];
  plates.forEach((plate, plateIndex) => {
    const instances: string[] = [];
    plate.objectIds.forEach((objId, idx) => {
      const name = escapeXml(plate.objectNames[idx] || `Body ${objId}`);
      const partId = plate.partIds?.[idx] ?? 1;
      const extruder = Math.max(1, Math.floor(plate.extruders?.[idx] ?? 1));
      objectBlocks.push(
        `<object id="${objId}">` +
          `<metadata key="name" value="${name}"/>` +
          `<metadata key="extruder" value="${extruder}"/>` +
          `<part id="${partId}" subtype="normal_part"><metadata key="name" value="${name}"/><metadata key="extruder" value="${extruder}"/></part>` +
          '</object>',
      );
      instances.push(
        '<model_instance>' +
          `<metadata key="object_id" value="${objId}"/>` +
          '<metadata key="instance_id" value="0"/>' +
          `<metadata key="identify_id" value="${objId}"/>` +
          '</model_instance>',
      );
      const transform = plate.transforms?.[idx];
      if (transform) {
        assembleItems.push(
          `<assemble_item object_id="${objId}" instance_id="0" transform="${transform}" offset="0 0 0"/>`,
        );
      }
    });
    plateBlocks.push(
      '<plate>' +
        `<metadata key="plater_id" value="${plateIndex + 1}"/>` +
        `<metadata key="plater_name" value="${escapeXml(plate.name || `Plate ${plateIndex + 1}`)}"/>` +
        '<metadata key="locked" value="false"/>' +
        instances.join('') +
        '</plate>',
    );
  });
  const assemble = assembleItems.length > 0 ? `<assemble>${assembleItems.join('')}</assemble>` : '';
  return (
    '<?xml version="1.0" encoding="UTF-8"?>' +
    `<config>${objectBlocks.join('')}${plateBlocks.join('')}${assemble}</config>`
  );
}

export function exportMeshesTo3mf(objects: ThreeMfObject[], title = 'Kerno print'): Uint8Array {
  const encoder = new TextEncoder();
  const contentTypes =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>' +
    '</Types>';
  const relationships =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>' +
    '</Relationships>';
  return zipStore([
    { name: '[Content_Types].xml', data: encoder.encode(contentTypes) },
    { name: '_rels/.rels', data: encoder.encode(relationships) },
    { name: '3D/3dmodel.model', data: encoder.encode(buildThreeMfModel(objects, title)) },
  ]);
}

/**
 * Writes only filament swatch slots into `project_settings.config`, omitting
 * machine, nozzle_diameter, printable_area, and process keys so Bambu Studio
 * keeps the user's active printer, nozzle, and slicing profiles untouched.
 */
export function buildProjectSettingsConfig(filamentColors: readonly string[]): string {
  const normalized = filamentColors.map((hex) => hex.toUpperCase());
  if (normalized.length === 0) return '{}';
  return JSON.stringify(
    {
      filament_colour: normalized,
      filament_type: normalized.map(() => 'PLA'),
      // Studio rejects a project whose filament variant lists are shorter than
      // filament_colour (filament_variant_lengths_valid) and then drops plates.
      filament_self_index: normalized.map((_, index) => String(index + 1)),
      filament_extruder_variant: normalized.map(() => '1'),
    },
    null,
    2,
  );
}

const CORE_XMLNS = 'http://schemas.microsoft.com/3dmanufacturing/core/2015/02';
const MAT_XMLNS = 'http://schemas.microsoft.com/3dmanufacturing/material/2015/02';
const PROD_XMLNS = 'http://schemas.microsoft.com/3dmanufacturing/production/2015/06';
const BBL_XMLNS = 'http://schemas.bambulab.com/package/2021';
const SLIC3RPE_XMLNS = 'http://schemas.slic3r.org/3mf/2017/06';
const MODEL_REL_TYPE = 'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel';
/**
 * Studio treats Application `BambuStudio-*` as its own project and only loads
 * plate config when that version parses (the fourth number folds into the
 * patch). 02.00.00.00 is newer than the 1.5.9 plate-origin translation and
 * skips the pre-2.0 prime-tower rewrite.
 */
const BAMBU_APPLICATION = 'BambuStudio-02.00.00.00';
const DEFAULT_BED = { width: 256, depth: 256, height: 256 };
const IDENTITY_TRANSFORM = '1 0 0 0 1 0 0 0 1 0 0 0';

function productionUuid(n: number): string {
  return `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
}

/** PartPlateList::compute_colum_count. */
function bambuColumnCount(count: number): number {
  if (count <= 1) return 1;
  const value = Math.sqrt(count);
  const rounded = Math.round(value);
  return value > rounded ? rounded + 1 : rounded;
}

/** PartPlateList::compute_origin, with LOGICAL_PART_PLATE_GAP = 1/5. */
function bambuPlateOrigin(
  index: number,
  count: number,
  width: number,
  depth: number,
): { x: number; y: number } {
  const cols = bambuColumnCount(count);
  const col = index % cols;
  const row = Math.floor(index / cols);
  return { x: col * width * 1.2, y: -row * depth * 1.2 };
}

function plateTransform(x: number, y: number): string {
  return `1 0 0 0 1 0 0 0 1 ${xmlNumber(x)} ${xmlNumber(y)} 0`;
}

function bedOf(
  plate: ThreeMfPlate | undefined,
  fallback: { width: number; depth: number; height: number },
): { width: number; depth: number; height: number } {
  return {
    width: plate?.size?.width ?? fallback.width,
    depth: plate?.size?.depth ?? fallback.depth,
    height: plate?.size?.height ?? fallback.height,
  };
}

function relationshipsXml(targets: { target: string; id: string }[]): string {
  const rels = targets
    .map(
      (rel) =>
        `<Relationship Target="${rel.target}" Id="${rel.id}" Type="${MODEL_REL_TYPE}"/>`,
    )
    .join('');
  return (
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    rels +
    '</Relationships>'
  );
}

function buildPlateModel(
  objects: { object: ThreeMfObject; id: number }[],
  filamentColors: readonly string[] = [],
): string {
  const hasColors = filamentColors.length > 0;
  const hasPaintAttrs = objects.some(({ object }) => objectHasPaintAttrs(object));
  const maxId = objects.reduce((m, o) => Math.max(m, o.id), 0);
  const colorGroupId = maxId + 1;
  const colorGroup = hasColors ? { id: colorGroupId, count: filamentColors.length } : undefined;
  const colorGroupXml = hasColors ? buildColorGroupXml(colorGroupId, filamentColors) : '';
  const resources =
    colorGroupXml +
    objects
      .map(({ object, id }) => objectXml(object, id, productionUuid(id), colorGroup))
      .join('');
  const matNs = hasColors ? ` xmlns:m="${MAT_XMLNS}"` : '';
  const slic3rNs = hasPaintAttrs ? ` xmlns:slic3rpe="${SLIC3RPE_XMLNS}"` : '';
  return (
    '<?xml version="1.0" encoding="UTF-8"?>' +
    `<model unit="millimeter" xml:lang="en-US" xmlns="${CORE_XMLNS}"${matNs}${slic3rNs} xmlns:p="${PROD_XMLNS}" requiredextensions="p">` +
    `<resources>${resources}</resources><build></build></model>`
  );
}

function buildProductionRoot(
  title: string,
  items: { id: number; name: string; path: string; transform: string }[],
): string {
  const resources = items
    .map((item) => {
      const name = escapeXml(item.name || `Body ${item.id}`);
      return (
        `<object id="${item.id}" p:UUID="${productionUuid(item.id)}" type="model" name="${name}">` +
        '<components>' +
        `<component p:path="${escapeXml(item.path)}" objectid="${item.id}" p:UUID="${productionUuid(item.id + 100000)}" transform="${IDENTITY_TRANSFORM}"/>` +
        '</components></object>'
      );
    })
    .join('');
  const buildItems = items
    .map(
      (item) =>
        `<item objectid="${item.id}" p:UUID="${productionUuid(item.id + 200000)}" transform="${item.transform}" printable="1"/>`,
    )
    .join('');
  return (
    '<?xml version="1.0" encoding="UTF-8"?>' +
    `<model unit="millimeter" xml:lang="en-US" xmlns="${CORE_XMLNS}" xmlns:p="${PROD_XMLNS}" requiredextensions="p">` +
    `<metadata name="Title">${escapeXml(title)}</metadata>` +
    `<resources>${resources}</resources>` +
    `<build p:UUID="${productionUuid(900000)}">${buildItems}</build>` +
    '</model>'
  );
}

/**
 * Bambu Studio creates one plate per `<plate>` only when it loads the file as
 * its own project, then places each instance by its world transform
 * (PartPlateList::reload_all_objects). A flat model of plate-centred meshes
 * lands every body on plate 1.
 */
function exportBambuPlates(
  plates: ThreeMfPlate[],
  title: string,
  options?: ThreeMfExportOptions,
): Uint8Array {
  const encoder = new TextEncoder();
  const bed = bedOf(plates[0], DEFAULT_BED);
  const items: { id: number; name: string; path: string; transform: string }[] = [];
  const plateEntries: {
    name: string;
    objectIds: number[];
    objectNames: string[];
    extruders: number[];
    partIds: number[];
    transforms: string[];
  }[] = [];
  const plateFiles: { name: string; data: Uint8Array }[] = [];

  plates.forEach((plate, plateIndex) => {
    const size = bedOf(plate, bed);
    const origin = bambuPlateOrigin(plateIndex, plates.length, bed.width, bed.depth);
    const transform = plateTransform(origin.x + size.width / 2, origin.y + size.depth / 2);
    const path = `/3D/Objects/object_${plateIndex + 1}.model`;
    const meshes: { object: ThreeMfObject; id: number }[] = [];
    const objectIds: number[] = [];
    const objectNames: string[] = [];
    const extruders: number[] = [];
    const partIds: number[] = [];
    const transforms: string[] = [];
    for (const object of plate.objects) {
      const id = items.length + 1;
      meshes.push({ object, id });
      items.push({ id, name: object.name || `Body ${id}`, path, transform });
      objectIds.push(id);
      objectNames.push(object.name || `Body ${id}`);
      extruders.push(Math.max(1, Math.floor(object.extruder ?? 1)));
      partIds.push(id);
      transforms.push(transform);
    }
    plateFiles.push({
      name: path.slice(1),
      data: encoder.encode(buildPlateModel(meshes, options?.filamentColors ?? [])),
    });
    plateEntries.push({ name: plate.name, objectIds, objectNames, extruders, partIds, transforms });
  });

  const contentTypes =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>' +
    '<Default Extension="png" ContentType="image/png"/>' +
    '<Default Extension="gcode" ContentType="text/x.gcode"/>' +
    '<Default Extension="config" ContentType="text/plain"/>' +
    '</Types>';
  const entries: { name: string; data: Uint8Array }[] = [
    { name: '[Content_Types].xml', data: encoder.encode(contentTypes) },
    {
      name: '_rels/.rels',
      data: encoder.encode(relationshipsXml([{ target: '/3D/3dmodel.model', id: 'rel-1' }])),
    },
    { name: '3D/3dmodel.model', data: encoder.encode(buildProductionRoot(title, items)) },
    {
      name: '3D/_rels/3dmodel.model.rels',
      data: encoder.encode(
        relationshipsXml(
          plateFiles.map((file, index) => ({ target: `/${file.name}`, id: `rel-${index + 1}` })),
        ),
      ),
    },
    ...plateFiles,
    {
      name: 'Metadata/model_settings.config',
      data: encoder.encode(buildModelSettingsConfig(plateEntries)),
    },
  ];
  return zipStore(entries);
}

/**
 * Export one or more build plates into a Bambu Studio / OrcaSlicer-compatible
 * 3MF. One plate keeps a single core model. Several plates use Studio's
 * production-extension layout: a model part per plate, plate names, and an
 * object transform on each plate's grid cell.
 */
export function exportPlatesTo3mf(
  plates: ThreeMfPlate[],
  title = 'Kerno print',
  options?: ThreeMfExportOptions,
): Uint8Array {
  const nonEmpty = plates.filter((p) => p.objects.length > 0);
  const hasPaint = nonEmpty.some((p) =>
    p.objects.some((o) => o.paintSlots?.some((slot) => slot > 0)),
  );
  const hasCustomName = nonEmpty.some((p, idx) => p.name && p.name !== `Plate ${idx + 1}`);
  const wantConfig =
    nonEmpty.length > 1 ||
    hasPaint ||
    hasCustomName ||
    Boolean(options?.includePlateConfig) ||
    Boolean(options?.filamentColors && options.filamentColors.length > 0);
  if (!wantConfig) {
    return exportMeshesTo3mf(nonEmpty[0]?.objects ?? [], title);
  }
  if (nonEmpty.length > 1) {
    return exportBambuPlates(nonEmpty, title, options);
  }
  const encoder = new TextEncoder();
  const allObjects: ThreeMfObject[] = nonEmpty[0]?.objects ?? [];
  const contentTypes =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>' +
    '</Types>';
  const relationships =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>' +
    '</Relationships>';
  const singleBed = bedOf(nonEmpty[0], DEFAULT_BED);
  const singleTransform = plateTransform(singleBed.width / 2, singleBed.depth / 2);
  // Emit a clean Standard 3MF for single-plate exports (no Bambu Metadata/model_settings.config
  // or project_settings.config) so Bambu Studio triggers its Standard 3MF Color Matching dialog
  // without overriding the user's active printer, nozzle, process, or filament profiles.
  const entries: { name: string; data: Uint8Array }[] = [
    { name: '[Content_Types].xml', data: encoder.encode(contentTypes) },
    { name: '_rels/.rels', data: encoder.encode(relationships) },
    {
      name: '3D/3dmodel.model',
      data: encoder.encode(
        buildThreeMfModel(allObjects, title, {
          filamentColors: options?.filamentColors,
          transform: singleTransform,
        }),
      ),
    },
  ];
  return zipStore(entries);
}
