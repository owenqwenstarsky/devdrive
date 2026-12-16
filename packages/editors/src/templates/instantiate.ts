// Build a template into a new native file. Every ID (blocks, tabs, rows, columns, styles, ranges,
// slides, objects, groups, animations) is regenerated on creation, and the result carries no sharing,
// review threads, suggestions, personal filter views or history: it is a brand new file.
import { newId } from '../model/ids'
import {
  blankTab,
  defaultLayouts,
  defaultPage,
  defaultStyles,
  defaultTheme,
  slideFromLayout,
  SLIDE_SIZE,
} from '../model/defaults'
import type { RichMark, RichNode } from '../model/richtext'
import type {
  CellStyle,
  DocFile,
  NativeFile,
  Paragraph,
  RangeRef,
  SheetFile,
  SheetTab,
  Slide,
  SlideObject,
  SlidesFile,
  TextRun,
} from '../model/v2'
import { blockTypesWithId } from '../model/blocks'
import { templateById, type TemplateKind } from './catalog'

/* ───────────────────────── ID regeneration ───────────────────────── */

const REVIEW_MARKS = new Set(['comment', 'insertion', 'deletion', 'formatChange'])

/** Fresh IDs for a document; drops review marks (threads and suggestions belong to the old file). */
function regenerateDoc(file: DocFile): DocFile {
  const map = new Map<string, string>()
  const assign = (n: RichNode) => {
    if (blockTypesWithId.has(n.type) && typeof n.attrs?.id === 'string') map.set(n.attrs.id, newId('b'))
    n.content?.forEach(assign)
  }
  for (const t of file.tabs) assign(t.doc)
  const rewrite = (n: RichNode): RichNode | null => {
    // Text that only exists as a pending deletion suggestion is dropped with the suggestion.
    if (n.type === 'text' && n.marks?.some((m) => m.type === 'insertion')) {
      /* accepted: keep the text, drop the mark below */
    }
    const out: RichNode = { ...n }
    if (n.attrs) {
      const attrs: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(n.attrs))
        attrs[k] = typeof v === 'string' && map.has(v) ? map.get(v) : v
      if (blockTypesWithId.has(n.type) && typeof n.attrs.id === 'string')
        attrs.id = map.get(n.attrs.id) ?? newId('b')
      out.attrs = attrs
    }
    if (n.marks) {
      const marks: RichMark[] = n.marks.filter((m) => !REVIEW_MARKS.has(m.type))
      if (n.marks.some((m) => m.type === 'deletion')) return null
      if (marks.length) out.marks = marks
      else delete out.marks
    }
    if (n.content) out.content = n.content.map(rewrite).filter((c): c is RichNode => !!c)
    return out
  }
  return {
    ...structuredClone(file),
    tabs: file.tabs.map((t) => ({
      id: newId('t'),
      title: t.title,
      doc: rewrite(t.doc) ?? { type: 'doc', content: [] },
    })),
  }
}

/** Fresh IDs for a workbook: tabs, rows, columns, styles and every structure that refers to them. */
function regenerateSheet(source: SheetFile): SheetFile {
  const file = structuredClone(source)
  const styleIds = new Map(file.styles.map((s) => [s.id, newId('st')]))
  const tabIds = new Map(file.tabs.map((t) => [t.id, newId('s')]))
  const axes = new Map<string, string>()
  for (const t of file.tabs) {
    for (const r of t.rows) axes.set(t.id + '\u0000' + r, newId('r'))
    for (const c of t.cols) axes.set(t.id + '\u0000' + c, newId('c'))
  }
  const ax = (tab: string, id: string) => axes.get(tab + '\u0000' + id) ?? id
  const range = (tab: string, r: RangeRef): RangeRef => ({
    r0: ax(tab, r.r0),
    c0: ax(tab, r.c0),
    r1: ax(tab, r.r1),
    c1: ax(tab, r.c1),
  })
  const tabs: SheetTab[] = file.tabs.map((t) => {
    const old = t.id
    const cells: SheetTab['cells'] = {}
    for (const [k, cell] of Object.entries(t.cells)) {
      const [r, c] = k.split(':')
      cells[ax(old, r) + ':' + ax(old, c)] = {
        ...cell,
        ...(cell.s ? { s: styleIds.get(cell.s) ?? cell.s } : {}),
      }
    }
    const props = (p: Record<string, unknown>) =>
      Object.fromEntries(Object.entries(p).map(([k, v]) => [ax(old, k), v]))
    return {
      ...t,
      id: tabIds.get(old)!,
      rows: t.rows.map((r) => ax(old, r)),
      cols: t.cols.map((c) => ax(old, c)),
      rowProps: props(t.rowProps) as SheetTab['rowProps'],
      colProps: props(t.colProps) as SheetTab['colProps'],
      cells,
      merges: t.merges.map((m) => ({ ...range(old, m), id: newId('m') })),
      ...(t.filter
        ? {
            filter: {
              ...t.filter,
              range: range(old, t.filter.range),
              criteria: Object.fromEntries(
                Object.entries(t.filter.criteria).map(([k, v]) => [ax(old, k), v]),
              ),
              ...(t.filter.sort
                ? { sort: t.filter.sort.map((s) => ({ ...s, col: ax(old, s.col) })) }
                : {}),
            },
          }
        : {}),
      // Personal filter views belong to people on the original file.
      filterViews: [],
      validations: t.validations.map((v) => ({ ...v, id: newId('v'), range: range(old, v.range) })),
      conditional: t.conditional.map((c) => ({ ...c, id: newId('cf'), range: range(old, c.range) })),
      // Protection stays, but editor grants refer to people and are not carried over.
      protected: t.protected.map((p) => ({
        ...p,
        id: newId('p'),
        editors: [],
        ...(p.range ? { range: range(old, p.range) } : {}),
      })),
      charts: t.charts.map((c) => ({
        ...c,
        id: newId('ch'),
        source: { ...c.source, range: range(old, c.source.range) },
        position: { ...c.position, row: ax(old, c.position.row), col: ax(old, c.position.col) },
      })),
      pivots: t.pivots.map((p) => {
        const src = p.source.tab
        return {
          ...p,
          id: newId('pv'),
          source: { tab: tabIds.get(src) ?? src, range: range(src, p.source.range) },
          target: { row: ax(old, p.target.row), col: ax(old, p.target.col) },
          rows: p.rows.map((c) => ax(src, c)),
          cols: p.cols.map((c) => ax(src, c)),
          values: p.values.map((v) => ({ ...v, col: ax(src, v.col) })),
          filters: p.filters.map((f) => ({ ...f, col: ax(src, f.col) })),
        }
      }),
      ...(t.print
        ? {
            print: {
              ...t.print,
              ...(t.print.range ? { range: range(old, t.print.range) } : {}),
              breaks: t.print.breaks.map((b) => ax(old, b)),
            },
          }
        : {}),
    }
  })
  return {
    ...file,
    tabs,
    styles: file.styles.map((s) => ({ ...s, id: styleIds.get(s.id)! })),
    names: file.names.map((n) => ({
      ...n,
      id: newId('n'),
      tab: tabIds.get(n.tab) ?? n.tab,
      range: range(n.tab, n.range),
    })),
  }
}

/** Fresh IDs for a presentation: slides, objects, groups, connectors and animations. */
function regenerateSlides(source: SlidesFile): SlidesFile {
  const file = structuredClone(source)
  return {
    ...file,
    slides: file.slides.map((s) => {
      const ids = new Map(s.objects.map((o) => [o.id, newId('o')]))
      const groups = new Map<string, string>()
      const objects = s.objects.map((o) => {
        const copy: SlideObject = { ...o, id: ids.get(o.id)! }
        if (o.group) {
          if (!groups.has(o.group)) groups.set(o.group, newId('g'))
          copy.group = groups.get(o.group)
        }
        if (o.line) {
          copy.line = { ...o.line }
          if (o.line.from) copy.line.from = ids.get(o.line.from)
          if (o.line.to) copy.line.to = ids.get(o.line.to)
          if (!copy.line.from) delete copy.line.from
          if (!copy.line.to) delete copy.line.to
        }
        return copy
      })
      return {
        ...s,
        id: newId('sl'),
        objects,
        animations: s.animations
          .filter((a) => ids.has(a.object))
          .map((a) => ({ ...a, id: newId('an'), object: ids.get(a.object)! })),
      }
    }),
  }
}

/** A copy of a native file with every content ID regenerated and review state removed. */
export function regenerateIds<T extends NativeFile>(file: T): T {
  if (file.kind === 'doc') return regenerateDoc(file) as T
  if (file.kind === 'sheet') return regenerateSheet(file) as T
  return regenerateSlides(file as SlidesFile) as T
}

/* ───────────────────────── Document builders ───────────────────────── */

let seq = 0
const tid = (p: string) => 'tpl' + p + ++seq
const txt = (text: string, marks?: RichMark[]): RichNode => ({
  type: 'text',
  text,
  ...(marks ? { marks } : {}),
})
const para = (text = '', marks?: RichMark[]): RichNode => ({
  type: 'paragraph',
  attrs: { id: tid('b') },
  ...(text ? { content: [txt(text, marks)] } : {}),
})
const hint = (text: string) =>
  para(text, [{ type: 'italic' }, { type: 'textStyle', attrs: { color: '#6b6b6b' } }])
const heading = (level: number, text: string): RichNode => ({
  type: 'heading',
  attrs: { id: tid('b'), level },
  content: [txt(text)],
})
const title = (text: string): RichNode => ({
  type: 'title',
  attrs: { id: tid('b') },
  content: [txt(text)],
})
const subtitle = (text: string): RichNode => ({
  type: 'subtitle',
  attrs: { id: tid('b') },
  content: [txt(text)],
})
const list = (type: 'bulletList' | 'orderedList', items: string[]): RichNode => ({
  type,
  attrs: { id: tid('b') },
  content: items.map((i) => ({ type: 'listItem', attrs: { id: tid('b') }, content: [para(i)] })),
})
const tasks = (items: string[]): RichNode => ({
  type: 'taskList',
  attrs: { id: tid('b') },
  content: items.map((i) => ({
    type: 'taskItem',
    attrs: { id: tid('b'), checked: false },
    content: [para(i)],
  })),
})
const table = (header: string[], rows: string[][]): RichNode => ({
  type: 'table',
  attrs: { id: tid('b') },
  content: [header, ...rows].map((r, i) => ({
    type: 'tableRow',
    attrs: { id: tid('b') },
    content: r.map((cell) => ({
      type: i === 0 ? 'tableHeader' : 'tableCell',
      attrs: { id: tid('b') },
      content: [para(cell)],
    })),
  })),
})

function docFile(content: RichNode[]): DocFile {
  return {
    version: 2,
    kind: 'doc',
    tabs: [{ id: tid('t'), title: 'Tab 1', doc: { type: 'doc', content } }],
    page: defaultPage('paged'),
    styles: defaultStyles(),
  }
}

const brief = () =>
  docFile([
    title('Project brief'),
    subtitle('[Project name] · [Owner] · [Date]'),
    heading(1, 'Summary'),
    hint('In two or three sentences, describe the problem, who it affects and the outcome you want.'),
    heading(1, 'Goals'),
    list('bulletList', [
      'A measurable outcome, for example “cut onboarding time from 5 days to 3”.',
      'A second outcome people can verify.',
      'What success looks like for the people affected.',
    ]),
    heading(1, 'Audience'),
    hint('Who will use or be affected by this work, and what they need from it.'),
    heading(1, 'Scope'),
    table(
      ['In scope', 'Out of scope'],
      [
        ['[Deliverable or change]', '[Related work this project will not do]'],
        ['[Deliverable or change]', '[Related work this project will not do]'],
      ],
    ),
    heading(1, 'Timeline'),
    table(
      ['Milestone', 'Owner', 'Date'],
      [
        ['Kickoff', '[Name]', '[Date]'],
        ['First review', '[Name]', '[Date]'],
        ['Launch', '[Name]', '[Date]'],
      ],
    ),
    heading(1, 'Risks and open questions'),
    list('bulletList', ['[Risk] — [mitigation]', '[Open question] — [who decides, by when]']),
    heading(1, 'Approvals'),
    table(
      ['Name', 'Role', 'Decision', 'Date'],
      [
        ['[Name]', 'Sponsor', '', ''],
        ['[Name]', 'Lead', '', ''],
      ],
    ),
  ])

const projectPlan = () =>
  docFile([
    title('Project plan'),
    subtitle('[Project name] · Last updated [date]'),
    heading(1, 'Overview'),
    hint('What the project delivers, for whom, and why now.'),
    heading(1, 'Objectives'),
    list('orderedList', [
      '[Objective with a measurable result]',
      '[Objective with a measurable result]',
      '[Objective with a measurable result]',
    ]),
    heading(1, 'Workstreams'),
    table(
      ['Workstream', 'Owner', 'Start', 'End', 'Status'],
      [
        ['Research', '[Name]', '[Date]', '[Date]', 'Not started'],
        ['Design', '[Name]', '[Date]', '[Date]', 'Not started'],
        ['Build', '[Name]', '[Date]', '[Date]', 'Not started'],
        ['Launch', '[Name]', '[Date]', '[Date]', 'Not started'],
      ],
    ),
    heading(1, 'Milestones'),
    table(
      ['Milestone', 'Date', 'Exit criteria'],
      [
        ['Plan approved', '[Date]', 'Sponsor sign-off on scope and budget'],
        ['Beta', '[Date]', '[What must be true]'],
        ['General availability', '[Date]', '[What must be true]'],
      ],
    ),
    heading(1, 'Dependencies'),
    list('bulletList', [
      '[Team or system] — [what we need, by when]',
      '[Team or system] — [what we need, by when]',
    ]),
    heading(1, 'Communication'),
    hint('Where updates are posted, how often, and who attends reviews.'),
  ])

const report = () =>
  docFile([
    title('Status report'),
    subtitle('[Team] · Week of [date]'),
    heading(1, 'Highlights'),
    list('bulletList', [
      '[Most important result this period]',
      '[Second result]',
      '[Anything the reader must act on]',
    ]),
    heading(1, 'Metrics'),
    table(
      ['Metric', 'Target', 'Actual', 'Status'],
      [
        ['[Metric]', '[Target]', '[Actual]', 'On track'],
        ['[Metric]', '[Target]', '[Actual]', 'At risk'],
        ['[Metric]', '[Target]', '[Actual]', 'On track'],
      ],
    ),
    heading(1, 'Risks and issues'),
    table(
      ['Issue', 'Impact', 'Owner', 'Next step'],
      [['[Issue]', '[Impact]', '[Name]', '[Action and date]']],
    ),
    heading(1, 'Next steps'),
    tasks(['[Action] — [owner], [date]', '[Action] — [owner], [date]', '[Action] — [owner], [date]']),
    para('Prepared by [name].', [{ type: 'italic' }]),
  ])

/* ───────────────────────── Sheet builders ───────────────────────── */

type SheetBuild = {
  file: SheetFile
  tab: SheetTab
  set: (a1: string, v: string, style?: string) => void
  at: (a1: string) => { row: string; col: string }
}

function sheetBuilder(name: string, rows: number, cols: number, styles: CellStyle[]): SheetBuild {
  const tab = blankTab(name, rows, cols)
  const at = (a1: string) => {
    const m = /^([A-Z]+)(\d+)$/.exec(a1)!
    let c = 0
    for (const ch of m[1]) c = c * 26 + ch.charCodeAt(0) - 64
    return { row: tab.rows[Number(m[2]) - 1], col: tab.cols[c - 1] }
  }
  const set = (a1: string, v: string, style?: string) => {
    const { row, col } = at(a1)
    tab.cells[row + ':' + col] = { ...(v !== '' ? { v } : {}), ...(style ? { s: style } : {}) }
  }
  return {
    file: {
      version: 2,
      kind: 'sheet',
      tabs: [tab],
      names: [],
      styles,
      settings: { locale: 'en-US', iterative: false },
    },
    tab,
    set,
    at,
  }
}
const rangeOf = (b: SheetBuild, from: string, to: string): RangeRef => {
  const a = b.at(from),
    z = b.at(to)
  return { r0: a.row, c0: a.col, r1: z.row, c1: z.col }
}

function budget(): SheetFile {
  const S = {
    head: tid('st'),
    money: tid('st'),
    total: tid('st'),
    totalMoney: tid('st'),
    hint: tid('st'),
  }
  const money = { type: 'currency' as const, decimals: 0, currency: '$', thousands: true }
  const line = { style: 'medium' as const, color: '#1f1f1f' }
  const b = sheetBuilder('Budget', 100, 8, [
    {
      id: S.head,
      bold: true,
      fill: '#f3efe6',
      borders: { bottom: { style: 'thin', color: '#c9c2b4' } },
    },
    { id: S.money, format: money },
    { id: S.total, bold: true, borders: { top: line } },
    { id: S.totalMoney, bold: true, format: money, borders: { top: line } },
    { id: S.hint, italic: true, color: '#6b6b6b' },
  ])
  const header = ['Category', 'Planned', 'Actual', 'Difference', 'Notes']
  header.forEach((h, i) => b.set(String.fromCharCode(65 + i) + '1', h, S.head))
  const lines: [string, number, number][] = [
    ['Salaries', 48000, 47250],
    ['Rent', 12000, 12000],
    ['Software', 3600, 4100],
    ['Equipment', 5000, 3800],
    ['Travel', 4000, 2650],
    ['Marketing', 6000, 6900],
    ['Training', 2000, 1200],
  ]
  lines.forEach(([name, planned, actual], i) => {
    const r = i + 2
    b.set('A' + r, name)
    b.set('B' + r, String(planned), S.money)
    b.set('C' + r, String(actual), S.money)
    b.set('D' + r, '=B' + r + '-C' + r, S.money)
  })
  // Blank lines inside the totals so new categories are counted without editing formulas.
  for (const r of [9, 10, 11]) {
    b.set('B' + r, '', S.money)
    b.set('C' + r, '', S.money)
    b.set('D' + r, '=B' + r + '-C' + r, S.money)
  }
  b.set('A9', 'Add a category', S.hint)
  b.set('A12', 'Total', S.total)
  b.set('B12', '=SUM(B2:B11)', S.totalMoney)
  b.set('C12', '=SUM(C2:C11)', S.totalMoney)
  b.set('D12', '=SUM(D2:D11)', S.totalMoney)
  b.set('E12', '', S.total)
  b.set('A14', 'Remaining (planned − actual)')
  b.set('B14', '=IF(B12=0,0,D12/B12)', tid('pct'))
  b.file.styles.push({
    id: b.tab.cells[b.at('B14').row + ':' + b.at('B14').col].s!,
    format: { type: 'percent', decimals: 1 },
  })
  const t = b.tab
  t.frozen = { rows: 1, cols: 0 }
  t.colProps[t.cols[0]] = { size: 200 }
  t.colProps[t.cols[4]] = { size: 260 }
  t.conditional.push({
    id: tid('cf'),
    range: rangeOf(b, 'D2', 'D11'),
    rule: { type: 'lt', values: ['0'] },
    style: { color: '#b42318' },
  })
  t.charts.push({
    id: tid('ch'),
    type: 'column',
    source: { range: rangeOf(b, 'A1', 'C8'), headers: true, series: 'columns' },
    title: 'Planned vs actual',
    colors: ['#2f6fdf', '#ff6729'],
    legend: 'bottom',
    position: { row: t.rows[1], col: t.cols[6], dx: 0, dy: 0, w: 520, h: 320 },
  })
  b.file.names.push({ id: tid('n'), name: 'Total_planned', tab: t.id, range: rangeOf(b, 'B12', 'B12') })
  return b.file
}

function serial(y: number, m: number, d: number) {
  return (Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86_400_000
}

function tracker(): SheetFile {
  const S = { head: tid('st'), date: tid('st'), label: tid('st') }
  const b = sheetBuilder('Tasks', 200, 10, [
    {
      id: S.head,
      bold: true,
      fill: '#f3efe6',
      borders: { bottom: { style: 'thin', color: '#c9c2b4' } },
    },
    { id: S.date, format: { type: 'date', pattern: 'yyyy-mm-dd' } },
    { id: S.label, bold: true },
  ])
  ;['Task', 'Owner', 'Status', 'Priority', 'Due', 'Notes'].forEach((h, i) =>
    b.set(String.fromCharCode(65 + i) + '1', h, S.head),
  )
  const rows: [string, string, string, string, number][] = [
    ['Draft the project brief', '[Name]', 'Done', 'High', serial(2027, 1, 8)],
    ['Review scope with stakeholders', '[Name]', 'In progress', 'High', serial(2027, 1, 15)],
    ['Collect budget estimates', '[Name]', 'Not started', 'Medium', serial(2027, 1, 22)],
    ['Confirm vendor contract', '[Name]', 'Blocked', 'Medium', serial(2027, 1, 29)],
    ['Plan the launch announcement', '[Name]', 'Not started', 'Low', serial(2027, 2, 5)],
  ]
  rows.forEach(([task, owner, status, priority, due], i) => {
    const r = i + 2
    b.set('A' + r, task)
    b.set('B' + r, owner)
    b.set('C' + r, status)
    b.set('D' + r, priority)
    b.set('E' + r, String(due), S.date)
  })
  for (let r = rows.length + 2; r <= 51; r++) b.set('E' + r, '', S.date)
  b.set('H1', 'Summary', S.head)
  b.set('I1', '', S.head)
  const summary: [string, string][] = [
    ['Tasks', '=COUNTA(A2:A51)'],
    ['Done', '=COUNTIF(C2:C51,"Done")'],
    ['In progress', '=COUNTIF(C2:C51,"In progress")'],
    ['Blocked', '=COUNTIF(C2:C51,"Blocked")'],
    ['Not started', '=COUNTIF(C2:C51,"Not started")'],
  ]
  summary.forEach(([label, f], i) => {
    b.set('H' + (i + 2), label, S.label)
    b.set('I' + (i + 2), f)
  })
  const t = b.tab
  t.frozen = { rows: 1, cols: 1 }
  t.colProps[t.cols[0]] = { size: 280 }
  t.colProps[t.cols[5]] = { size: 260 }
  t.colProps[t.cols[7]] = { size: 120 }
  t.filter = { range: rangeOf(b, 'A1', 'F51'), criteria: {} }
  t.validations.push(
    {
      id: tid('v'),
      range: rangeOf(b, 'C2', 'C51'),
      rule: { type: 'list', values: ['Not started', 'In progress', 'Blocked', 'Done'] },
      strict: true,
      dropdown: true,
    },
    {
      id: tid('v'),
      range: rangeOf(b, 'D2', 'D51'),
      rule: { type: 'list', values: ['High', 'Medium', 'Low'] },
      strict: true,
      dropdown: true,
    },
    {
      id: tid('v'),
      range: rangeOf(b, 'E2', 'E51'),
      rule: { type: 'date', op: 'gte', values: ['2020-01-01'] },
      strict: false,
      message: 'Enter a date, for example 2027-03-01.',
    },
  )
  t.conditional.push(
    {
      id: tid('cf'),
      range: rangeOf(b, 'C2', 'C51'),
      rule: { type: 'eq', values: ['Done'] },
      style: { fill: '#dcf3e5', color: '#146c43' },
    },
    {
      id: tid('cf'),
      range: rangeOf(b, 'C2', 'C51'),
      rule: { type: 'eq', values: ['Blocked'] },
      style: { fill: '#fde4e1', color: '#b42318' },
    },
  )
  return b.file
}

/* ───────────────────────── Slide builders ───────────────────────── */

const run = (text: string, extra: Partial<TextRun> = {}): TextRun => ({ text, ...extra })
const bullets = (items: string[]): Paragraph[] => items.map((i) => ({ runs: [run(i)], bullet: 'disc' }))

function fill(slide: Slide, role: NonNullable<SlideObject['placeholder']>, paragraphs: Paragraph[]) {
  const o = slide.objects.find((x) => x.placeholder === role)
  if (o?.text) o.text = { ...o.text, paragraphs }
}

function pitch(): SlidesFile {
  const layouts = defaultLayouts()
  const L = (kind: string) => layouts.find((l) => l.kind === kind)
  const center = (text: string): Paragraph[] => [{ runs: [run(text)], align: 'center' }]
  const slides: Slide[] = []
  const add = (kind: string, notes: string, build: (s: Slide) => void) => {
    const s = slideFromLayout(L(kind))
    s.notes = notes
    build(s)
    slides.push(s)
  }
  add(
    'title',
    'Introduce yourself and the company in one sentence. Keep this slide up while people settle in.',
    (s) => {
      fill(s, 'title', center('[Company name]'))
      fill(s, 'subtitle', center('[What you do, for whom, in one line]'))
    },
  )
  add('title-body', 'Tell one concrete story about a customer who has this problem today.', (s) => {
    fill(s, 'title', [{ runs: [run('The problem')] }])
    fill(
      s,
      'body',
      bullets([
        '[Who has the problem]',
        '[What it costs them today]',
        '[Why current options fall short]',
      ]),
    )
  })
  add('title-body', 'Show, don’t list: describe the moment the customer’s problem goes away.', (s) => {
    fill(s, 'title', [{ runs: [run('Our solution')] }])
    fill(
      s,
      'body',
      bullets([
        '[What the product does]',
        '[The key insight that makes it work]',
        '[What customers can do now that they couldn’t before]',
      ]),
    )
  })
  add(
    'chart',
    'Replace the sample numbers with your own. Paste a chart from Sheets to keep it in sync.',
    (s) => {
      fill(s, 'title', [{ runs: [run('Traction')] }])
      const ph = s.objects.findIndex((o) => o.placeholder === 'chart')
      const base = s.objects[ph]
      const chart: SlideObject = {
        id: tid('o'),
        type: 'chart',
        x: base?.x ?? 120,
        y: base?.y ?? 280,
        w: base?.w ?? SLIDE_SIZE.width - 240,
        h: base?.h ?? SLIDE_SIZE.height - 380,
        rotation: 0,
        name: 'Traction chart',
        alt: 'Column chart of active customers by quarter (sample data).',
        chart: {
          type: 'column',
          title: 'Active customers (sample)',
          labels: ['Q1', 'Q2', 'Q3', 'Q4'],
          series: [{ name: 'Customers', values: [12, 28, 51, 87], color: defaultTheme().colors.accent }],
        },
      }
      if (ph >= 0) s.objects.splice(ph, 1, chart)
      else s.objects.push(chart)
    },
  )
  add('title-only', 'Explain how you make money and what a typical customer pays.', (s) => {
    fill(s, 'title', [{ runs: [run('Business model')] }])
    s.objects.push({
      id: tid('o'),
      type: 'table',
      x: 120,
      y: 300,
      w: SLIDE_SIZE.width - 240,
      h: 320,
      rotation: 0,
      name: 'Pricing table',
      table: {
        header: true,
        rows: [
          ['Plan', 'Price', 'Includes'],
          ['Starter', '[$ / month]', '[Core features]'],
          ['Team', '[$ / user / month]', '[Collaboration, admin]'],
          ['Enterprise', '[Contact us]', '[Security, support]'],
        ],
        colWidths: [480, 480, SLIDE_SIZE.width - 240 - 960],
      },
    })
  })
  add(
    'comparison',
    'Introduce the people who will make this work and why they are the right team.',
    (s) => {
      fill(s, 'title', [{ runs: [run('Team')] }])
      fill(
        s,
        'body',
        bullets(['[Name] — [Role], [relevant experience]', '[Name] — [Role], [relevant experience]']),
      )
      fill(
        s,
        'body2',
        bullets(['[Name] — [Role], [relevant experience]', '[Advisor] — [why they help]']),
      )
    },
  )
  add('section', 'State the ask clearly, then stop talking and take questions.', (s) => {
    fill(s, 'title', [
      { runs: [run('Thank you')] },
      { runs: [run('[Your ask] · [email or link]', { size: 40 })] },
    ])
  })
  return { version: 2, kind: 'slides', size: { ...SLIDE_SIZE }, theme: defaultTheme(), layouts, slides }
}

/* ───────────────────────── Entry point ───────────────────────── */

const BUILDERS: Record<string, () => NativeFile> = {
  brief,
  'project-plan': projectPlan,
  report,
  budget,
  tracker,
  pitch,
}

/**
 * Create a new native file from a catalog template. Every ID is regenerated, and the file carries no
 * sharing, threads, suggestions or history. Throws for an unknown template ID.
 */
export function instantiateTemplate(id: string): {
  kind: TemplateKind
  name: string
  body: string
  file: NativeFile
} {
  const info = templateById(id)
  const build = BUILDERS[id]
  if (!info || !build) throw new Error('Unknown template: ' + id)
  const file = regenerateIds(build())
  return { kind: info.kind, name: info.name, body: JSON.stringify(file), file }
}
