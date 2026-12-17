import { describe, expect, test } from 'vitest'
import {
  countStatus,
  describeReport,
  emptyReport,
  hasLosses,
  mergeReports,
  ORIGINAL_FILE,
  ReportBuilder,
  reportLosses,
  summarizeReport,
} from './report'

describe('conversion reports', () => {
  test('builder merges repeated features and sorts losses first', () => {
    const r = new ReportBuilder()
      .editable('Paragraphs', 3)
      .editable('Paragraphs', 2)
      .unsupported('Macros', 1, 'Ignored')
      .approximated('Fonts', 2)
      .preserved('Formulas', 1)
      .add('Ignored', 'editable', 0)
      .build()
    expect(r.items).toEqual([
      { feature: 'Macros', status: 'unsupported', count: 1, note: 'Ignored' },
      { feature: 'Fonts', status: 'approximated', count: 2 },
      { feature: 'Formulas', status: 'preserved', count: 1 },
      { feature: 'Paragraphs', status: 'editable', count: 5 },
    ])
  })

  test('has() checks feature and optional status', () => {
    const b = new ReportBuilder().approximated('Charts')
    expect(b.has('Charts')).toBe(true)
    expect(b.has('Charts', 'editable')).toBe(false)
    expect(b.has('Tables')).toBe(false)
  })

  test('merge sums counts per feature and status', () => {
    const a = new ReportBuilder().editable('Cells', 2).build()
    const b = new ReportBuilder().editable('Cells', 3).unsupported('Pivot tables').build()
    expect(mergeReports(a, b, emptyReport()).items).toEqual([
      { feature: 'Pivot tables', status: 'unsupported', count: 1 },
      { feature: 'Cells', status: 'editable', count: 5 },
    ])
  })

  test('summaries count distinct features and ignore the original-file notice', () => {
    const clean = new ReportBuilder().editable('Text').preserved(ORIGINAL_FILE).build()
    expect(hasLosses(clean)).toBe(false)
    expect(reportLosses(clean)).toEqual([])
    expect(summarizeReport(clean)).toBe('All features converted')
    const lossy = new ReportBuilder()
      .approximated('Fonts', 4)
      .approximated('Shapes')
      .approximated('Borders')
      .unsupported('Macros')
      .preserved(ORIGINAL_FILE)
      .build()
    expect(countStatus(lossy, 'preserved')).toBe(0)
    expect(summarizeReport(lossy)).toBe('3 features approximated, 1 unsupported')
    expect(summarizeReport(new ReportBuilder().unsupported('Macros').build())).toBe(
      '1 feature unsupported',
    )
    expect(summarizeReport(new ReportBuilder().preserved('Formulas').build())).toBe(
      '1 feature preserved only',
    )
  })

  test('describeReport lists every item', () => {
    const r = new ReportBuilder().editable('Text', 2).unsupported('Macros', 1, 'Never run').build()
    expect(describeReport(r)).toEqual(['Macros (1): unsupported — Never run', 'Text (2): editable'])
  })
})
