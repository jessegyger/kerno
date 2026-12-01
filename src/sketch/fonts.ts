/**
 * Font catalogs for Sketch Text.
 * All fonts are open-source (OFL-1.1) Fontsource TTFs so they work identically
 * across macOS, Windows, Linux, and iPad and parse into extrudable contours via opentype.js.
 */

export type FontCategory = 'handwriting' | 'sans' | 'serif' | 'display' | 'mono';

export interface FontDef {
  id: string;
  family: string;
  category: FontCategory;
  files: {
    regular: string;
    italic?: string;
    bold?: string;
    boldItalic?: string;
  };
}

export const SKETCH_FONTS: FontDef[] = [
  // —— Sans ——
  {
    id: 'inter',
    family: 'Inter',
    category: 'sans',
    files: {
      regular: 'https://cdn.jsdelivr.net/fontsource/fonts/inter@5.2.5/latin-400-normal.ttf',
      italic: 'https://cdn.jsdelivr.net/fontsource/fonts/inter@5.2.5/latin-400-italic.ttf',
      bold: 'https://cdn.jsdelivr.net/fontsource/fonts/inter@5.2.5/latin-700-normal.ttf',
      boldItalic: 'https://cdn.jsdelivr.net/fontsource/fonts/inter@5.2.5/latin-700-italic.ttf',
    },
  },
  {
    id: 'roboto',
    family: 'Roboto',
    category: 'sans',
    files: {
      regular: 'https://cdn.jsdelivr.net/fontsource/fonts/roboto@5.2.5/latin-400-normal.ttf',
      italic: 'https://cdn.jsdelivr.net/fontsource/fonts/roboto@5.2.5/latin-400-italic.ttf',
      bold: 'https://cdn.jsdelivr.net/fontsource/fonts/roboto@5.2.5/latin-700-normal.ttf',
      boldItalic: 'https://cdn.jsdelivr.net/fontsource/fonts/roboto@5.2.5/latin-700-italic.ttf',
    },
  },
  {
    id: 'open-sans',
    family: 'Open Sans',
    category: 'sans',
    files: {
      regular: 'https://cdn.jsdelivr.net/fontsource/fonts/open-sans@5.2.5/latin-400-normal.ttf',
      italic: 'https://cdn.jsdelivr.net/fontsource/fonts/open-sans@5.2.5/latin-400-italic.ttf',
      bold: 'https://cdn.jsdelivr.net/fontsource/fonts/open-sans@5.2.5/latin-700-normal.ttf',
      boldItalic: 'https://cdn.jsdelivr.net/fontsource/fonts/open-sans@5.2.5/latin-700-italic.ttf',
    },
  },
  {
    id: 'montserrat',
    family: 'Montserrat',
    category: 'sans',
    files: {
      regular: 'https://cdn.jsdelivr.net/fontsource/fonts/montserrat@5.2.5/latin-400-normal.ttf',
      italic: 'https://cdn.jsdelivr.net/fontsource/fonts/montserrat@5.2.5/latin-400-italic.ttf',
      bold: 'https://cdn.jsdelivr.net/fontsource/fonts/montserrat@5.2.5/latin-700-normal.ttf',
      boldItalic: 'https://cdn.jsdelivr.net/fontsource/fonts/montserrat@5.2.5/latin-700-italic.ttf',
    },
  },
  {
    id: 'space-grotesk',
    family: 'Space Grotesk',
    category: 'sans',
    files: {
      regular: 'https://cdn.jsdelivr.net/fontsource/fonts/space-grotesk@5.2.5/latin-400-normal.ttf',
      bold: 'https://cdn.jsdelivr.net/fontsource/fonts/space-grotesk@5.2.5/latin-700-normal.ttf',
    },
  },
  {
    id: 'rubik',
    family: 'Rubik',
    category: 'sans',
    files: {
      regular: 'https://cdn.jsdelivr.net/fontsource/fonts/rubik@5.2.5/latin-400-normal.ttf',
      italic: 'https://cdn.jsdelivr.net/fontsource/fonts/rubik@5.2.5/latin-400-italic.ttf',
      bold: 'https://cdn.jsdelivr.net/fontsource/fonts/rubik@5.2.5/latin-700-normal.ttf',
      boldItalic: 'https://cdn.jsdelivr.net/fontsource/fonts/rubik@5.2.5/latin-700-italic.ttf',
    },
  },

  // —— Cursive / Handwriting ——
  {
    id: 'dancing-script',
    family: 'Dancing Script',
    category: 'handwriting',
    files: {
      regular: 'https://cdn.jsdelivr.net/fontsource/fonts/dancing-script@5.2.5/latin-400-normal.ttf',
      bold: 'https://cdn.jsdelivr.net/fontsource/fonts/dancing-script@5.2.5/latin-700-normal.ttf',
    },
  },
  {
    id: 'great-vibes',
    family: 'Great Vibes',
    category: 'handwriting',
    files: {
      regular: 'https://cdn.jsdelivr.net/fontsource/fonts/great-vibes@5.2.5/latin-400-normal.ttf',
    },
  },
  {
    id: 'alex-brush',
    family: 'Alex Brush',
    category: 'handwriting',
    files: {
      regular: 'https://cdn.jsdelivr.net/fontsource/fonts/alex-brush@5.2.5/latin-400-normal.ttf',
    },
  },
  {
    id: 'allura',
    family: 'Allura',
    category: 'handwriting',
    files: {
      regular: 'https://cdn.jsdelivr.net/fontsource/fonts/allura@5.2.5/latin-400-normal.ttf',
    },
  },
  {
    id: 'parisienne',
    family: 'Parisienne',
    category: 'handwriting',
    files: {
      regular: 'https://cdn.jsdelivr.net/fontsource/fonts/parisienne@5.2.5/latin-400-normal.ttf',
    },
  },
  {
    id: 'pinyon-script',
    family: 'Pinyon Script',
    category: 'handwriting',
    files: {
      regular: 'https://cdn.jsdelivr.net/fontsource/fonts/pinyon-script@5.2.5/latin-400-normal.ttf',
    },
  },
  {
    id: 'tangerine',
    family: 'Tangerine',
    category: 'handwriting',
    files: {
      regular: 'https://cdn.jsdelivr.net/fontsource/fonts/tangerine@5.2.5/latin-400-normal.ttf',
      bold: 'https://cdn.jsdelivr.net/fontsource/fonts/tangerine@5.2.5/latin-700-normal.ttf',
    },
  },
  {
    id: 'sacramento',
    family: 'Sacramento',
    category: 'handwriting',
    files: {
      regular: 'https://cdn.jsdelivr.net/fontsource/fonts/sacramento@5.2.5/latin-400-normal.ttf',
    },
  },
  {
    id: 'pacifico',
    family: 'Pacifico',
    category: 'handwriting',
    files: {
      regular: 'https://cdn.jsdelivr.net/fontsource/fonts/pacifico@5.2.5/latin-400-normal.ttf',
    },
  },
  {
    id: 'satisfy',
    family: 'Satisfy',
    category: 'handwriting',
    files: {
      regular: 'https://cdn.jsdelivr.net/fontsource/fonts/satisfy@5.2.5/latin-400-normal.ttf',
    },
  },
  {
    id: 'yellowtail',
    family: 'Yellowtail',
    category: 'handwriting',
    files: {
      regular: 'https://cdn.jsdelivr.net/fontsource/fonts/yellowtail@5.2.5/latin-400-normal.ttf',
    },
  },
  {
    id: 'kaushan-script',
    family: 'Kaushan Script',
    category: 'handwriting',
    files: {
      regular: 'https://cdn.jsdelivr.net/fontsource/fonts/kaushan-script@5.2.5/latin-400-normal.ttf',
    },
  },
  {
    id: 'cookie',
    family: 'Cookie',
    category: 'handwriting',
    files: {
      regular: 'https://cdn.jsdelivr.net/fontsource/fonts/cookie@5.2.5/latin-400-normal.ttf',
    },
  },
  {
    id: 'courgette',
    family: 'Courgette',
    category: 'handwriting',
    files: {
      regular: 'https://cdn.jsdelivr.net/fontsource/fonts/courgette@5.2.5/latin-400-normal.ttf',
    },
  },
  {
    id: 'caveat',
    family: 'Caveat',
    category: 'handwriting',
    files: {
      regular: 'https://cdn.jsdelivr.net/fontsource/fonts/caveat@5.2.5/latin-400-normal.ttf',
      bold: 'https://cdn.jsdelivr.net/fontsource/fonts/caveat@5.2.5/latin-700-normal.ttf',
    },
  },
  {
    id: 'caveat-brush',
    family: 'Caveat Brush',
    category: 'handwriting',
    files: {
      regular: 'https://cdn.jsdelivr.net/fontsource/fonts/caveat-brush@5.2.5/latin-400-normal.ttf',
    },
  },
  {
    id: 'marck-script',
    family: 'Marck Script',
    category: 'handwriting',
    files: {
      regular: 'https://cdn.jsdelivr.net/fontsource/fonts/marck-script@5.2.5/latin-400-normal.ttf',
    },
  },
  {
    id: 'bad-script',
    family: 'Bad Script',
    category: 'handwriting',
    files: {
      regular: 'https://cdn.jsdelivr.net/fontsource/fonts/bad-script@5.2.5/latin-400-normal.ttf',
    },
  },

  // —— Serif ——
  {
    id: 'source-serif-4',
    family: 'Source Serif 4',
    category: 'serif',
    files: {
      regular: 'https://cdn.jsdelivr.net/fontsource/fonts/source-serif-4@5.2.5/latin-400-normal.ttf',
      italic: 'https://cdn.jsdelivr.net/fontsource/fonts/source-serif-4@5.2.5/latin-400-italic.ttf',
      bold: 'https://cdn.jsdelivr.net/fontsource/fonts/source-serif-4@5.2.5/latin-700-normal.ttf',
      boldItalic: 'https://cdn.jsdelivr.net/fontsource/fonts/source-serif-4@5.2.5/latin-700-italic.ttf',
    },
  },
  {
    id: 'playfair-display',
    family: 'Playfair Display',
    category: 'serif',
    files: {
      regular: 'https://cdn.jsdelivr.net/fontsource/fonts/playfair-display@5.2.5/latin-400-normal.ttf',
      italic: 'https://cdn.jsdelivr.net/fontsource/fonts/playfair-display@5.2.5/latin-400-italic.ttf',
      bold: 'https://cdn.jsdelivr.net/fontsource/fonts/playfair-display@5.2.5/latin-700-normal.ttf',
      boldItalic: 'https://cdn.jsdelivr.net/fontsource/fonts/playfair-display@5.2.5/latin-700-italic.ttf',
    },
  },
  {
    id: 'cormorant-garamond',
    family: 'Cormorant Garamond',
    category: 'serif',
    files: {
      regular: 'https://cdn.jsdelivr.net/fontsource/fonts/cormorant-garamond@5.2.5/latin-400-normal.ttf',
      italic: 'https://cdn.jsdelivr.net/fontsource/fonts/cormorant-garamond@5.2.5/latin-400-italic.ttf',
      bold: 'https://cdn.jsdelivr.net/fontsource/fonts/cormorant-garamond@5.2.5/latin-700-normal.ttf',
      boldItalic: 'https://cdn.jsdelivr.net/fontsource/fonts/cormorant-garamond@5.2.5/latin-700-italic.ttf',
    },
  },

  // —— Display ——
  {
    id: 'oswald',
    family: 'Oswald',
    category: 'display',
    files: {
      regular: 'https://cdn.jsdelivr.net/fontsource/fonts/oswald@5.2.5/latin-400-normal.ttf',
      bold: 'https://cdn.jsdelivr.net/fontsource/fonts/oswald@5.2.5/latin-700-normal.ttf',
    },
  },
  {
    id: 'lobster',
    family: 'Lobster',
    category: 'display',
    files: {
      regular: 'https://cdn.jsdelivr.net/fontsource/fonts/lobster@5.2.5/latin-400-normal.ttf',
    },
  },

  // —— Mono ——
  {
    id: 'source-code-pro',
    family: 'Source Code Pro',
    category: 'mono',
    files: {
      regular: 'https://cdn.jsdelivr.net/fontsource/fonts/source-code-pro@5.2.5/latin-400-normal.ttf',
      italic: 'https://cdn.jsdelivr.net/fontsource/fonts/source-code-pro@5.2.5/latin-400-italic.ttf',
      bold: 'https://cdn.jsdelivr.net/fontsource/fonts/source-code-pro@5.2.5/latin-700-normal.ttf',
      boldItalic: 'https://cdn.jsdelivr.net/fontsource/fonts/source-code-pro@5.2.5/latin-700-italic.ttf',
    },
  },
  {
    id: 'jetbrains-mono',
    family: 'JetBrains Mono',
    category: 'mono',
    files: {
      regular: 'https://cdn.jsdelivr.net/fontsource/fonts/jetbrains-mono@5.2.5/latin-400-normal.ttf',
      italic: 'https://cdn.jsdelivr.net/fontsource/fonts/jetbrains-mono@5.2.5/latin-400-italic.ttf',
      bold: 'https://cdn.jsdelivr.net/fontsource/fonts/jetbrains-mono@5.2.5/latin-700-normal.ttf',
      boldItalic: 'https://cdn.jsdelivr.net/fontsource/fonts/jetbrains-mono@5.2.5/latin-700-italic.ttf',
    },
  },
  {
    id: 'ibm-plex-mono',
    family: 'IBM Plex Mono',
    category: 'mono',
    files: {
      regular: 'https://cdn.jsdelivr.net/fontsource/fonts/ibm-plex-mono@5.2.5/latin-400-normal.ttf',
      italic: 'https://cdn.jsdelivr.net/fontsource/fonts/ibm-plex-mono@5.2.5/latin-400-italic.ttf',
      bold: 'https://cdn.jsdelivr.net/fontsource/fonts/ibm-plex-mono@5.2.5/latin-700-normal.ttf',
      boldItalic: 'https://cdn.jsdelivr.net/fontsource/fonts/ibm-plex-mono@5.2.5/latin-700-italic.ttf',
    },
  },
];

export const DEFAULT_SKETCH_FONT = SKETCH_FONTS[0]!;

export function fontById(id: string): FontDef {
  return SKETCH_FONTS.find((font) => font.id === id) ?? DEFAULT_SKETCH_FONT;
}

export function fontFileUrl(font: FontDef, bold: boolean, italic: boolean): string {
  if (bold && italic && font.files.boldItalic) return font.files.boldItalic;
  if (bold && font.files.bold) return font.files.bold;
  if (italic && font.files.italic) return font.files.italic;
  return font.files.regular;
}
