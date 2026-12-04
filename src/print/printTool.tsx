/**
 * The 3D Print action. It lives in the S menu rather than the toolbars: it opens
 * a plate dialog, it does not arm a pointer tool on the viewport.
 */
import { PrintIcon } from '../ui/menuChromeIcons';
import { registerPaletteAction } from '../ui/paletteActions';
import { usePrintStore } from './printStore';

registerPaletteAction({
  id: 'print3d',
  label: '3D Print',
  section: 'Solid',
  keywords: ['3d print', 'print', 'build plate', 'plate', 'slicer', 'stl', '3mf', 'prepare to print'],
  icon: <PrintIcon size={15} />,
  run: () => usePrintStore.getState().open(),
});
