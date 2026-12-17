// Synthetic characterization fixtures for every kind: blank, existing, malformed, oversized and future.
// Shared by model, session, domain and worker tests. Never contains real user data.
import { blankV1, type V1File } from './model/v1'
import { BODY_LIMIT } from './model/validate'

export const FIXTURE_FILE = '00000000-0000-4000-8000-00000000f11e'
export const FIXTURE_IMAGE = '00000000-0000-4000-8000-0000000001a6'

export const v1Doc: V1File = {
  ...blankV1('doc'),
  doc: {
    type: 'doc',
    content: [
      { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Quarterly brief' }] },
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Revenue grew ' },
          { type: 'text', text: 'twelve percent', marks: [{ type: 'bold' }] },
          { type: 'text', text: '. Revenue grew again in March.' },
        ],
      },
      {
        type: 'bulletList',
        content: [
          {
            type: 'listItem',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hire two engineers' }] }],
          },
          {
            type: 'listItem',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Ship the editor' }] }],
          },
        ],
      },
      {
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [
              {
                type: 'tableHeader',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Team' }] }],
              },
              {
                type: 'tableHeader',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Budget' }] }],
              },
            ],
          },
          {
            type: 'tableRow',
            content: [
              {
                type: 'tableCell',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Platform' }] }],
              },
              {
                type: 'tableCell',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: '120000' }] }],
              },
            ],
          },
        ],
      },
      { type: 'codeBlock', content: [{ type: 'text', text: 'const x = 1' }] },
    ],
  },
}

export const v1Sheet: V1File = {
  ...blankV1('sheet'),
  sheets: [
    {
      name: 'Budget',
      cells: {
        A1: 'Category',
        B1: 'Amount',
        A2: 'Travel',
        B2: '1200',
        A3: 'Hardware',
        B3: '3400',
        A4: 'Total',
        B4: '=SUM(B2:B3)',
        C2: '=B2*0.2',
        // v1 accepted rows up to 999, but its grid only showed 100 rows.
        A150: 'Beyond the visible grid',
        Z999: 'Far corner',
      },
      bold: ['A1', 'B1', 'A4'],
      chart: true,
    },
    { name: 'Notes', cells: { A1: 'Zero-prefixed ID', B1: '00123' }, bold: [], chart: false },
    { name: 'Sheet 3', cells: { A1: '1', A2: '=A1+1', A3: '=A3' }, bold: [], chart: false },
  ],
}

export const v1Slides: V1File = {
  ...blankV1('slides'),
  slides: Array.from({ length: 9 }, (_, i) => ({
    nodes: [
      { text: 'Slide ' + (i + 1), x: 10, y: 10, width: 80, size: 6, color: '#161616' },
      { text: 'Body line one\nBody line two', x: 10, y: 40, width: 60, size: 3, color: '#333333' },
      { text: '', x: 70, y: 60, width: 20, size: 6, color: '#ff6729', box: true },
      ...(i === 2
        ? [{ text: '', x: 50, y: 50, width: 40, size: 6, color: '#161616', image: FIXTURE_IMAGE }]
        : []),
    ],
    notes: 'Speaker notes ' + (i + 1),
    bg: i % 2 ? '#ffffff' : '#fffaf0',
    fade: i % 3 === 0,
  })),
}

export const fixtures = {
  doc: { blank: blankV1('doc'), existing: v1Doc },
  sheet: { blank: blankV1('sheet'), existing: v1Sheet },
  slides: { blank: blankV1('slides'), existing: v1Slides },
}

/** Malformed bodies: not JSON, wrong kind, invalid cell key, missing slides. */
export const malformed = {
  notJson: '{"version":1,',
  wrongKind: JSON.stringify({ ...blankV1('doc'), kind: 'sheet' }),
  badCell: JSON.stringify({
    ...blankV1('sheet'),
    sheets: [{ name: 'x', cells: { a1: '1' }, bold: [], chart: false }],
  }),
  noSlides: JSON.stringify({ ...blankV1('slides'), slides: [] }),
}

/** A body over the 4,000,000-byte cap once encoded as UTF-8 (multi-byte characters). */
export function oversized(kind = 'doc') {
  const chunk = 'é'.repeat(1000)
  const n = Math.ceil(BODY_LIMIT / 2000) + 1
  return JSON.stringify({
    ...blankV1(kind),
    doc: {
      type: 'doc',
      content: Array.from({ length: n }, () => ({
        type: 'paragraph',
        content: [{ type: 'text', text: chunk }],
      })),
    },
  })
}

/** A body from a future format version. */
export const future = (kind: string) => JSON.stringify({ version: 99, kind, payload: { unknown: true } })
