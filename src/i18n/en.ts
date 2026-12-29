import { HUDS_A_EN } from './domains/hudsA.en';
import { HUDS_B_EN } from './domains/hudsB.en';
import { WORKSPACE_EN } from './domains/workspace.en';
import { PRINT_AI_FUSION_EN } from './domains/printAiFusion.en';

/**
 * Canonical English (en) UI dictionary.
 *
 * Adding a new language (e.g. Spanish `es`, German `de`):
 * 1. Copy `src/i18n/fr.ts` to `src/i18n/<code >.ts` and translate every key.
 * 2. Add `<code >` to `LocaleCode` & `SUPPORTED_LOCALES` in `src/i18n/types.ts`.
 * 3. Add `<code >: () => import('./<code >')` to `LOCALE_LOADERS` in `src/i18n/index.ts`.
 */
export const EN_MESSAGES = {
  ...HUDS_A_EN,
  ...HUDS_B_EN,
  ...WORKSPACE_EN,
  ...PRINT_AI_FUSION_EN,
  // Common actions
  'common.ok': 'OK',
  'common.cancel': 'Cancel',
  'common.close': 'Close',
  'common.save': 'Save',
  'common.done': 'Done',
  'common.apply': 'Apply',
  'common.reset': 'Reset',
  'common.delete': 'Delete',
  'common.copy': 'Copy',
  'common.copied': 'Copied',
  'common.error': 'Error',
  'common.search': 'Search',
  'common.auto': 'Auto',
  'common.on': 'On',
  'common.off': 'Off',
  'common.none': 'None',
  'common.all': 'All',
  'common.edit': 'Edit',
  'common.rename': 'Rename',
  'common.duplicate': 'Duplicate',

  // Top-right corner gear menu
  'gear.importExport': 'Import / Export',
  'gear.settings': 'Settings',
  'gear.saveKrno': 'Save .krno',
  'gear.reportBug': 'Report a Bug',
  'gear.savedKrno': 'Saved .krno',
  'gear.saveFailed': 'Save failed',

  // Command palette ('S' search)
  'palette.placeholder': 'Search tools...',
  'palette.noMatches': 'No matching tools',
  'palette.family.solid': 'Solid',
  'palette.family.primitives': 'Shapes',
  'palette.family.constraints': 'Constraints',
  'palette.family.sketch': 'Sketch',

  // Ribbon & Toolbar tabs / sections
  'ribbon.tab.solid': 'SOLID',
  'ribbon.tab.sketch': 'SKETCH',
  'ribbon.menu.insert': 'INSERT',
  'ribbon.menu.file': 'FILE',
  'ribbon.group.sketch': 'SKETCH',
  'ribbon.group.create': 'CREATE',
  'ribbon.group.shapes': 'SHAPES',
  'ribbon.group.modify': 'MODIFY',
  'ribbon.group.construct': 'CONSTRUCT',
  'ribbon.group.inspect': 'INSPECT',
  'ribbon.group.constraints': 'CONSTRAINTS',
  'ribbon.group.edit': 'EDIT',
  'ribbon.group.file': 'FILE',
  'ribbon.finishSketch': 'Finish Sketch',

  // Tool section names
  'section.Draw': 'Sketch',
  'section.Sketch': 'Sketch',
  'section.Solid': 'Solid',
  'section.Primitives': 'Shapes',
  'section.Constraints': 'Constraints',
  'section.Construction': 'Construct & Inspect',
  'section.Edit': 'Edit',
  'section.File': 'File',
  'section.Tools': 'Tools',

  // All registered tools (keyed by toolId)
  'tool.line': 'Line',
  'tool.rectangle': 'Rectangle',
  'tool.circle': 'Circle',
  'tool.arc': 'Arc',
  'tool.ellipse': 'Ellipse',
  'tool.polygon': 'Polygon',
  'tool.spline': 'Spline',
  'tool.point': 'Point',
  'tool.text': 'Text',
  'tool.trim': 'Trim',
  'tool.extend': 'Extend',
  'tool.offset': 'Offset',
  'tool.sketchFillet': 'Fillet',
  'tool.chamfer': 'Chamfer',
  'tool.mirror': 'Mirror',
  'tool.sketchMove': 'Move',
  'tool.patternRect': 'Rectangular Pattern',
  'tool.patternCirc': 'Circular Pattern',
  'tool.patternPath': 'Pattern Along Path',
  'tool.assetPlace': 'Place Asset',
  'tool.sketch.construction': 'Construction',

  'tool.extrude': 'Extrude',
  'tool.pushPull': 'Push / Pull',
  'tool.revolve': 'Revolve',
  'tool.loft': 'Loft',
  'tool.sweep': 'Sweep',
  'tool.pipe': 'Pipe',
  'tool.coil': 'Coil',
  'tool.fillet': 'Fillet',
  'tool.chamfer3d': 'Chamfer',
  'tool.shell': 'Shell',
  'tool.draft': 'Draft',
  'tool.scale': 'Scale',
  'tool.hole': 'Hole',
  'tool.thread': 'Thread',
  'tool.combine': 'Combine',
  'tool.splitBody': 'Split Body',
  'tool.move': 'Move',
  'tool.align': 'Align',
  'tool.mirror3d': 'Mirror',
  'tool.patternRect3d': 'Rectangular Pattern',
  'tool.patternCirc3d': 'Circular Pattern',
  'tool.patternPath3d': 'Pattern Along Path',
  'tool.solidText': 'Text',
  'tool.appearance': 'Appearance',
  'tool.removeBody': 'Delete Body',
  'tool.removeFaces': 'Delete Face / Hole',
  'tool.importSolid': 'Import CAD Solid',

  'tool.box': 'Box',
  'tool.cylinder': 'Cylinder',
  'tool.sphere': 'Sphere',
  'tool.torus': 'Torus',

  'tool.offsetPlane': 'Offset Plane',
  'tool.planeAtAngle': 'Plane at Angle',
  'tool.midplane': 'Midplane',
  'tool.planeTwoEdges': 'Plane Through Two Edges',
  'tool.planeThreePoints': 'Plane Through Three Points',
  'tool.planeTangent': 'Tangent Plane',
  'tool.planeAlongPath': 'Plane Along Path',

  'tool.measure': 'Measure',
  'tool.sectionAnalysis': 'Section Analysis',
  'tool.overhangAnalysis': 'Overhang Analysis',
  'tool.printOrientation': 'Print Orientation',
  'tool.physics': 'Simulate',
  'tool.comparator': 'Comparator',
  'tool.variables': 'Variables',

  'tool.edit:undo': 'Undo',
  'tool.edit:redo': 'Redo',
  'tool.file:new-part': 'New Part',
  'tool.file:import': 'Import…',
  'tool.file:insert': 'Insert into Design…',
  'tool.file:fusion-library': 'My Fusion Library…',
  'tool.file:assets': 'Assets…',
  'tool.file:print-profiles': 'Print Profiles…',
  'tool.file:print': '3D Print…',
  'tool.file:export-krno': 'Export .krno',
  'tool.file:export': 'Export…',
  // Palette action IDs (S-menu)
  'tool.print3d': '3D Print',
  'tool.assets': 'Assets',
  'tool.import': 'Import…',
  'tool.export': 'Export…',
  'tool.file.fusionLibrary': 'My Fusion Library…',
  'tool.print-profiles': 'Print Profiles',

  // Compact short labels for ribbon tiles
  'toolShort.rectangle': 'Rect',
  'toolShort.patternRect': 'Rect Pat',
  'toolShort.patternCirc': 'Circ Pat',
  'toolShort.patternPath': 'Path Pat',
  'toolShort.patternRect3d': 'Rect Pat',
  'toolShort.patternCirc3d': 'Circ Pat',
  'toolShort.patternPath3d': 'Path Pat',
  'toolShort.splitBody': 'Split',
  'toolShort.offsetPlane': 'Offset',
  'toolShort.sectionAnalysis': 'Section',
  'toolShort.overhangAnalysis': 'Overhang',
  'toolShort.printOrientation': 'Print Up',

  // HUD shell chrome
  'hud.closeTitle': 'Close (Esc)',
  'hud.resetTitle': 'Reset tool to beginning',
  'hud.minimize': 'Minimize to the bottom tray',
  'hud.maximize': 'Maximize window',
  'hud.restore': 'Restore window size',
  'hud.dragHint': 'Drag to move · Drag corners/edges to resize · Double-click to reset',
  'hud.dragPanelHint': 'Drag to move · Double-click to maximize',
  'hud.maximizedHint': 'Maximized · Double-click to restore',

  // Browser tree
  'browser.title': 'Browser',
  'browser.designSettings': 'Design Settings',
  'browser.units': 'Units',
  'browser.printProfiles': 'Print Profiles',
  'browser.origin': 'Origin',
  'browser.sketches': 'Sketches',
  'browser.bodies': 'Bodies',
  'browser.construction': 'Construction',
  'browser.analyses': 'Analyses',
  'browser.undo': 'Undo',
  'browser.redo': 'Redo',

  // Design bar
  'designBar.designs': 'Designs',
  'designBar.newDesign': 'New design',
  'designBar.newDesignTab': 'New design tab',
  'designBar.saveNow': 'Save now (Ctrl+S)',

  // Timeline
  'timeline.title': 'Timeline',
  'timeline.rollStart': 'Move to beginning',
  'timeline.stepBack': 'Step backward',
  'timeline.play': 'Play timeline',
  'timeline.pause': 'Pause timeline',
  'timeline.stepForward': 'Step forward',
  'timeline.rollEnd': 'Roll to end',

  // ViewCube faces
  'viewcube.top': 'TOP',
  'viewcube.bottom': 'BOTTOM',
  'viewcube.front': 'FRONT',
  'viewcube.back': 'BACK',
  'viewcube.left': 'LEFT',
  'viewcube.right': 'RIGHT',
  'viewcube.home': 'Go to Home view',

  // Settings app
  'settings.title': 'Kerno Settings',
  'settings.sectionsAria': 'Settings sections',
  'settings.close': 'Close settings',
  'settings.nav.general': 'General',
  'settings.nav.appearance': 'Appearance',
  'settings.nav.graphics': 'Graphics',
  'settings.nav.navigation': 'Navigation',
  'settings.nav.toolbars': 'Toolbars & Layout',
  'settings.nav.keybindings': 'Keybindings',
  'settings.nav.importExport': 'Import / Export',
  'settings.nav.account': 'Cloud & Sync',
  'settings.nav.network': 'Network',
  'settings.nav.ai': 'AI',
  'settings.nav.fusionBridge': 'Fusion Bridge',
  'settings.nav.about': 'About & Updates',

  'settings.blurb.general': 'Language, units, snapping, and camera',
  'settings.blurb.appearance': 'Light / dark mode and every theme color',
  'settings.blurb.graphics': 'Display resolution, live drag quality, and smart tessellation',
  'settings.blurb.navigation': 'Orbit, pan, and zoom presets, custom mouse bindings, and reverse zoom',
  'settings.blurb.toolbars': 'Toolbar size, custom layouts, cloud profile, and export',
  'settings.blurb.keybindings': 'Multi-key, mouse button, and S Pen bindings for tools, navigation, and edit controls',
  'settings.blurb.importExport': 'Bring CAD in or ship meshes, B-rep, and .krno',
  'settings.blurb.account': 'Cross-device account sync and storage plan',
  'settings.blurb.network': 'Local LAN broadcast, port, and server restart',
  'settings.blurb.ai': 'API keys, model, and thinking',
  'settings.blurb.fusionBridge': 'Paste the Fusion add-in and run it',
  'settings.blurb.about': 'Version info, automatic updates, and local server control',

  // Settings -> Import/Export tabs
  'settings.io.ariaLabel': 'Import or export',
  'settings.io.import': 'Import',
  'settings.io.insert': 'Insert',
  'settings.io.export': 'Export',

  // Settings -> General
  'settings.language.title': 'Language',
  'settings.language.body':
    'Choose your interface language or follow your browser automatically. CAD units, formulas, and .krno files stay universal across all languages.',
  'settings.language.auto': 'Auto ({detected})',
  'settings.language.note':
    'Tip: S-menu search matches both your active language and English tool names.',

  'settings.general.snapGrid.title': 'Snap to grid',
  'settings.general.snapGrid.body':
    'Sketch points land on the grid while you draw and drag. Off, the pointer goes where it is.',
  'settings.general.groundGrid.title': 'Ground plane grid (XY)',
  'settings.general.groundGrid.body':
    'Keeps a subtle world XY floor grid visible while orbiting in 3D view so you always have a horizon reference. Automatically hides when an active sketch grid is shown.',
  'settings.general.groundGrid.aria': 'Show ground grid',
  'settings.general.projection.title': 'Camera projection',
  'settings.general.projection.body':
    'Isometric is always orthographic. Perspective converges edges like a camera. Perspective with Ortho Faces orbits in perspective and snaps to orthographic when viewing a face straight-on.',
  'settings.general.projection.isometric': 'Isometric',
  'settings.general.projection.perspective': 'Perspective',
  'settings.general.projection.perspectiveOrtho': 'Perspective with Ortho Faces',
  'settings.general.touchKeys.title': 'On-screen shortcut keys (this device only)',
  'settings.general.touchKeys.body':
    'Skinny right-edge key bar (Esc, L, X, C, R, Q, S…) for tablets, phones, and pen use without a keyboard. Saved locally in this browser — never synced to the cloud.',
  'settings.general.quickActions.title': 'Selection quick actions (this device only)',
  'settings.general.quickActions.body':
    'Subtle floating icon bar near a tapped face, edge, or sketch line offering quick tools (Push/Pull, Extrude, Move, Fillet, Chamfer, Offset). On automatically for tablets and phones, off on desktop.',
  'settings.general.autoTabletPhone': 'Auto (Tablet / Phone)',
  'settings.general.alwaysOn': 'Always On',
  'settings.general.edgeReadout.title': 'Edge & curve measurement readout',
  'settings.general.edgeReadout.body':
    'Show a compact length, diameter, or radius readout when you click an edge, line, circle, or arc. Works independently from Quick Actions.',
  'settings.general.edgeReadout.topCenter': 'Top center',
  'settings.general.edgeReadout.withQuickActions': 'With Quick Actions',
  'settings.general.autoLookAtSketch.title': 'Auto look at sketch',
  'settings.general.autoLookAtSketch.body':
    'Automatically rotates the camera face-on whenever you create or edit a sketch. When off, only the first sketch in an empty document rotates face-on.',
  'settings.general.perfLog.title': 'Performance log',
  'settings.general.perfLog.body':
    'Shows a movable, resizable floating window listing recent operation timings in ms, whether the B-Rep kernel or fast mesh preview was used, with Clear and Copy buttons. Saved locally in this browser.',
  'settings.general.perfLog.aria': 'Show performance log',
  'settings.general.versionStamp.title': 'Version stamp',
  'settings.general.versionStamp.body':
    'Shows the Kerno and Kernos Forge version numbers and last-updated time in the lower-right corner. Even when hidden, the orange update package icon still appears whenever a new version is available. Saved locally in this browser.',
  'settings.general.versionStamp.aria': 'Show version stamp',
  'settings.general.confirmClose.title': 'Ask before closing or leaving',
  'settings.general.confirmClose.body':
    "Shows a browser confirmation dialog before closing the tab/window, reloading, or navigating away so you don't accidentally close Kerno. Turn off if you prefer instant tab closes and reloads. Saved locally in this browser.",
  'settings.general.defaultUnits.title': 'Default units for new designs',
  'settings.general.defaultUnits.body':
    'Sets the default length unit for newly created designs. You can switch any open design’s units anytime under Browser → Design Settings → Units. Explicit units always work in any input (e.g. 10 mm, 2.5 cm, 1", 3/4", 1 1/2", 5\'5").',
  'settings.general.units.mm': 'Millimeters (mm)',
  'settings.general.units.cm': 'Centimeters (cm)',
  'settings.general.units.in': 'Inches (in)',
  'settings.general.autosave.title': 'Autosave',
  'settings.general.autosave.body': 'Documents already snapshot locally while you work. Toggle controls come later.',
  'settings.general.autosave.onLocal': 'On (local)',

  // Settings -> Appearance
  'settings.appearance.preset.title': 'Preset',
  'settings.appearance.preset.body':
    'Five full palettes. Dark is the default. Choice and any color edits persist in this browser.',
  'settings.appearance.colors.title': 'Colors',
  'settings.appearance.colors.body':
    'Every listed token drives CSS variables and CAD colors (chrome, solids, construction, analysis, origin planes, sketch, gear). Edits override the current preset and persist until reset.',
  'settings.appearance.searchPlaceholder': 'Search colors (e.g. construction, analysis, plane, sketch)...',
  'settings.appearance.searchAria': 'Search colors',
  'settings.appearance.clearSearch': 'Clear color search',
  'settings.appearance.filter.chrome': 'UI chrome',
  'settings.appearance.filter.viewport': 'Viewport',
  'settings.appearance.filter.planes': 'Planes',
  'settings.appearance.filter.analysis': 'Analysis',
  'settings.appearance.filter.sketch': 'Sketch',
  'settings.appearance.filter.gear': 'Gear',
  'settings.appearance.filter.all': 'All',
  'settings.appearance.resetOverrides': 'Reset {count} override(s)',
  'settings.appearance.resetOverridesTitle': 'Clear token overrides',
  'settings.appearance.noMatch': 'No color tokens match "{query}".',
  'settings.appearance.edited': 'edited',
  'settings.appearance.footnote':
    'Still hardcoded in places (some constraint glyph semantics, ViewCube faces, preview drag arrows).',

  // Settings -> Cloud & Sync (Account)
  'settings.account.optional.title': 'Cloud Sync (Optional)',
  'settings.account.optional.body':
    'Kerno works completely free in your browser with local storage. Sign in with Google or GitHub anytime to sync your themes, settings, and up to 3 designs for free across your computers.',
  'settings.account.signInFree': 'Sign in for free cloud sync',
  'settings.account.signedInBody': 'Signed in with {provider} ({email}). Current plan: {plan}.',
  'settings.account.viewPlan': 'View plan & usage',
  'settings.account.upgradePlan': 'Upgrade plan',
  'settings.account.manageBilling': 'Manage billing',
  'settings.account.signOut': 'Sign out',
  'settings.account.storage.title': 'Cloud Storage Allowance',
  'settings.account.storage.body':
    '{count} of {maxDesigns} synced designs used · {used} of {maxTotal} stored (max {maxDesign} per design).',
  'settings.account.storage.slots': '{count} / {maxDesigns} slots',
  'settings.account.storage.used': '{used} used',
  'settings.account.autoSync.title': 'Auto-Sync Everything',
  'settings.account.autoSync.onBody':
    'On — all new & saved designs, assets, folders, and deletes automatically stay in sync across your devices (within your plan allowance).',
  'settings.account.autoSync.offBody':
    'Off — designs and assets stay local until you click their cloud icon. Turn this on to automatically sync all designs, assets, folders, and deletes across every device.',
  'settings.account.autoSync.uploading': 'Uploading…',
  'settings.account.autoSync.syncAllNow': 'Sync all local files now',
  'settings.account.prefs.title': 'Settings & Workspace Sync',
  'settings.account.prefs.syncedBody':
    'Themes, custom color tokens, projection mode, drawer layout, and sketch snap settings sync automatically. Last synced: {when}.',
  'settings.account.prefs.defaultBody':
    'Themes, custom color tokens, projection mode, and layout sync automatically whenever you change them.',
  'settings.account.prefs.syncing': 'Syncing…',
  'settings.account.prefs.syncNow': 'Sync settings now',
  'settings.account.prefs.statusError': 'Sync error',
  'settings.account.prefs.statusSynced': 'Up to date',
  'settings.account.prefs.statusReady': 'Ready',

  // Settings -> Graphics
  'settings.graphics.title': 'Display & Tessellation Resolution',
  'settings.graphics.subtitle':
    'Changes apply live with no restart. Smooth vertex normals keep shaded faces clean even at faster settings.',
  'settings.graphics.overall': 'Overall Resolution',
  'settings.graphics.liveDrag': 'Live Drag Resolution (Fillet, Chamfer, Face Pull)',
  'settings.graphics.crispEdges.title': 'Smart Crisp Edges During Drag',
  'settings.graphics.crispEdges.body':
    'Keeps silhouette and crease edge lines smoothly sampled even when shaded face triangles use a coarser drag resolution.',
  'settings.graphics.custom.title': 'Manual / Custom Tessellation Sliders',
  'settings.graphics.custom.body':
    'Drag all the way up to 60° / 2.5 mm to test ultra-coarse meshing live and fine-tune your own settings.',
  'settings.graphics.custom.overallAngle': 'Overall Facet Angle:',
  'settings.graphics.custom.overallTol': 'Overall Chordal Tolerance:',
  'settings.graphics.custom.dragAngle': 'Drag Facet Angle:',
  'settings.graphics.custom.dragTol': 'Drag Chordal Tolerance:',
  'settings.graphics.custom.manual': 'Manual',

  // Settings -> Navigation
  'settings.navPanel.title': 'Navigation & Camera Controls',
  'settings.navPanel.subtitle':
    'Choose a CAD navigation preset or customize Orbit, Pan, and Zoom mouse controls. Changes apply immediately.',
  'settings.navPanel.resetDefaults': 'Reset defaults',
  'settings.navPanel.orbitStyle': 'Orbit Style',
  'settings.navPanel.freeOrbit': 'Free Orbit',
  'settings.navPanel.freeOrbitDesc': 'Full 360° trackball rotation in any direction',
  'settings.navPanel.constrainedOrbit': 'Constrained Orbit',
  'settings.navPanel.constrainedOrbitDesc': 'Turntable Z-up orbit that keeps the horizon level',
  'settings.navPanel.preset': 'Navigation Preset',
  'settings.navPanel.active': 'Active',
  'settings.navPanel.custom': 'Custom',
  'settings.navPanel.customDesc': 'Modified bindings below',
  'settings.navPanel.zoomDirection': 'Zoom Direction',
  'settings.navPanel.reverseZoom': 'Reverse Zoom Direction',
  'settings.navPanel.reverseZoomOn': 'Inverted: scroll up zooms out, scroll down zooms in.',
  'settings.navPanel.reverseZoomOff': 'Standard: scroll up zooms in, scroll down zooms out.',
  'settings.navPanel.mouseControls': 'Mouse Controls',
  'settings.navPanel.duplicateBinding': 'Duplicate binding:',
  'settings.navPanel.duplicateNote': 'Orbit takes precedence over Pan and Drag Zoom until resolved.',
  'settings.navPanel.orbitPrimary': 'Orbit (Primary)',
  'settings.navPanel.orbitPrimaryDesc': 'Rotate the camera around the model',
  'settings.navPanel.orbitSecondary': 'Orbit (Secondary)',
  'settings.navPanel.orbitSecondaryDesc': 'Optional alternate mouse combo for orbiting',
  'settings.navPanel.panPrimary': 'Pan (Primary)',
  'settings.navPanel.panPrimaryDesc': 'Slide the camera parallel to the screen',
  'settings.navPanel.panSecondary': 'Pan (Secondary)',
  'settings.navPanel.panSecondaryDesc': 'Optional alternate mouse combo for panning',
  'settings.navPanel.dragZoom': 'Drag Zoom (Optional)',
  'settings.navPanel.dragZoomDesc': 'Vertical mouse drag to zoom (scroll wheel always zooms)',
  'settings.navPanel.mouseFootnote':
    'Plain Left-drag, Shift + Left-drag, and Ctrl + Left-drag stay reserved for selecting, marquee, and Swipe-to-Select so camera controls never conflict with modeling tools. Trackpad two-finger pan, pinch zoom, and Shift + two-finger orbit remain active on laptops.',
  'settings.navPanel.sensitivity': 'Sensitivity',
  'settings.navPanel.zoomSpeed': 'Zoom Speed',
  'settings.navPanel.orbitSpeed': 'Orbit Speed',
  'settings.navPanel.panSpeed': 'Pan Speed',
  'settings.navPanel.spaceMouse': '3D SpaceMouse (WebHID)',
  'settings.navPanel.smUnsupported': 'Requires Chrome, Edge, or Opera (WebHID API).',
  'settings.navPanel.smConnected':
    'Connected · 6-DOF orbit, pan, zoom active (Button 1 = Fit View, Button 2 = Home).',
  'settings.navPanel.smDisconnected':
    'Connect once to grant USB permission; reconnects automatically on future visits.',
  'settings.navPanel.disconnect': 'Disconnect',
  'settings.navPanel.connectSm': 'Connect SpaceMouse',
  'settings.navPanel.smSpeed': 'SpaceMouse Speed',
  'settings.navPanel.smInvert': 'Invert SpaceMouse Axes (Camera Mode)',
  'settings.navPanel.smInvertDesc':
    'Off = Object mode (move the model with your hand) · On = Camera mode (fly the camera)',
  'settings.navPanel.smTip':
    "Tip: On Windows, if 3Dconnexion's 3DxWare driver locks the USB handle, pause or close 3DxWare so Chrome/Edge can read the SpaceMouse directly over WebHID.",

  // Settings -> Toolbars
  'settings.toolbars.sizeTitle': 'Toolbar Size & Arrangement',
  'settings.toolbars.sizeSub':
    '{count} active · drag any toolbar by its grip handle, or right-click tools to pin & tear off.',
  'settings.toolbars.customize': 'Customize Toolbars',
  'settings.toolbars.buttonSize': 'Button size',
  'settings.toolbars.compact': 'Compact',
  'settings.toolbars.standard': 'Standard',
  'settings.toolbars.large': 'Large',
  'settings.toolbars.workflowTitle': 'Workflow Layout Preset',
  'settings.toolbars.workflowSub':
    'Choose between the default minimalist icon toolbars or a Fusion 360-style labeled ribbon.',
  'settings.toolbars.minimalTitle': 'Minimal',
  'settings.toolbars.minimalDesc':
    'Compact icon-only toolbars, tear-off strips, magnetic snapping, and clean viewport space.',
  'settings.toolbars.fusionTitle': 'Fusion 360 Ribbon',
  'settings.toolbars.fusionDesc':
    'Tabbed SOLID / SKETCH / CONSTRUCT / INSPECT ribbon with labeled Create & Modify groups.',
  'settings.toolbars.ribbonTitle': 'Fusion Ribbon Appearance',
  'settings.toolbars.ribbonSub':
    'Customize tool labels, text size, icon spacing, and background opacity (also available via right-click on the Fusion ribbon).',
  'settings.toolbars.showLabels': 'Show text labels under icons',
  'settings.toolbars.dropdownPlacement': 'Category dropdowns',
  'settings.toolbars.placementBottom': 'Below groups',
  'settings.toolbars.placementInline': 'Inline with tools',
  'settings.toolbars.placementTopbar': 'Top bar (compact)',
  'settings.toolbars.inlineGrouped': 'Group tools by section (drag group edge to expand)',
  'settings.toolbars.topbarShowLabels': 'Show category names in top bar',
  'settings.toolbars.topbarFreeMove': 'Free-move dropdowns across top bar',
  'settings.toolbars.iconSize': 'Icon size',
  'settings.toolbars.textSize': 'Text size',
  'settings.toolbars.iconSpacing': 'Icon spacing',
  'settings.toolbars.bgOpacity': 'Background opacity',
  'settings.toolbars.cloudTitle': 'Synced Cloud Profile',
  'settings.toolbars.cloudSub':
    'Store your custom toolbar layout, button size, and per-tool window positions & sizes in your cloud account. Synced profiles are never auto-applied on sign-in — apply them explicitly whenever you want.',
  'settings.toolbars.saving': 'Saving…',
  'settings.toolbars.saveCloud': 'Save Layout to Cloud',
  'settings.toolbars.applyCloud': 'Apply from Synced Profile',
  'settings.toolbars.noCloudProfile': 'No layout saved to cloud yet.',
  'settings.toolbars.signInCloud': 'Sign in under Cloud & Sync to save or apply layouts from your synced profile.',
  'settings.toolbars.exportTitle': 'Export & Import Layout',
  'settings.toolbars.exportSub':
    'Back up or share your toolbar layout, button size, per-tool window positions & sizes ({count} customized), and custom keybindings as a JSON file.',
  'settings.toolbars.exportJson': 'Export Layout (.json)',
  'settings.toolbars.importJson': 'Import Layout (.json)',
  'settings.toolbars.resetWindows': 'Reset Tool Windows',
  'settings.toolbars.keybindingsTitle': 'Custom Keybindings',
  'settings.toolbars.keybindingsSub':
    'Customize keyboard shortcuts or load Fusion 360 defaults. All bindings travel with your exported layout file and synced cloud profile.',
  'settings.toolbars.openKeybindings': 'Open Keybindings',

  // Settings -> Keybindings
  'settings.kb.title': 'Keybindings, Mouse & S Pen Controls',
  'settings.kb.sub':
    'Assign one or multiple bindings to any command — keyboard keys/chords, extra mouse buttons (Middle, Back, Forward), or your Samsung S Pen side button. Click + to add another binding without replacing existing ones. Saved with your Layout Export & Synced Cloud Profile.',
  'settings.kb.fusionDefaults': 'Fusion 360 Defaults',
  'settings.kb.resetAll': 'Reset All',
  'settings.kb.filterPlaceholder': 'Filter commands, keys, or buttons (e.g. Orbit, Pan, Undo, Line, S Pen)…',
  'settings.kb.listening': 'Listening for {label} — press a key/chord, mouse button, or S Pen side button…',
  'settings.kb.quickPick': 'Quick pick:',
  'settings.kb.conflict': 'Conflict',
  'settings.kb.press': 'Press…',
  'settings.kb.add': 'Add',
  'settings.kb.section.navigation': 'Navigation',
  'settings.kb.section.edit': 'Edit & General',

  // Settings -> Network
  'settings.net.checking': 'Checking local server network status…',
  'settings.net.localSharingTitle': 'Local Network Sharing',
  'settings.net.hostedNote':
    "You're currently using the hosted web app. LAN broadcasting, HTTPS, and remote host compute are available when running locally with pnpm dev.",
  'settings.net.deviceComputeTitle': 'This Device — Kernel Compute',
  'settings.net.onHost': 'On Host PC',
  'settings.net.remoteDevice': 'Remote Device (LAN)',
  'settings.net.onboardTitle': 'Onboard (This Device)',
  'settings.net.onboardDesc': 'Runs SMLib WebAssembly locally in this browser.',
  'settings.net.hostPc': 'Host PC ({host})',
  'settings.net.activeRemote': 'Active: Offloading 3D compute to {host}',
  'settings.net.activeLocal': 'Active: Running locally on this device',
  'settings.net.reconnectHost': 'Reconnect Host PC',
  'settings.net.hostServer': 'Host Server ({host})',
  'settings.net.hostServerDesc':
    'Controls the computer running Kerno. You can toggle these right from your laptop or tablet without walking over to the host PC.',
  'settings.net.shareCpu': 'Share Host CPU for Remote Compute',
  'settings.net.broadcastLan': 'Broadcast on local network (LAN)',
  'settings.net.enableHttps': 'Enable HTTPS (local self-signed cert)',
  'settings.net.enableHttpsDesc':
    'Required by browsers so laptops & tablets on your LAN can save designs and thumbnails locally. When on, plain http:// still answers with a short page that points you to the https:// URL.',
  'settings.net.port': 'Port',
  'settings.net.portDesc': 'Default is 5173 (1024–65535)',
  'settings.net.restarting': 'Restarting…',
  'settings.net.applyRestart': 'Apply & Restart',
  'settings.net.restartServer': 'Restart Server',
  'settings.net.openOtherTitle': 'Open on another device',
  'settings.net.openOtherDesc': 'Open this address in a browser on your laptop or tablet on the same network:',
  'settings.net.noLanIp': 'No active LAN IPv4 address detected.',
  'settings.net.keepAwake': 'Keep Host PC Awake',
  'settings.net.starting': 'Starting…',

  // Settings -> About
  'settings.about.version': 'Version {version} · {kernel}',
  'settings.about.tagline':
    'Open-source, browser-first parametric 3D CAD powered by the Kernos WebAssembly kernel. Native format: .krno (also opens .gcad).',
  'settings.about.updatesTitle': 'Software Updates',
  'settings.about.checkingStatus': 'Checking local server status…',
  'settings.about.hostedUpdates':
    'You are running the hosted web build — updates are deployed automatically. Reload your browser tab to pick up the latest release.',
  'settings.about.autoCheck': 'Automatically check for updates every',
  'settings.about.checking': 'Checking…',
  'settings.about.checkUpdates': 'Check for Updates',
  'settings.about.updating': 'Updating…',
  'settings.about.updateNow': 'Update Now ({count} new)',
  'settings.about.lastChecked': 'Last checked: {time}',
  'settings.about.dirtyWarn':
    'Local uncommitted changes detected in this repository. Commit or stash them before applying an update.',
  'settings.about.restartPrompt': 'Restart Kerno now to load the latest changes?',
  'settings.about.restartNow': 'Restart Now',
  'settings.about.upToDate': 'Kerno is up to date.',
  'settings.about.launchersTitle': 'Local App Launchers',
  'settings.about.restartLocal': 'Restart Local Server',
  'settings.about.stopLocal': 'Stop Local Server',
  'settings.about.stopping': 'Stopping…',
  'settings.about.serverStopped': 'Server Stopped',
  'settings.about.licensesTitle': 'Open-Source License & Third-Party Notices',
} as const;

export type I18nKey = keyof typeof EN_MESSAGES;
export type TranslationDict = Record<I18nKey, string>;
