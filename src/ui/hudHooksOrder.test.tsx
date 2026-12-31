import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { useMoveStore } from '../solid/moveSession';
import { useFilletStore } from '../solid/filletSession';
import { useChamferStore } from '../solid/chamferSession';
import { useExtrudeStore } from '../solid/session';
import { useHoleStore } from '../solid/holeSession';
import { useThreadStore } from '../solid/threadSession';
import { usePluginToolStore } from '../plugins/session';
import '../plugins/registry';
import { useTextSession } from '../sketch/textSession';
import { sketchTools, toolForFeature } from '../sketch/registry';
import '../sketch/textTool';
import { toolColorFor } from './toolbarCatalog';
import { cssVar } from './theme';
import { useConstructionPlaneStore } from '../construction/constructionPlaneSession';
import { useSectionAnalysisStore } from '../solid/sectionAnalysisSession';
import { useMeasureStore } from '../measure/measureSession';
import { useOverhangStore } from '../print/overhangAnalysis';
import { MoveHud } from './MoveHud';
import { FilletHud } from './FilletHud';
import { ChamferHud } from './ChamferHud';
import { ExtrudeHud } from './ExtrudeHud';
import { HoleHud } from './HoleHud';
import { ThreadHud } from './ThreadHud';
import { PluginHud } from '../plugins/PluginHud';
import { TextHud } from './TextHud';
import { ConstructionPlaneHud } from './ConstructionPlaneHud';
import { SectionAnalysisHud } from './SectionAnalysisHud';
import { MeasureHud } from './MeasureHud';
import { OverhangHud } from './OverhangHud';

const HOOK_NAME_RE = /^use[A-Z]/;

function isHookCall(node: ts.Node): string | null {
  if (!ts.isCallExpression(node)) return null;
  const expr = node.expression;
  if (ts.isIdentifier(expr) && HOOK_NAME_RE.test(expr.text)) return expr.text;
  return null;
}

function collectHooksInNode(root: ts.Node): { name: string; pos: number }[] {
  const hits: { name: string; pos: number }[] = [];
  const visit = (node: ts.Node) => {
    // Do not descend into nested functions/arrows/callbacks — those are not top-level hooks of this component.
    if (
      node !== root &&
      (ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isArrowFunction(node) ||
        ts.isMethodDeclaration(node))
    ) {
      return;
    }
    const hook = isHookCall(node);
    if (hook) hits.push({ name: hook, pos: node.getStart() });
    ts.forEachChild(node, visit);
  };
  visit(root);
  return hits;
}

function statementAlwaysReturns(stmt: ts.Statement): boolean {
  if (ts.isReturnStatement(stmt)) return true;
  if (ts.isBlock(stmt)) {
    return stmt.statements.some((s) => statementAlwaysReturns(s));
  }
  return false;
}

function statementMayReturnEarly(stmt: ts.Statement): boolean {
  if (ts.isReturnStatement(stmt)) return true;
  if (ts.isIfStatement(stmt)) {
    if (statementAlwaysReturns(stmt.thenStatement)) return true;
    if (stmt.elseStatement && statementAlwaysReturns(stmt.elseStatement)) return true;
  }
  if (ts.isSwitchStatement(stmt)) {
    return stmt.caseBlock.clauses.some((c) => c.statements.some((s) => statementMayReturnEarly(s)));
  }
  return false;
}

function findHooksAfterEarlyReturn(filePath: string): string[] {
  const sourceText = fs.readFileSync(filePath, 'utf8');
  const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const violations: string[] = [];

  const checkFunctionBody = (fnName: string, body: ts.Block) => {
    if (!/^[A-Z]/.test(fnName)) return;
    let firstReturnLine: number | null = null;
    for (const stmt of body.statements) {
      if (firstReturnLine !== null) {
        const hooks = collectHooksInNode(stmt);
        for (const h of hooks) {
          const line = sf.getLineAndCharacterOfPosition(h.pos).line + 1;
          violations.push(
            `${path.basename(filePath)}:${line} (${fnName}) calls ${h.name}() after early return at line ${firstReturnLine}`,
          );
        }
      } else if (statementMayReturnEarly(stmt)) {
        // Ignore a final return statement that renders JSX with no following statements.
        firstReturnLine = sf.getLineAndCharacterOfPosition(stmt.getStart()).line + 1;
      }
    }
  };

  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name && node.body) {
      checkFunctionBody(node.name.text, node.body);
    } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      if (
        (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer)) &&
        ts.isBlock(node.initializer.body)
      ) {
        checkFunctionBody(node.name.text, node.initializer.body);
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
  return violations;
}

function renderWithStoreState<T extends object>(
  store: { getState: () => T; getInitialState: () => T; setState: (p: Partial<T>) => void },
  patch: Partial<T>,
  render: () => string,
): string {
  const initial = store.getInitialState();
  const savedInitial = { ...initial };
  const savedCurrent = { ...store.getState() };
  store.setState(patch);
  Object.assign(initial, store.getState());
  try {
    return render();
  } finally {
    Object.assign(initial, savedInitial);
    store.setState(savedCurrent);
  }
}

describe('HUD React rules-of-hooks guard', () => {
  it('never calls a React hook after an early return in any src/ui/*Hud*.tsx component', () => {
    const uiDir = path.resolve(__dirname);
    const files = fs
      .readdirSync(uiDir)
      .filter((name) => name.endsWith('.tsx') && !name.includes('.test.') && name.includes('Hud'))
      .sort()
      .map((name) => path.join(uiDir, name));

    expect(files.length).toBeGreaterThan(20);
    const violations = files.flatMap((file) => findHooksAfterEarlyReturn(file));
    expect(violations).toEqual([]);
  });
});

describe('HUD smoke renders', () => {
  it('renders Split Body plugin HUD cleanly with numbered Bodies & Splitting Tool steps and QuickPlaneButton', () => {
    const html = renderWithStoreState(
      usePluginToolStore,
      {
        active: true,
        pluginId: 'split-body',
        editingId: null,
        values: {
          bodies: [{ bodyId: 'body_1', origin: [0, 0, 0], normal: [0, 0, 1], x: [1, 0, 0], y: [0, 1, 0] }],
          plane: null,
          extendTool: true,
        },
        pickMode: { kind: 'plane', inputId: 'plane' },
        error: null,
      },
      () => renderToStaticMarkup(<PluginHud />),
    );
    expect(html).toContain('Split Body');
    expect(html).toContain('aria-label="New construction plane"');
    expect(html).toContain('1 body');
    expect(html).toContain('Plane');
    expect(html).toContain('data-step-state="done"');
    expect(html).toContain('data-step-state="active"');
  });

  it('renders MoveHud with folder tabs, selection step badge, and connected Mode toggle', () => {
    const html = renderWithStoreState(
      useMoveStore,
      {
        active: true,
        target: 'body',
        moveType: 'free',
        bodyIds: [],
        faces: [],
        p2pOrigin: null,
        p2pTargetLocked: false,
        copy: false,
        activeEdit: null,
        error: null,
      },
      () => renderToStaticMarkup(<MoveHud />),
    );
    expect(html).toContain('Move');
    expect(html).toContain('role="tablist"');
    expect(html).toContain('Bodies');
    expect(html).toContain('Faces');
    expect(html).toContain('Select bodies');
    expect(html).toContain('data-step-state="active"');
    expect(html).toContain('aria-required="true"');
    expect(html).toContain('Mode');
    expect(html).toContain('Free Move');
    expect(html).toContain('Point to Point');
    expect(html).toContain('gcad-hud-segmented-connected');
  });

  it('renders built-in Combine plugin HUD with numbered steps, Cut Clearance presets, and connected Operation toggle', () => {
    const html = renderWithStoreState(
      usePluginToolStore,
      {
        active: true,
        pluginId: 'combine',
        editingId: null,
        values: {
          target: { bodyId: 'body_1', origin: [0, 0, 0], normal: [0, 0, 1], x: [1, 0, 0], y: [0, 1, 0] },
          tools: [],
          operation: 'cut',
          keepTools: false,
          clearanceEnabled: true,
          clearance: '0.2',
          clearanceScope: 'all',
          clearanceFaces: [],
        },
        pickMode: { kind: 'bodies', inputId: 'tools' },
        activeGizmoInputId: null,
        error: null,
      },
      () => renderToStaticMarkup(<PluginHud />),
    );
    expect(html).toContain('Combine');
    expect(html).toContain('Tool Bodies');
    expect(html).toContain('data-step-state="done"');
    expect(html).toContain('data-step-state="active"');
    expect(html).toContain('Operation');
    expect(html).toContain('gcad-hud-segmented-connected');
    expect(html).toContain('Cut Clearance');
    expect(html).toContain('All Faces');
    expect(html).toContain('Pick Faces');
  });

  it('renders built-in Rectangular Pattern plugin HUD with folder tabs, selection step badge, Mode/Step/Operation connected toggles', () => {
    const html = renderWithStoreState(
      usePluginToolStore,
      {
        active: true,
        pluginId: 'pattern-rect',
        editingId: null,
        values: {
          type: 'bodies',
          bodies: [{ bodyId: 'body_1', origin: [0, 0, 0], normal: [0, 0, 1], x: [1, 0, 0], y: [0, 1, 0] }],
          faces: [],
          mode: 'distance',
          count1: 3,
          distance1: '20',
          count2: 1,
          distance2: '0',
          stepType: 'total',
          operation: 'newBody',
        },
        pickMode: null,
        activeGizmoInputId: null,
        error: null,
      },
      () => renderToStaticMarkup(<PluginHud />),
    );
    expect(html).toContain('Rectangular Pattern');
    expect(html).toContain('role="tablist"');
    expect(html).toContain('Bodies');
    expect(html).toContain('Faces');
    expect(html).toContain('data-step-state="done"');
    expect(html).toContain('Mode');
    expect(html).toContain('Distance');
    expect(html).toContain('Between Points');
    expect(html).toContain('Axis 1');
    expect(html).toContain('Axis 2');
    expect(html).toContain('Step');
    expect(html).toContain('Operation');
    expect(html).toContain('gcad-hud-segmented-connected');
  });

  it('renders built-in Circular Pattern plugin HUD with folder tabs, numbered steps, icon-only Origin toggle, and connected Extent/Operation', () => {
    const html = renderWithStoreState(
      usePluginToolStore,
      {
        active: true,
        pluginId: 'pattern-circ',
        editingId: null,
        values: {
          type: 'bodies',
          bodies: [{ bodyId: 'body_1', origin: [0, 0, 0], normal: [0, 0, 1], x: [1, 0, 0], y: [0, 1, 0] }],
          faces: [],
          axis: null,
          center: null,
          patternType: 'full',
          count: 4,
          angle: '180',
          flip: false,
          operation: 'newBody',
        },
        pickMode: { kind: 'axis', inputId: 'axis' },
        activeGizmoInputId: null,
        error: null,
      },
      () => renderToStaticMarkup(<PluginHud />),
    );
    expect(html).toContain('Circular Pattern');
    expect(html).toContain('role="tablist"');
    expect(html).toContain('Bodies');
    expect(html).toContain('Faces');
    expect(html).toContain('Toggle Origin Axes');
    expect(html).toContain('Extent');
    expect(html).toContain('Full');
    expect(html).toContain('Angle');
    expect(html).toContain('Symmetric');
    expect(html).toContain('Operation');
    expect(html).toContain('gcad-hud-segmented-connected');
  });

  it('renders Pattern Along Path plugin HUD with folder tabs, numbered steps, Tangent Chain checkbox, and connected toggles', () => {
    const html = renderWithStoreState(
      usePluginToolStore,
      {
        active: true,
        pluginId: 'pattern-path',
        values: {
          type: 'bodies',
          bodies: [{ bodyId: 'body_1', origin: [0, 0, 0], normal: [0, 0, 1], x: [1, 0, 0], y: [0, 1, 0] }],
          faces: [],
          path: null,
          tangentChain: true,
          count: 4,
          distance: '0',
          spacingType: 'extent',
          directionType: 'oneSide',
          orientation: 'pathDirection',
          startPoint: 0,
          flip: false,
          operation: 'newBody',
        },
        pickMode: { kind: 'path', inputId: 'path' },
        error: null,
      },
      () => renderToStaticMarkup(<PluginHud />),
    );
    expect(html).toContain('Pattern Along Path');
    expect(html).toContain('role="tablist"');
    expect(html).toContain('1 body');
    expect(html).toContain('Pick Path');
    expect(html).toContain('data-step-state="done"');
    expect(html).toContain('data-step-state="active"');
    expect(html).toContain('Tangent Chain');
    expect(html).toContain('Distribution');
    expect(html).toContain('Align');
    expect(html).toContain('Operation');
    expect(html).toContain('gcad-hud-segmented-connected');
  });

  it('renders Shell plugin HUD with numbered Faces step badge and Thickness input', () => {
    const html = renderWithStoreState(
      usePluginToolStore,
      {
        active: true,
        pluginId: 'shell',
        editingId: null,
        values: {
          mode: 'faces',
          faces: [
            {
              bodyId: 'body_1',
              faceName: 'box.top',
              origin: [0, 0, 10],
              normal: [0, 0, 1],
              x: [1, 0, 0],
              y: [0, 1, 0],
            },
          ],
          thickness: '2',
        },
        pickMode: null,
        activeGizmoInputId: 'thickness',
        error: null,
      },
      () => renderToStaticMarkup(<PluginHud />),
    );
    expect(html).toContain('Shell');
    expect(html).toContain('1 face');
    expect(html).toContain('data-step-state="done"');
    expect(html).toContain('Thickness');
  });

  it('renders built-in Draft plugin HUD with folder tabs, numbered steps, Tangent Chain checkbox, and connected toggles', () => {
    const html = renderWithStoreState(
      usePluginToolStore,
      {
        active: true,
        pluginId: 'draft',
        editingId: null,
        values: {
          draftType: 'fixedPlane',
          pullPlane: null,
          partingTool: null,
          faces: [],
          fixedEdges: [],
          angleMode: 'relative',
          partingLineType: 'move',
          direction: 'oneSide',
          angle: '5',
          angle2: '5',
          flipPullDirection: false,
          tangentChain: true,
        },
        pickMode: { kind: 'plane', inputId: 'pullPlane' },
        activeGizmoInputId: null,
        error: null,
      },
      () => renderToStaticMarkup(<PluginHud />),
    );
    expect(html).toContain('Draft');
    expect(html).toContain('role="tablist"');
    expect(html).toContain('Fixed Plane');
    expect(html).toContain('Parting Line');
    expect(html).toContain('Base Plane');
    expect(html).toContain('Draft Faces');
    expect(html).toContain('Tangent Chain');
    expect(html).toContain('gcad-hud-segmented-connected');
  });

  it('renders FilletHud with Fillet/Chamfer tabs, selection step badge, and connected Type/Profile/Corner toggles', () => {
    const html = renderWithStoreState(
      useFilletStore,
      {
        active: true,
        edges: [],
        vertices: [],
        radius: '2',
        filletType: 'constant',
        continuity: 'circular',
        cornerFlavor: 'patch',
        concentricWall: false,
        tangentChain: true,
        error: null,
      },
      () => renderToStaticMarkup(<FilletHud />),
    );
    expect(html).toContain('Fillet');
    expect(html).toContain('Chamfer');
    expect(html).toContain('role="tablist"');
    expect(html).toContain('Select edges or corners');
    expect(html).toContain('data-step-state="active"');
    expect(html).toContain('aria-required="true"');
    expect(html).toContain('Type');
    expect(html).toContain('2 Distance');
    expect(html).not.toContain('Two Distance');
    expect(html).toContain('Profile');
    expect(html).toContain('Corner');
    expect(html).toContain('Tangent Chain');
    expect(html).toContain('gcad-hud-segmented-connected');
  });

  it('renders ChamferHud with Fillet/Chamfer tabs, selection step badge, and connected Type/Corner toggles', () => {
    const html = renderWithStoreState(
      useChamferStore,
      {
        active: true,
        edges: [],
        vertices: [],
        mode: 'equal',
        distance1: '2',
        distance2: '2',
        cornerFlavor: 'patch',
        concentricWall: false,
        tangentChain: true,
        error: null,
      },
      () => renderToStaticMarkup(<ChamferHud />),
    );
    expect(html).toContain('Fillet');
    expect(html).toContain('Chamfer');
    expect(html).toContain('role="tablist"');
    expect(html).toContain('Select edges or corners');
    expect(html).toContain('data-step-state="active"');
    expect(html).toContain('aria-required="true"');
    expect(html).toContain('Type');
    expect(html).toContain('Corner');
    expect(html).toContain('Tangent Chain');
    expect(html).toContain('gcad-hud-segmented-connected');
  });

  it('renders Revolve plugin HUD with numbered steps, icon-only Origin toggle, 180/360 presets, Extent, and connected Operation row', () => {
    const html = renderWithStoreState(
      usePluginToolStore,
      {
        active: true,
        pluginId: 'revolve',
        editingId: null,
        values: {
          profiles: [],
          axis: null,
          span: 'one',
          angle: '90',
          flip: false,
          angle2: '90',
          operation: 'new',
        },
        pickMode: { kind: 'profile', inputId: 'profiles' },
        showOriginPicker: false,
        error: null,
      },
      () => renderToStaticMarkup(<PluginHud />),
    );
    expect(html).toContain('Revolve');
    expect(html).toContain('Select Profile');
    expect(html).toContain('Axis');
    expect(html).toContain('data-step-state="active"');
    expect(html).toContain('data-step-state="missing"');
    expect(html).toContain('Toggle Origin Axes');
    expect(html).toContain('aria-label="Set angle to 180 degrees"');
    expect(html).toContain('aria-label="Set angle to 360 degrees"');
    expect(html).toContain('Extent');
    expect(html).toContain('One Side');
    expect(html).toContain('Two Sides');
    expect(html).toContain('Operation');
    expect(html).toContain('New Body');
    expect(html).toContain('gcad-hud-segmented-connected');
  });

  it('renders ExtrudeHud with Push / Pull / Extrude tabs, selection step badge, and connected toggles', () => {
    const html = renderWithStoreState(
      useExtrudeStore,
      {
        active: true,
        editingId: null,
        editOriginFace: null,
        pullMode: 'extrude',
        offsetType: 'auto',
        distance: '10',
        distance2: '10',
        taper: '0',
        taper2: '0',
        span: 'one',
        operation: 'new',
        face: null,
        faces: [],
        error: null,
      },
      () => renderToStaticMarkup(<ExtrudeHud />),
    );
    expect(html).toContain('Push / Pull');
    expect(html).toContain('Extrude');
    expect(html).toContain('role="tablist"');
    expect(html).toContain('Select profile or face');
    expect(html).toContain('data-step-state="active"');
    expect(html).toContain('aria-required="true"');
    expect(html).toContain('Operation');
    expect(html).toContain('Direction');
    expect(html).toContain('gcad-hud-segmented-connected');
    expect(html).toContain('title="Select a profile or face first"');
  });

  it('renders HoleHud keeping vertical layout with step badge, connected strips, and OK button', () => {
    const html = renderWithStoreState(
      useHoleStore,
      {
        active: true,
        editingId: null,
        placement: null,
        spots: [],
        purpose: 'clearance',
        depthMode: 'through',
        chartOpen: true,
        error: null,
      },
      () => renderToStaticMarkup(<HoleHud />),
    );
    expect(html).toContain('gcad-tool-hud-vertical');
    expect(html).toContain('aria-label="Hole selection step"');
    expect(html).toContain('Click a face or point');
    expect(html).toContain('data-step-state="active"');
    expect(html).toContain('aria-required="true"');
    expect(html).toContain('gcad-hud-segmented-connected');
    expect(html).toContain('gcad-tool-hud-scroll');
    expect(html).toContain('>OK<');
    expect(html).not.toContain('>Apply<');
  });

  it('renders ThreadHud keeping vertical layout with step badge, connected strips, and header Reset', () => {
    const html = renderWithStoreState(
      useThreadStore,
      {
        active: true,
        editingId: null,
        series: 'metric',
        size: 'M8',
        face: null,
        faces: [],
        mateFace: null,
        error: null,
      },
      () => renderToStaticMarkup(<ThreadHud />),
    );
    expect(html).toContain('gcad-tool-hud-vertical');
    expect(html).toContain('aria-label="Thread selection step"');
    expect(html).toContain('Pick a cylinder face');
    expect(html).toContain('data-step-state="active"');
    expect(html).toContain('aria-required="true"');
    expect(html).toContain('gcad-hud-segmented-connected');
    expect(html).toContain('aria-label="Reset Thread"');
    expect(html).not.toContain('>Reset<');
    expect(html).toContain('>OK<');
  });

  it('registers solidText under Solid with solid accent color and maps solid.text to it', () => {
    const solidTextTool = sketchTools().find((t) => t.id === 'solidText');
    expect(solidTextTool).toBeTruthy();
    expect(solidTextTool?.section).toBe('Solid');
    expect(solidTextTool?.family).toBe('solid');
    expect(solidTextTool?.featureType).toBe('solid.text');
    expect(toolForFeature('solid.text')?.id).toBe('solidText');
    expect(toolColorFor('solidText', 'Solid')).toBe(cssVar('palette-solid'));
  });

  it('renders Loft plugin HUD with unlabeled HudSteps, connected segmented strips, and missing-selection OK tooltip', () => {
    const html = renderWithStoreState(
      usePluginToolStore,
      {
        active: true,
        pluginId: 'loft',
        editingId: null,
        values: {
          sections: [],
          start: 'free',
          end: 'free',
          closed: false,
          ruled: false,
          operation: 'new',
        },
        pickMode: { kind: 'profile', inputId: 'sections' },
        activeLoftSectionIndex: null,
        error: null,
      },
      () => renderToStaticMarkup(<PluginHud />),
    );
    expect(html).toContain('aria-label="Loft placement steps"');
    expect(html).toContain('Select 2+ profiles');
    expect(html).toContain('data-step-state="active"');
    expect(html).toContain('aria-required="true"');
    expect(html).toContain('gcad-hud-segmented-connected');
    expect(html).toContain('Select at least 2 profiles first');
    expect(html).toContain('>OK<');
  });

  it('renders Sweep plugin HUD with 2-step HudSteps, connected Operation strip, and clear controls', () => {
    const html = renderWithStoreState(
      usePluginToolStore,
      {
        active: true,
        pluginId: 'sweep',
        editingId: null,
        values: {
          profile: null,
          path: null,
          distance: 1,
          twist: '0',
          taperAngle: '0',
          operation: 'new_body',
        },
        pickMode: { kind: 'profile', inputId: 'profile' },
        error: null,
      },
      () => renderToStaticMarkup(<PluginHud />),
    );
    expect(html).toContain('Select Profile');
    expect(html).toContain('Pick Path');
    expect(html).toContain('data-step-state="active"');
    expect(html).toContain('data-step-state="missing"');

    const readyHtml = renderWithStoreState(
      usePluginToolStore,
      {
        active: true,
        pluginId: 'sweep',
        editingId: null,
        values: {
          profile: { kind: 'sketch', sketchId: 'sk1', loopKey: 'r1', uv: [[0, 0], [1, 0], [1, 1]], label: 'Circle' },
          path: { kind: 'edge', bodyId: 'b1', edgeNames: ['e1'], segments: [], points: [] },
          distance: 1,
          twist: '0',
          taperAngle: '0',
          operation: 'new_body',
        },
        pickMode: null,
        error: null,
      },
      () => renderToStaticMarkup(<PluginHud />),
    );
    expect(readyHtml).toContain('data-step-state="done"');
    expect(readyHtml).toContain('gcad-hud-segmented-connected');
    expect(readyHtml).toContain('aria-label="Clear Profile"');
    expect(readyHtml).toContain('aria-label="Clear Path"');
  });

  it('renders Pipe plugin HUD with HudSteps, connected shape/operation strips, and HudCheckbox for Hollow', () => {
    const pickHtml = renderWithStoreState(
      usePluginToolStore,
      {
        active: true,
        pluginId: 'pipe',
        editingId: null,
        values: {
          path: null,
          sectionSize: '10',
          distance: 1,
          flip: false,
          section: 'circular',
          hollow: false,
          wallThickness: '2',
          operation: 'new_body',
        },
        pickMode: { kind: 'path', inputId: 'path' },
        activeGizmoInputId: null,
        error: null,
      },
      () => renderToStaticMarkup(<PluginHud />),
    );
    expect(pickHtml).toContain('aria-label="Pipe placement steps"');
    expect(pickHtml).toContain('Pick Path');
    expect(pickHtml).toContain('data-step-state="active"');

    const sizeHtml = renderWithStoreState(
      usePluginToolStore,
      {
        active: true,
        pluginId: 'pipe',
        editingId: null,
        values: {
          path: { kind: 'edge', bodyId: 'b1', edgeName: 'e1', segments: [], points: [] },
          sectionSize: '10',
          distance: 1,
          flip: false,
          section: 'circular',
          hollow: false,
          wallThickness: '2',
          operation: 'new_body',
        },
        pickMode: null,
        activeGizmoInputId: null,
        error: null,
      },
      () => renderToStaticMarkup(<PluginHud />),
    );
    expect(sizeHtml).toContain('data-step-state="done"');
    expect(sizeHtml).toContain('Edge');
    expect(sizeHtml).toContain('gcad-hud-segmented-connected');
    expect(sizeHtml).toContain('Hollow');
    expect(sizeHtml).toContain('aria-label="Clear Path"');
  });

  it('renders TextHud font combobox, HudSteps, connected Mapping, and no duplicate Cancel button in solid and sketch modes', () => {
    const solidHtml = renderWithStoreState(
      useTextSession,
      {
        active: true,
        mode: 'solid',
        fontId: 'inter',
        solidTarget: null,
        solidText: null,
        liveText: null,
        error: null,
      },
      () => renderToStaticMarkup(<TextHud />),
    );
    expect(solidHtml).toContain('Solid Text');
    expect(solidHtml).toContain('aria-label="Solid text selection step"');
    expect(solidHtml).toContain('Pick face');
    expect(solidHtml).toContain('Drag box');
    expect(solidHtml).toContain('data-step-state="active"');
    expect(solidHtml).toContain('data-step-state="missing"');
    expect(solidHtml).toContain('role="combobox"');
    expect(solidHtml).toContain('aria-label="Font family"');
    expect(solidHtml).toContain('aria-label="Previous font"');
    expect(solidHtml).toContain('aria-label="Next font"');
    expect(solidHtml).toContain('Inter');
    expect(solidHtml).not.toContain('>Cancel<');

    const solidTargetHtml = renderWithStoreState(
      useTextSession,
      {
        active: true,
        mode: 'solid',
        fontId: 'inter',
        solidTarget: { bodyId: 'b1', faceName: 'f1' } as never,
        solidText: null,
        liveText: null,
        error: null,
      },
      () => renderToStaticMarkup(<TextHud />),
    );
    expect(solidTargetHtml).toContain('data-step-state="done"');
    expect(solidTargetHtml).toContain('gcad-hud-segmented-connected');
    expect(solidTargetHtml).toContain('aria-label="Clear target face"');

    const sketchHtml = renderWithStoreState(
      useTextSession,
      {
        active: true,
        mode: 'sketch',
        fontId: 'inter',
        activeTextId: null,
        liveText: null,
        error: null,
      },
      () => renderToStaticMarkup(<TextHud />),
    );
    expect(sketchHtml).toContain('>Text<');
    expect(sketchHtml).toContain('aria-label="Text placement step"');
    expect(sketchHtml).toContain('Drag box on sketch');
    expect(sketchHtml).toContain('role="combobox"');
    expect(sketchHtml).toContain('aria-label="Previous font"');
    expect(sketchHtml).toContain('aria-label="Next font"');
    expect(sketchHtml).not.toContain('>Cancel<');
  });

  it('renders ConstructionPlaneHud across all 7 plane tools with HudSteps, connected presets, and Quick Plane return indicator', () => {
    const quickMidHtml = renderWithStoreState(
      useConstructionPlaneStore,
      {
        active: true,
        tool: 'midplane',
        editingId: null,
        returnTo: { label: 'Mirror', onComplete: () => {} },
        midplane1: null,
        midplane2: null,
        midplanePick: 1,
        error: null,
      },
      () => renderToStaticMarkup(<ConstructionPlaneHud />),
    );
    expect(quickMidHtml).toContain('Quick Midplane');
    expect(quickMidHtml).toContain('Back to Mirror');
    expect(quickMidHtml).toContain('Use Plane');
    expect(quickMidHtml).toContain('aria-label="Midplane selection step"');
    expect(quickMidHtml).toContain('data-step-state="active"');
    expect(quickMidHtml).toContain('data-step-state="missing"');

    const offsetHtml = renderWithStoreState(
      useConstructionPlaneStore,
      {
        active: true,
        tool: 'offset',
        editingId: null,
        returnTo: null,
        offsetBase: { kind: 'datum', id: 'dat_plane_xy' },
        offsetDistance: '15 mm',
        offsetFlipped: false,
        error: null,
      },
      () => renderToStaticMarkup(<ConstructionPlaneHud />),
    );
    expect(offsetHtml).toContain('aria-label="Offset plane selection step"');
    expect(offsetHtml).toContain('XY Plane');
    expect(offsetHtml).toContain('data-step-state="done"');
    expect(offsetHtml).toContain('aria-label="Clear base plane"');

    const pathHtml = renderWithStoreState(
      useConstructionPlaneStore,
      {
        active: true,
        tool: 'alongPath',
        editingId: null,
        returnTo: null,
        pathRef: { kind: 'edge', bodyId: 'b1', edgeName: 'e1' } as never,
        pathDistance: '0.5',
        error: null,
      },
      () => renderToStaticMarkup(<ConstructionPlaneHud />),
    );
    expect(pathHtml).toContain('aria-label="Plane along path selection step"');
    expect(pathHtml).toContain('Solid Edge');
    expect(pathHtml).toContain('gcad-hud-segmented-connected');
    expect(pathHtml).toContain('aria-label="Path snap position"');
    expect(pathHtml).toContain('aria-label="Clear path"');

    const tangentHtml = renderWithStoreState(
      useConstructionPlaneStore,
      {
        active: true,
        tool: 'tangent',
        editingId: null,
        returnTo: null,
        tangentFace: { bodyId: 'b1', faceName: 'f1', radius: 12 } as never,
        tangentAngle: '0',
        error: null,
      },
      () => renderToStaticMarkup(<ConstructionPlaneHud />),
    );
    expect(tangentHtml).toContain('aria-label="Tangent plane selection step"');
    expect(tangentHtml).toContain('Cylinder (R 12.0 mm)');
    expect(tangentHtml).toContain('aria-label="Tangent plane quick rotate"');
    expect(tangentHtml).toContain('+90°');

    const angleHtml = renderWithStoreState(
      useConstructionPlaneStore,
      {
        active: true,
        tool: 'angle',
        editingId: null,
        returnTo: null,
        angleAxis: { kind: 'datumAxis', id: 'dat_axis_x' },
        angleValue: '45',
        angleRefPicking: false,
        error: null,
      },
      () => renderToStaticMarkup(<ConstructionPlaneHud />),
    );
    expect(angleHtml).toContain('aria-label="Plane at angle selection step"');
    expect(angleHtml).toContain('X Axis');
    expect(angleHtml).toContain('Ref Plane');

    const twoEdgesHtml = renderWithStoreState(
      useConstructionPlaneStore,
      {
        active: true,
        tool: 'twoEdges',
        editingId: null,
        returnTo: null,
        twoEdge1: null,
        twoEdge2: null,
        twoEdgePick: 1,
        error: null,
      },
      () => renderToStaticMarkup(<ConstructionPlaneHud />),
    );
    expect(twoEdgesHtml).toContain('aria-label="Two edges selection step"');
    expect(twoEdgesHtml).toContain('Edge 1');
    expect(twoEdgesHtml).toContain('Edge 2');

    const threePtsHtml = renderWithStoreState(
      useConstructionPlaneStore,
      {
        active: true,
        tool: 'threePoints',
        editingId: null,
        returnTo: null,
        point1: null,
        point2: null,
        point3: null,
        pointPick: 1,
        error: null,
      },
      () => renderToStaticMarkup(<ConstructionPlaneHud />),
    );
    expect(threePtsHtml).toContain('aria-label="Three points selection step"');
    expect(threePtsHtml).toContain('Pt 1');
    expect(threePtsHtml).toContain('Pt 2');
    expect(threePtsHtml).toContain('Pt 3');
  });

  it('renders Box, Cylinder, Sphere, Torus, and Coil HUDs with 2-step HudSteps, QuickPlaneButton, and connected strips', () => {
    const xyPlane = {
      kind: 'datum' as const,
      datum: 'xy' as const,
      origin: [0, 0, 0] as [number, number, number],
      x: [1, 0, 0] as [number, number, number],
      y: [0, 1, 0] as [number, number, number],
      normal: [0, 0, 1] as [number, number, number],
    };

    const boxHtml = renderWithStoreState(
      usePluginToolStore,
      {
        active: true,
        pluginId: 'box',
        editingId: null,
        pickMode: null,
        values: {
          plane: xyPlane,
          corner: { point: [0, 0, 0], uv: [0, 0] },
          length: '40',
          width: '30',
          height: '20',
          operation: 'new_body',
        },
        error: null,
      },
      () => renderToStaticMarkup(<PluginHud />),
    );
    expect(boxHtml).toContain('aria-label="Box placement steps"');
    expect(boxHtml).toContain('aria-label="New construction plane"');
    expect(boxHtml).toContain('gcad-hud-segmented-connected');
    expect(boxHtml).toContain('data-step-state="done"');
    expect(boxHtml).not.toContain('>Placement<');

    const cylHtml = renderWithStoreState(
      usePluginToolStore,
      {
        active: true,
        pluginId: 'cylinder',
        editingId: null,
        editingLegacyType: null,
        pickMode: null,
        values: {
          plane: xyPlane,
          center: { point: [0, 0, 0], uv: [0, 0] },
          diameter: '40',
          height: '30',
          operation: 'new_body',
        },
        hoverPlane: null,
        hoverPoint: null,
        helperLines: [],
        showOriginPicker: false,
        operationChosen: false,
        activeGizmoInputId: 'height',
        error: null,
      },
      () => renderToStaticMarkup(<PluginHud />),
    );
    expect(cylHtml).toContain('aria-label="Cylinder placement steps"');
    expect(cylHtml).toContain('aria-label="New construction plane"');
    expect(cylHtml).toContain('gcad-hud-segmented-connected');
    expect(cylHtml).not.toContain('>Placement<');

    const sphereHtml = renderWithStoreState(
      usePluginToolStore,
      {
        active: true,
        pluginId: 'sphere',
        editingId: null,
        editingLegacyType: null,
        pickMode: { kind: 'plane', inputId: 'plane' },
        values: { plane: null, center: null, diameter: '40', operation: 'new_body' },
        hoverPlane: null,
        hoverPoint: null,
        showOriginPicker: true,
        operationChosen: false,
        activeGizmoInputId: 'diameter',
        error: null,
      },
      () => renderToStaticMarkup(<PluginHud />),
    );
    expect(sphereHtml).toContain('Sphere');
    expect(sphereHtml).toContain('Plane');
    expect(sphereHtml).toContain('Point');
    expect(sphereHtml).toContain('data-step-state="active"');
    expect(sphereHtml).toContain('data-step-state="missing"');

    const torusHtml = renderWithStoreState(
      usePluginToolStore,
      {
        active: true,
        pluginId: 'torus',
        editingId: null,
        editingLegacyType: null,
        pickMode: null,
        circleMode: 'center',
        values: {
          plane: xyPlane,
          center: { point: [0, 0, 0], uv: [0, 0] },
          diameter: '40',
          thickness: '10',
          operation: 'new_body',
        },
        hoverPlane: null,
        hoverPoint: null,
        hoveredTangentCurve: null,
        helperLines: [],
        showOriginPicker: false,
        operationChosen: false,
        activeGizmoInputId: 'diameter',
        error: null,
      },
      () => renderToStaticMarkup(<PluginHud />),
    );
    expect(torusHtml).toContain('aria-label="Torus placement steps"');
    expect(torusHtml).toContain('aria-label="New construction plane"');
    expect(torusHtml).toContain('gcad-hud-segmented-connected');

    const coilHtml = renderWithStoreState(
      usePluginToolStore,
      {
        active: true,
        pluginId: 'coil',
        editingId: null,
        values: {
          plane: xyPlane,
          center: { point: [0, 0, 0], uv: [0, 0] },
          diameter: '40',
          height: '40',
          revolutions: 3,
          sectionSize: '5',
          section: 'circular',
          angle: '0',
          operation: 'new_body',
        },
        pickMode: null,
        activeGizmoInputId: 'height',
        error: null,
      },
      () => renderToStaticMarkup(<PluginHud />),
    );
    expect(coilHtml).toContain('aria-label="Coil placement steps"');
    expect(coilHtml).toContain('aria-label="New construction plane"');
    expect(coilHtml).toContain('gcad-hud-segmented-connected');
    expect(coilHtml).not.toContain('>Placement<');
  });

  it('renders SectionAnalysisHud, MeasureHud, AlignHud, and OverhangHud with unified controls', () => {
    const sectionHtml = renderWithStoreState(
      useSectionAnalysisStore,
      {
        active: true,
        editingId: null,
        origin: [0, 0, 0],
        normal: [0, 0, 1],
        offset: '10',
        offsetTyped: true,
        flipped: false,
        error: null,
      },
      () => renderToStaticMarkup(<SectionAnalysisHud />),
    );
    expect(sectionHtml).toContain('Section Analysis');
    expect(sectionHtml).toContain('aria-label="Section plane selection"');
    expect(sectionHtml).toContain('aria-label="New construction plane"');
    expect(sectionHtml).toContain('gcad-hud-segmented-connected');
    expect(sectionHtml).toContain('XY Plane');
    expect(sectionHtml).toContain('Flip');

    const measureHtml = renderWithStoreState(
      useMeasureStore,
      {
        active: true,
        selections: [],
        result: null,
        copiedHint: null,
      },
      () => renderToStaticMarkup(<MeasureHud />),
    );
    expect(measureHtml).toContain('Measure');
    expect(measureHtml).toContain('aria-label="Measure selection step"');
    expect(measureHtml).toContain('Entity 1');
    expect(measureHtml).toContain('Entity 2');
    expect(measureHtml).toContain('data-step-state="active"');

    const alignHtml = renderWithStoreState(
      usePluginToolStore,
      {
        active: true,
        pluginId: 'align',
        editingId: null,
        pickMode: { kind: 'alignPick', inputId: 'to' },
        values: {
          from: {
            kind: 'face',
            bodyId: 'body_1',
            label: 'Top Face',
            origin: [0, 0, 10],
            axis: [0, 0, 1],
          },
          to: null,
          flip: false,
          angle: '0',
          capturePosition: true,
        },
        hoverAlignPick: null,
        error: null,
      },
      () => renderToStaticMarkup(<PluginHud />),
    );
    expect(alignHtml).toContain('Align');
    expect(alignHtml).toContain('aria-label="Align placement steps"');
    expect(alignHtml).toContain('Top Face');
    expect(alignHtml).toContain('gcad-hud-segmented-connected');
    expect(alignHtml).toContain('Capture Position');
    expect(alignHtml).not.toContain('type="number"');

    const overhangHtml = renderWithStoreState(
      useOverhangStore,
      {
        active: true,
        thresholdOverrideDeg: 45,
        stats: {
          marginalAreaMm2: 12.5,
          criticalAreaMm2: 4.2,
          maxAngleDeg: 62,
          effectiveThresholdDeg: 45,
        },
      },
      () => renderToStaticMarkup(<OverhangHud />),
    );
    expect(overhangHtml).toContain('Overhang Analysis');
    expect(overhangHtml).toContain('16.7 mm² overhangs');
    expect(overhangHtml).toContain('gcad-hud-segmented-connected');
    expect(overhangHtml).toContain('35°');
    expect(overhangHtml).toContain('Auto');
    expect(overhangHtml).not.toContain('type="number"');
  });
});

