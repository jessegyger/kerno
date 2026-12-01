/**
 * The 3D Print action. It lives in the S menu rather than the toolbars: it opens
 * a plate dialog, it does not arm a pointer tool on the viewport.
 */
import { registerPaletteAction } from '../ui/paletteActions';
import { usePrintStore } from './printStore';

function PrintIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3.2 6V3.2h9.6V6" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <path d="M2 8.2h12v3.6H2z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <path d="M7.1 6.1h1.8l-.9 1.7z" fill="currentColor" />
      <path d="M5.2 12.6v-1.3h5.6v1.3" fill="currentColor" fillOpacity="0.3" stroke="currentColor" strokeWidth="1.1" strokeLinejoin="round" />
    </svg>
  );
}

registerPaletteAction({
  id: 'print3d',
  label: '3D Print',
  section: 'Solid',
  keywords: ['3d print', 'print', 'build plate', 'plate', 'slicer', 'stl', '3mf', 'prepare to print'],
  icon: <PrintIcon />,
  run: () => usePrintStore.getState().open(),
});
