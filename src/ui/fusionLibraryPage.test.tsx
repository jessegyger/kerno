import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { FusionLibraryPage } from './FusionLibraryPage';

describe('FusionLibraryPage hook stability', () => {
  it('keeps every React hook strictly above early return (!open) to prevent React #310', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/ui/FusionLibraryPage.tsx'), 'utf8');
    const fnStart = src.indexOf('export function FusionLibraryPage()');
    expect(fnStart).toBeGreaterThan(-1);
    const earlyRet = src.indexOf('if (!open) return null;', fnStart);
    expect(earlyRet).toBeGreaterThan(fnStart);
    const afterEarlyReturn = src.slice(earlyRet);
    expect(afterEarlyReturn).not.toMatch(/\buse(Memo|Effect|State|Ref|Callback)\s*\(/);
  });

  it('renders cleanly in default closed state via SSR without throwing', () => {
    expect(renderToStaticMarkup(<FusionLibraryPage />)).toBe('');
  });

  it('wires right-click context menu delete on library items without disturbing checkboxes', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/ui/FusionLibraryPage.tsx'), 'utf8');
    expect(src).toContain('onContextMenu={(e) => {');
    expect(src).toContain('role="menu"');
    expect(src).toContain('deleteDesigns([target.key])');
    expect(src).toContain('New Design Timeline Walk');
    expect(src).toContain('Open in Fusion');
    const importTab = readFileSync(resolve(process.cwd(), 'src/ui/FusionImportFromFusionTab.tsx'), 'utf8');
    expect(importTab).toContain('Import Selected (${selectedKeys.length})');
  });

  it('surfaces incomplete imports instead of green-complete and offers Resume', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/ui/FusionLibraryPage.tsx'), 'utf8');
    expect(src).toContain('assessLibraryImport');
    expect(src).toContain('isLocalCloudCacheComplete');
    expect(src).toContain('resumeIncompleteImport');
    expect(src).toContain('Import incomplete');
    expect(src).toContain("['incomplete', `Incomplete (${incompleteImportCount})`]");
  });
});
