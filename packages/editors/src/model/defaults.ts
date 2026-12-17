// Blank v2 files and shared defaults (page setup, paragraph styles, theme, layouts).
import { newId } from './ids'
import type {
  DocFile,
  Layout,
  PageSetup,
  SheetFile,
  SheetTab,
  Slide,
  SlideObject,
  SlidesFile,
  Theme,
  ParagraphStyle,
} from './v2'
import { styleKeys } from './v2'

export const SLIDE_SIZE = { width: 1920, height: 1080 }
export const DEFAULT_ROWS = 1000
export const DEFAULT_COLS = 26
export const DEFAULT_ROW_HEIGHT = 24
export const DEFAULT_COL_WIDTH = 100

export const defaultPage = (mode: PageSetup['mode'] = 'paged'): PageSetup => ({
  mode,
  size: 'letter',
  orientation: 'portrait',
  margins: { top: 72, right: 72, bottom: 72, left: 72 },
  columns: 1,
  header: '',
  footer: '',
  pageNumbers: 'none',
  differentFirst: false,
})

export const defaultStyles = (): Partial<Record<(typeof styleKeys)[number], ParagraphStyle>> => ({
  normal: { size: 11, lineHeight: 1.5, spaceAfter: 6 },
  title: { size: 26, bold: true, spaceAfter: 6 },
  subtitle: { size: 15, color: '#666666', spaceAfter: 16 },
  h1: { size: 20, bold: true, spaceBefore: 20, spaceAfter: 6 },
  h2: { size: 16, bold: true, spaceBefore: 18, spaceAfter: 6 },
  h3: { size: 14, bold: true, spaceBefore: 16, spaceAfter: 4 },
  h4: { size: 12, bold: true, spaceBefore: 14, spaceAfter: 4 },
  h5: { size: 11, bold: true, spaceBefore: 12, spaceAfter: 4 },
  h6: { size: 11, italic: true, spaceBefore: 12, spaceAfter: 4 },
})

export function blankDoc(): DocFile {
  return {
    version: 2,
    kind: 'doc',
    tabs: [
      {
        id: newId('t'),
        title: 'Tab 1',
        doc: { type: 'doc', content: [{ type: 'paragraph', attrs: { id: newId('b') } }] },
      },
    ],
    page: defaultPage('paged'),
    styles: defaultStyles(),
  }
}

export function blankTab(name: string, rows = DEFAULT_ROWS, cols = DEFAULT_COLS): SheetTab {
  return {
    id: newId('s'),
    name,
    rows: Array.from({ length: rows }, () => newId('r')),
    cols: Array.from({ length: cols }, () => newId('c')),
    rowProps: {},
    colProps: {},
    cells: {},
    frozen: { rows: 0, cols: 0 },
    merges: [],
    filterViews: [],
    validations: [],
    conditional: [],
    protected: [],
    charts: [],
    pivots: [],
  }
}

export function blankSheet(): SheetFile {
  return {
    version: 2,
    kind: 'sheet',
    tabs: [blankTab('Sheet 1')],
    names: [],
    styles: [],
    settings: { locale: 'en-US', iterative: false },
  }
}

export const defaultTheme = (): Theme => ({
  id: 'theme-default',
  name: 'Paper',
  fonts: { heading: 'Geist, system-ui, sans-serif', body: 'Geist, system-ui, sans-serif' },
  colors: {
    background: '#fffaf0',
    text: '#1f1f1f',
    heading: '#161616',
    accent: '#ff6729',
    accent2: '#2f6fdf',
    accent3: '#1f9d6b',
    muted: '#6b6b6b',
  },
})

const W = SLIDE_SIZE.width,
  H = SLIDE_SIZE.height
function placeholder(
  role: NonNullable<SlideObject['placeholder']>,
  x: number,
  y: number,
  w: number,
  h: number,
  align: 'left' | 'center' = 'left',
  valign: 'top' | 'middle' | 'bottom' = 'top',
): SlideObject {
  return {
    id: 'ph-' + role,
    type: 'text',
    placeholder: role,
    x,
    y,
    w,
    h,
    rotation: 0,
    // Run size is unset so the role's default (placeholderSize) and theme fonts apply.
    text: { paragraphs: [{ runs: [], align }], autoHeight: false, valign, fit: 'shrink' },
    name: role,
  }
}

/** Default layouts. Placeholder objects are templates; slides copy them with fresh IDs. */
export function defaultLayouts(): Layout[] {
  return [
    {
      id: 'layout-title',
      name: 'Title slide',
      kind: 'title',
      objects: [
        placeholder('title', 160, 340, W - 320, 220, 'center', 'bottom'),
        placeholder('subtitle', 160, 580, W - 320, 120, 'center', 'top'),
      ],
    },
    {
      id: 'layout-section',
      name: 'Section header',
      kind: 'section',
      objects: [placeholder('title', 160, 420, W - 320, 200, 'left', 'middle')],
    },
    {
      id: 'layout-title-body',
      name: 'Title and body',
      kind: 'title-body',
      objects: [
        placeholder('title', 120, 80, W - 240, 160),
        placeholder('body', 120, 280, W - 240, H - 380),
      ],
    },
    {
      id: 'layout-comparison',
      name: 'Comparison',
      kind: 'comparison',
      objects: [
        placeholder('title', 120, 80, W - 240, 160),
        placeholder('body', 120, 280, (W - 300) / 2, H - 380),
        placeholder('body2', 180 + (W - 300) / 2, 280, (W - 300) / 2, H - 380),
      ],
    },
    {
      id: 'layout-image',
      name: 'Title and image',
      kind: 'image',
      objects: [
        placeholder('title', 120, 80, W - 240, 160),
        placeholder('image', 120, 280, W - 240, H - 380),
      ],
    },
    {
      id: 'layout-chart',
      name: 'Title and chart',
      kind: 'chart',
      objects: [
        placeholder('title', 120, 80, W - 240, 160),
        placeholder('chart', 120, 280, W - 240, H - 380),
      ],
    },
    {
      id: 'layout-title-only',
      name: 'Title only',
      kind: 'title-only',
      objects: [placeholder('title', 120, 80, W - 240, 160)],
    },
    { id: 'layout-blank', name: 'Blank', kind: 'blank', objects: [] },
  ]
}

/** Default font size (logical px) for a placeholder role. */
export const placeholderSize: Record<NonNullable<SlideObject['placeholder']>, number> = {
  title: 72,
  subtitle: 40,
  body: 36,
  body2: 36,
  image: 32,
  chart: 32,
  footer: 20,
}

/** Instantiate a layout's placeholders with fresh object IDs. */
export function slideFromLayout(layout: Layout | undefined): Slide {
  return {
    id: newId('sl'),
    layout: layout?.id,
    objects: (layout?.objects ?? []).map((o) => ({ ...structuredClone(o), id: newId('o') })),
    notes: '',
    animations: [],
  }
}

export function blankSlides(): SlidesFile {
  const layouts = defaultLayouts()
  return {
    version: 2,
    kind: 'slides',
    size: { ...SLIDE_SIZE },
    theme: defaultTheme(),
    layouts,
    slides: [slideFromLayout(layouts[0])],
  }
}

export function blankFile(kind: string) {
  return kind === 'doc' ? blankDoc() : kind === 'sheet' ? blankSheet() : blankSlides()
}
