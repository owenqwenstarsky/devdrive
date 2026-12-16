// Slides editor: filmstrip, editing stage, speaker notes, panels (format options, theme, layouts,
// motion), commands for menus, toolbar, shortcuts and command search, find/replace, comments,
// clipboard, presenting, printing and image export. Every edit is an ID-addressed transaction on
// the session (one undo step each, with the slide and selection to restore).
import {
  AlignCenter,
  ArrowRight,
  Bold,
  BringToFront,
  Copy,
  Group,
  Image as ImageIcon,
  Italic,
  LayoutTemplate,
  Lock,
  Minus,
  Palette,
  Play,
  Plus,
  SendToBack,
  Shapes,
  SlidersHorizontal,
  Sparkles,
  Square,
  Table,
  Trash2,
  TriangleAlert,
  Type,
  Underline,
  Ungroup,
  BarChart3,
  MessageSquare,
} from 'lucide-react'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { flushSync } from 'react-dom'
import type { Item } from '../../../contracts/src/client'
import { useCommands, useRegistry, type Command } from '../commands/registry'
import { findShortcut } from '../commands/shortcuts'
import { focusInfo } from '../commands/focus'
import { applyOps, del, set, type Op } from '../model/ops'
import type { Paragraph, Slide, SlideObject, SlidesFile, TextRun } from '../model/v2'
import type { KindEditorProps, Location } from '../session/types'
import {
  useFind,
  usePanel,
  useSlots,
  useStatus,
  type FindAdapter,
  type FindOptions,
} from '../shell/slots'
import { badgeCounts, captureTarget, resolveTarget } from './anchors'
import { AnimationsSection, MotionPreview } from './Animations'
import { Canvas } from './Canvas'
import { copyObjects, copySlides, FRAGMENT_MIME, planPaste } from './clipboard'
import {
  alignObjects,
  deleteObjects,
  deleteSlides,
  distributeObjects,
  duplicateObjects,
  duplicateSlides,
  formatParagraphs,
  formatRuns,
  groupObjects,
  insertObjects,
  insertSlide,
  layoutTarget,
  moveSlides,
  nudgeObjects,
  orderObjects,
  pasteSlides,
  propagateTemplateGeometry,
  resetLayout,
  applyLayout,
  setGeometry,
  setParagraphs,
  setProps,
  setSkip,
  shiftSlides,
  slideTarget,
  targetScene,
  ungroupObjects,
  withDerived,
  type Target,
} from './edits'
import { downloadBlob, inlineImages, missingImagesNote, sceneToSvg, svgToPng } from './export'
import { Filmstrip } from './Filmstrip'
import { openableLink } from './SceneView'
import { findMatches, replaceMatches, type FindMatch } from './find'
import { boundsOf, boxOf, type Size } from './geometry'
import { Inspector } from './Inspector'
import type { InlineTextHandle, TextCommand } from './InlineText'
import {
  Dialog,
  ImagePicker,
  TablePicker,
  imageSrc,
  loadNatural,
  makeChart,
  makeConnector,
  makeImage,
  makeLine,
  makeShape,
  makeTable,
  makeTextBox,
} from './Insert'
import { LayoutsPanel } from './Layouts'
import { MasterPanel, MasterRail } from './Master'
import { Notes } from './Notes'
import { Presentation, type PresentResult } from './Presenter'
import { clock } from './present'
import { PrintDialog, PrintPages, type PrintOptions } from './Print'
import {
  buildScene,
  layoutOf,
  objectLabel,
  overflowIssues,
  slideTitle,
  type OverflowIssue,
  type Scene,
  type SceneEnv,
} from './scene'
import { expandSelection, nextInOrder, pruneSelection, units } from './selection'
import { shapeKinds, shapeLabels, type ShapeKind } from './shapes'
import { ThemePanel } from './Theme'
import { finalFrame } from './timeline'
import { TransitionSection, transitionStyle, useReducedMotion } from './Transitions'
import { fitArea, fitZoom, type AlignMode } from './transforms'
import { ZoomControl, stepZoom, zoomLabel, type ZoomSetting } from './Zoom'
import { requestComment } from '../review/compose'

export { diffSlides } from './diff'

type Dialogs =
  | { kind: 'image'; replace?: string; background?: boolean; placeholder?: string }
  | { kind: 'table' }
  | { kind: 'print' }
  | { kind: 'overflow'; issues: OverflowIssue[]; then: () => void; action: string }
  | null

type Presenting = { start: string; presenterWindow?: boolean; rehearse?: boolean }

const isEditableEl = (el: Element | null) =>
  !!el && ((el as HTMLElement).isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName))

const NOTES_KEY = 'devdrive:slides:notes-height'

export function SlidesEditor({ host, session, setAnchors }: KindEditorProps<SlidesFile>) {
  const file = session.model
  const readOnly = session.readOnly
  const registry = useRegistry()
  const slots = useSlots()
  const { notify, openPanel } = slots
  const items = host.state.items

  /* ───────────── Session-local state ───────────── */
  const [naturals, setNaturals] = useState<Record<string, Size>>({})
  const env = useMemo<SceneEnv>(
    () => ({ natural: (id) => naturals[id], src: (id) => imageSrc(items, id) }),
    [naturals, items],
  )
  const [activeId, setActiveId] = useState(file.slides[0].id)
  const [slideSel, setSlideSel] = useState<string[]>([file.slides[0].id])
  const [sel, setSel] = useState<string[]>([])
  const [editing, setEditingState] = useState<string | null>(null)
  const [caret, setCaret] = useState<{ x: number; y: number } | null>(null)
  const [cropping, setCropping] = useState<string | null>(null)
  const [mode, setMode] = useState<'slides' | 'master'>('slides')
  const [masterId, setMasterId] = useState<string | undefined>(file.layouts[0]?.id)
  const [zoom, setZoom] = useState<ZoomSetting>('fit')
  const [fit, setFit] = useState(0.5)
  const [notesH, setNotesH] = useState(() => {
    try {
      return Number(localStorage.getItem(NOTES_KEY)) || 150
    } catch {
      return 150
    }
  })
  const [notesShown, setNotesShown] = useState(true)
  const [snapping, setSnapping] = useState(true)
  const [presenting, setPresenting] = useState<Presenting | null>(null)
  const [dialog, setDialog] = useState<Dialogs>(null)
  const [printing, setPrinting] = useState<PrintOptions | null>(null)
  const [highlights, setHighlights] = useState<
    { id: string; target: import('../session/types').CommentTarget; active: boolean }[]
  >([])
  const [findHit, setFindHit] = useState<FindMatch | null>(null)
  const [motion, setMotion] = useState<null | 'animations'>(null)
  const [transitionKey, setTransitionKey] = useState(0)
  // The slide whose transition preview is playing. Cleared when the effect ends: its classes would
  // otherwise stay on the stage, keeping the reveal's clip-path (which cuts off handles and badges
  // above the slide) and replaying the effect when another slide with a different transition opens.
  const [transitionPreview, setTransitionPreview] = useState<string | null>(null)
  const [sessionTimings, setAutoAdvance] = useState<Record<string, number> | null>(null)
  // Saved timings (slide.transition.advance) apply to everyone; fresh rehearsals win for this session.
  const savedTimings = useMemo(() => {
    const out: Record<string, number> = {}
    for (const s of session.model.slides) if (s.transition?.advance) out[s.id] = s.transition.advance
    return Object.keys(out).length ? out : null
  }, [session.model.slides])
  const autoAdvance = sessionTimings ?? savedTimings
  const [filmFocus, setFilmFocus] = useState(0)
  const [announce, setAnnounce] = useState('')
  const reduce = useReducedMotion()
  const lastIndex = useRef(0)
  const inline = useRef<InlineTextHandle>(null)
  const viewportRef = useRef<HTMLDivElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const beforePresent = useRef<{ slide: string; selection: string[]; focus: HTMLElement | null } | null>(
    null,
  )
  const paste = useRef({ key: '', count: 0 })

  /* ───────────── Derived ───────────── */
  let activeIndex = file.slides.findIndex((s) => s.id === activeId)
  if (activeIndex < 0) activeIndex = Math.min(lastIndex.current, file.slides.length - 1)
  lastIndex.current = activeIndex
  const slide = file.slides[activeIndex]
  const layout = (mode === 'master' && file.layouts.find((l) => l.id === masterId)) || undefined
  const target: Target = layout ? layoutTarget(layout) : slideTarget(slide)
  const selection = pruneSelection(target.objects, sel)
  const selectedSlides = file.slides.filter((s) => slideSel.includes(s.id))
  const slidesForSettings =
    selectedSlides.length && selectedSlides.some((s) => s.id === slide.id) ? selectedSlides : [slide]
  const scene = targetScene(file, target, env)
  const effectiveZoom = zoom === 'fit' ? fit : zoom
  const overflow = useMemo(() => overflowIssues(file, env), [file, env])
  const setEditing = (id: string | null, at?: { x: number; y: number } | null) => {
    setCaret(at ?? null)
    setEditingState(id)
  }

  useEffect(() => {
    if (slide.id !== activeId) setActiveId(slide.id)
    if (!slideSel.some((id) => file.slides.some((s) => s.id === id))) setSlideSel([slide.id])
  })
  useEffect(() => {
    if (mode === 'master' && !layout) setMode('slides')
  }, [mode, layout])
  useEffect(() => {
    if (editing && !target.objects.some((o) => o.id === editing)) setEditingState(null)
    if (cropping && !target.objects.some((o) => o.id === cropping)) setCropping(null)
  })

  // Fit zoom follows the work area. The area is measured including scrollbars (fitArea), and resizes
  // render synchronously: with a plain state update the browser paints one frame of the previous,
  // larger stage, which overflows the narrowed viewport to the right and flashes scrollbars that then
  // re-trigger the fit. Observing the border box keeps those scrollbars from re-firing the observer.
  useLayoutEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const fitNow = () => {
      const area = fitArea(el)
      return area && fitZoom(file.size, area, 32)
    }
    const first = fitNow()
    if (first) setFit(first)
    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            const z = fitNow()
            if (z) flushSync(() => setFit(z))
          })
        : null
    ro?.observe(el, { box: 'border-box' })
    return () => ro?.disconnect()
  }, [file.size, notesShown, mode])

  useEffect(() => {
    try {
      localStorage.setItem(NOTES_KEY, String(notesH))
    } catch {
      // Storage unavailable: the height applies to this session only.
    }
  }, [notesH])

  // Presence for live sessions.
  useEffect(() => {
    session.live?.setPresence({ location: { slide: slide.id }, selection: { objects: selection } })
  }, [session.live, slide.id, selection.join()])

  // Announce selection changes to assistive technology.
  useEffect(() => {
    const objs = target.objects.filter((o) => selection.includes(o.id))
    setAnnounce(
      objs.length === 1
        ? 'Selected ' + objectLabel(objs[0])
        : objs.length
          ? objs.length + ' objects selected'
          : '',
    )
  }, [selection.join()])

  /* ───────────── Transactions ───────────── */
  const location = (objects: string[] = selection): Location => ({
    slide: slide.id,
    selection: { objects, ...(layout ? { layout: layout.id } : {}) },
  })
  const commit = (
    ops: Op[],
    label: string,
    opts: { selection?: string[]; group?: string; slide?: string; slides?: string[] } = {},
  ) => {
    if (readOnly || !ops.length) return
    let all = ops
    if (layout) all = [...ops, ...propagateTemplateGeometry(file, applyOps(file, ops).root, layout.id)]
    const after: Location = {
      slide: opts.slide ?? slide.id,
      selection: { objects: opts.selection ?? selection, ...(layout ? { layout: layout.id } : {}) },
    }
    session.apply({ ops: all, label, group: opts.group, before: location(), after })
    if (opts.selection) setSel(opts.selection)
    if (opts.slide) {
      setActiveId(opts.slide)
      setSlideSel(opts.slides ?? [opts.slide])
    }
  }
  const restore = (l?: Location) => {
    if (!l) return
    const s = l.selection as { objects?: string[]; layout?: string } | undefined
    if (s?.layout && file.layouts.some((x) => x.id === s.layout)) {
      setMode('master')
      setMasterId(s.layout)
    } else if (l.slide) setMode('slides')
    if (l.slide) {
      setActiveId(l.slide)
      setSlideSel([l.slide])
    }
    setSel(s?.objects ?? [])
    setEditingState(null)
    setCropping(null)
  }
  // The shell runs undo/redo (and history restores) and announces the Location to return to with a
  // DOM event on the editor root (LOCATION_EVENT in shell/EditorShell.tsx, kept as a literal here to
  // avoid an import cycle).
  const restoreRef = useRef(restore)
  restoreRef.current = restore
  useEffect(() => {
    const root = rootRef.current?.closest('[data-editor-root]')
    if (!root) return
    const on = (e: Event) => restoreRef.current((e as CustomEvent<Location | undefined>).detail)
    root.addEventListener('editor:location', on)
    return () => root.removeEventListener('editor:location', on)
  }, [])
  const goToSlide = (id: string, objects: string[] = []) => {
    setMode('slides')
    setActiveId(id)
    setSlideSel([id])
    setSel(objects)
    setEditingState(null)
    setCropping(null)
  }

  /* ───────────── Text formatting ───────────── */
  const textIds = () =>
    expandSelection(target.objects, selection).filter(
      (id) => target.objects.find((o) => o.id === id)?.text,
    )
  const sceneRuns = () =>
    scene.objects
      .filter((o) => textIds().includes(o.id))
      .flatMap((o) => o.text?.paragraphs.flatMap((p) => p.runs) ?? [])
  const format = (cmd: TextCommand, value?: string) => {
    if (editing && inline.current) {
      inline.current.exec(cmd, value)
      return
    }
    const ids = textIds()
    if (!ids.length) return
    const toggle = (k: 'bold' | 'italic' | 'underline' | 'strike') => {
      const on = sceneRuns().length > 0 && sceneRuns().every((r) => r[k])
      return formatRuns(target, ids, () => ({ [k]: !on }) as Partial<TextRun>)
    }
    let ops: Op[] = []
    switch (cmd) {
      case 'bold':
      case 'italic':
      case 'underline':
      case 'strike':
        ops = toggle(cmd)
        break
      case 'color':
        ops = formatRuns(target, ids, () => ({ color: value || undefined }))
        break
      case 'highlight':
        ops = formatRuns(target, ids, () => ({ highlight: value || undefined }))
        break
      case 'size':
        ops = formatRuns(target, ids, () => ({ size: Number(value) || undefined }))
        break
      case 'font':
        ops = formatRuns(target, ids, () => ({ font: value || undefined }))
        break
      case 'link':
        // Only links a slide can open (SceneView/InlineText use the same rule).
        ops = formatRuns(target, ids, () => ({ link: openableLink(value) }))
        break
      case 'clear':
        ops = formatRuns(target, ids, () => ({
          bold: undefined,
          italic: undefined,
          underline: undefined,
          strike: undefined,
          color: undefined,
          highlight: undefined,
          size: undefined,
          font: undefined,
          baseline: undefined,
        }))
        break
      case 'align':
        ops = formatParagraphs(target, ids, () => ({ align: value as Paragraph['align'] }))
        break
      case 'bullet': {
        const paras = target.objects.filter((o) => ids.includes(o.id)).flatMap((o) => o.text!.paragraphs)
        const on = paras.length > 0 && paras.every((p) => (p.bullet ?? 'none') === value)
        ops = formatParagraphs(target, ids, () => ({
          bullet: on || value === 'none' ? undefined : (value as Paragraph['bullet']),
        }))
        break
      }
      case 'indent':
      case 'outdent':
        ops = formatParagraphs(target, ids, (p) => {
          const level = Math.max(0, Math.min(8, (p.level ?? 0) + (cmd === 'indent' ? 1 : -1)))
          return { level: level || undefined }
        })
        break
    }
    commit(withDerived(file, target, ops, env), 'Format text')
  }
  const markState = (k: 'bold' | 'italic' | 'underline' | 'strike'): boolean | 'mixed' => {
    if (editing && inline.current) return inline.current.state()[k]
    const runs = sceneRuns().filter((r) => r.text)
    if (!runs.length) return false
    const n = runs.filter((r) => r[k]).length
    return n === runs.length ? true : n ? 'mixed' : false
  }

  /* ───────────── Object and slide actions ───────────── */
  const inSlides = () => (mode === 'slides' ? true : 'Not available while editing layouts')
  const canEditObjects = () => (selection.length ? true : 'Select an object first')
  const insert = (objs: SlideObject[], label: string, editText = false) => {
    commit(withDerived(file, target, insertObjects(target, objs), env), label, {
      selection: objs.map((o) => o.id),
    })
    setCropping(null)
    if (editText && objs[0]) setEditing(objs[0].id)
    else setEditingState(null)
  }
  const deleteSelected = () => {
    const all = expandSelection(target.objects, selection)
    const ids = all.filter((id) => !target.objects.find((o) => o.id === id)?.locked)
    if (ids.length < all.length) notify('Locked objects weren’t deleted. Unlock them first.')
    if (ids.length)
      commit(
        withDerived(file, target, deleteObjects(target, ids, scene), env),
        ids.length > 1 ? 'Delete objects' : 'Delete',
        { selection: [] },
      )
  }
  const duplicate = () => {
    const r = duplicateObjects(target, selection)
    commit(withDerived(file, target, r.ops, env), 'Duplicate', { selection: r.ids })
  }
  const nudge = (dx: number, dy: number) => {
    if (selection.some((id) => target.objects.find((o) => o.id === id)?.locked))
      notify('Locked objects don’t move.')
    commit(withDerived(file, target, nudgeObjects(target, selection, dx, dy), env), 'Move', {
      group: 'nudge:' + selection.join(),
    })
  }
  const align = (m: AlignMode) =>
    commit(withDerived(file, target, alignObjects(target, scene, selection, m), env), 'Align ' + m)
  const distribute = (axis: 'x' | 'y') =>
    commit(
      withDerived(file, target, distributeObjects(target, scene, selection, axis), env),
      'Distribute',
    )
  const toggleLock = () => {
    const ids = expandSelection(target.objects, selection)
    const lock = !ids.every((id) => target.objects.find((o) => o.id === id)?.locked)
    commit(
      ids.flatMap((id) => setProps(target, id, { locked: lock || undefined })),
      lock ? 'Lock' : 'Unlock',
    )
  }
  const newSlide = (layoutId?: string) => {
    const r = insertSlide(file, slide.id, layoutId)
    commit(r.ops, 'New slide', { slide: r.slide.id, selection: [] })
  }
  const filmIds = () =>
    slideSel.includes(slide.id)
      ? file.slides.filter((s) => slideSel.includes(s.id)).map((s) => s.id)
      : [slide.id]
  const removeSlides = () => {
    const ids = filmIds()
    const r = deleteSlides(file, ids)
    commit(r.ops, ids.length > 1 ? 'Delete slides' : 'Delete slide', { slide: r.next, selection: [] })
  }
  const dupSlides = () => {
    const r = duplicateSlides(file, filmIds())
    if (r.ids.length) commit(r.ops, 'Duplicate slide', { slide: r.ids[0], slides: r.ids, selection: [] })
  }
  const moveSlidesTo = (ids: string[], to: number) => {
    const ops = moveSlides(file, ids, to)
    if (ops.length)
      commit(ops, ids.length > 1 ? 'Move slides' : 'Move slide', { slide: slide.id, slides: ids })
  }
  const shift = (where: 'up' | 'down' | 'start' | 'end') => {
    const ids = filmIds()
    const ops = shiftSlides(file, ids, where)
    if (ops.length) commit(ops, 'Move slide', { slide: slide.id, slides: ids })
  }
  const skipToggle = () => {
    const ids = filmIds()
    const skip = !file.slides.filter((s) => ids.includes(s.id)).every((s) => s.skip)
    commit(setSkip(file, ids, skip), skip ? 'Skip slide' : 'Unskip slide')
  }

  /* ───────────── Images ───────────── */
  const rememberNatural = useCallback((item: string, size: Size) => {
    setNaturals((n) =>
      n[item]?.width === size.width && n[item]?.height === size.height ? n : { ...n, [item]: size },
    )
  }, [])
  type ImageRequest = Extract<NonNullable<Dialogs>, { kind: 'image' }>
  const altPrompt = () =>
    notify('Image inserted. Add alt text so everyone can follow your slide.', {
      label: 'Add alt text',
      run: () => openPanel('properties'),
    })
  // Runs with the latest state (after the image's natural size has loaded).
  const placeImage = (d: ImageRequest, item: Pick<Item, 'id' | 'name'>, nat: Size | null) => {
    if (d.background) {
      commit(
        slidesForSettings.map((s) =>
          set(['slides', s.id, 'background'], { ...s.background, image: item.id }),
        ),
        'Background image',
      )
      return
    }
    const into = d.replace ?? d.placeholder
    const old = into ? target.objects.find((o) => o.id === into) : undefined
    const sc = old && scene.objects.find((o) => o.id === old.id)
    const box = sc ? boxOf(sc) : old ? boxOf(old) : undefined
    if (old?.image && d.replace && box) {
      // Replace keeps the box (and the slide layout) and cover-crops the new picture into it.
      const fitted = makeImage(item.id, file.size, nat, box)
      const image = { ...old.image, item: item.id, crop: fitted.image!.crop, natural: undefined }
      commit(
        [
          set([...target.path, old.id, 'image'], image),
          ...setGeometry(target, { [old.id]: { h: box.h } }),
        ],
        'Replace image',
        {
          selection: [old.id],
        },
      )
      return
    }
    if (old && box) {
      // Fill the image placeholder: same place in the stacking order, cover-cropped to its box.
      const img = makeImage(item.id, file.size, nat, box)
      img.placeholder = old.placeholder
      const prev = target.objects[target.objects.indexOf(old) - 1]?.id ?? null
      commit([del(target.path, old.id), ...insertObjects(target, [img], prev)], 'Insert image', {
        selection: [img.id],
      })
      altPrompt()
      return
    }
    insert([makeImage(item.id, file.size, nat)], 'Insert image')
    altPrompt()
  }
  const placeRef = useRef(placeImage)
  placeRef.current = placeImage
  const applyImage = async (d: ImageRequest, item: Pick<Item, 'id' | 'name'>) => {
    const nat = naturals[item.id] ?? (await loadNatural(imageSrc(items, item.id)))
    if (nat) rememberNatural(item.id, nat)
    placeRef.current(d, item, nat)
  }
  /** Choose a Drive image with the shell's asset picker when available, else this editor's picker. */
  const chooseImage = (d: ImageRequest) => {
    if (readOnly) return
    if (slots.pickAsset)
      void slots
        .pickAsset({
          accept: 'image',
          title: d.replace
            ? 'Replace image'
            : d.background
              ? 'Background image'
              : 'Insert image from Drive',
        })
        .then((a) => a && applyImage(d, a))
    else setDialog(d)
  }

  /* ───────────── Export and print (with overflow check) ───────────── */
  const withOverflowCheck = (issues: OverflowIssue[], action: string, then: () => void) => {
    if (issues.length) setDialog({ kind: 'overflow', issues, then, action })
    else then()
  }
  const baseName = (host.item.name || 'slides').replace(/\.[^.]+$/, '')
  const exportSlide = (kind: 'png' | 'svg') =>
    withOverflowCheck(
      overflow.filter((i) => i.slide === slide.id),
      'Download',
      async () => {
        const s = buildScene(file, slide, 'export', env)
        const svg = sceneToSvg(s, { frame: finalFrame(slide) })
        const name = baseName + ' - slide ' + (activeIndex + 1)
        if (kind === 'svg') {
          downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), name + '.svg')
          return
        }
        const inlined = await inlineImages(svg)
        const png = await svgToPng(inlined.svg, s.width, s.height, 1)
        if (png) {
          downloadBlob(png, name + '.png')
          const note = missingImagesNote(inlined.missing)
          if (note) notify(note)
        } else {
          downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), name + '.svg')
          notify('PNG export isn’t available here, so the slide was downloaded as SVG.')
        }
      },
    )
  const print = () => withOverflowCheck(overflow, 'Print', () => setDialog({ kind: 'print' }))

  /* ───────────── Presenting ───────────── */
  const present = (
    opts: { fromStart?: boolean; presenterWindow?: boolean; rehearse?: boolean } = {},
  ) => {
    inline.current?.flush()
    setEditingState(null)
    setCropping(null)
    beforePresent.current = {
      slide: slide.id,
      selection,
      focus: document.activeElement as HTMLElement | null,
    }
    setMode('slides')
    setPresenting({
      start: opts.fromStart ? file.slides[0].id : slide.id,
      presenterWindow: opts.presenterWindow,
      rehearse: opts.rehearse,
    })
  }
  const endPresentation = (r: PresentResult) => {
    setPresenting(null)
    const b = beforePresent.current
    beforePresent.current = null
    if (b) {
      goToSlide(file.slides.some((s) => s.id === b.slide) ? b.slide : slide.id, b.selection)
      requestAnimationFrame(() => {
        if (b.focus?.isConnected) b.focus.focus({ preventScroll: true })
        else rootRef.current?.querySelector<HTMLElement>('.sl-stage')?.focus({ preventScroll: true })
      })
      const n = file.slides.findIndex((s) => s.id === r.slide)
      if (r.slide !== b.slide && n >= 0)
        notify('You stopped on slide ' + (n + 1) + '.', {
          label: 'Go to slide ' + (n + 1),
          run: () => goToSlide(r.slide),
        })
    }
    if (r.timings) {
      const total = Object.values(r.timings).reduce((a, x) => a + x, 0)
      const timings = r.timings
      notify('Rehearsal recorded · ' + clock(total) + ' total.', {
        label: 'Auto-advance with these timings',
        run: () => {
          setAutoAdvance(timings)
          // Editors keep the timings in the deck so they survive reloads and apply to other presenters.
          if (!session.readOnly)
            session.apply({
              ops: session.model.slides
                .filter((sl) => timings[sl.id])
                .map((sl) =>
                  set(['slides', sl.id, 'transition'], {
                    ...(sl.transition ?? { type: 'none', duration: 0 }),
                    advance: Math.round(timings[sl.id]),
                  }),
                ),
              label: 'Apply rehearsed timings',
            })
        },
      })
    }
  }

  /* ───────────── Clipboard ───────────── */
  const clip = useRef<(e: ClipboardEvent, kind: 'copy' | 'cut' | 'paste') => void>(() => {})
  clip.current = (e, kind) => {
    const active = document.activeElement
    if (!active || !rootRef.current?.contains(active) || isEditableEl(active) || presenting) return
    const inFilm = !!active.closest('.sl-filmstrip')
    const data = e.clipboardData
    if (!data) return
    if (kind === 'paste') {
      if (readOnly) return
      e.preventDefault()
      const fragment = data.getData(FRAGMENT_MIME)
      const key = fragment || data.getData('text/plain')
      paste.current =
        key && key === paste.current.key ? { key, count: paste.current.count + 1 } : { key, count: 1 }
      const images = Array.from(data.items ?? []).filter(
        (i) => i.kind === 'file' && i.type.startsWith('image/'),
      ).length
      const plan = planPaste(
        file,
        { fragment, html: data.getData('text/html'), text: data.getData('text/plain'), images },
        {
          slide: mode === 'slides' ? slide : undefined,
          preferSlides: inFilm,
          offset: 20 * paste.current.count,
        },
      )
      if (plan.kind === 'slides') {
        if (mode !== 'slides') return
        const r = pasteSlides(plan.slides, slide.id)
        commit(r.ops, plan.slides.length > 1 ? 'Paste slides' : 'Paste slide', {
          slide: r.ids[0],
          slides: r.ids,
          selection: [],
        })
      } else if (plan.kind === 'objects') {
        insert(plan.objects, 'Paste')
        if (plan.note) notify(plan.note)
      } else if (plan.kind === 'image')
        notify(plan.note, { label: 'Insert image', run: () => chooseImage({ kind: 'image' }) })
      return
    }
    if (!session.caps.copy) {
      e.preventDefault()
      notify('Copying is turned off for this file.')
      return
    }
    const source = {
      item: host.item.id,
      kind: 'slides' as const,
      name: host.item.name,
      head: host.item.head,
    }
    const payload =
      inFilm && mode === 'slides'
        ? copySlides(file, filmIds(), source)
        : selection.length
          ? copyObjects(
              target.objects.filter((o) => expandSelection(target.objects, selection).includes(o.id)),
              source,
            )
          : null
    if (!payload) return
    e.preventDefault()
    data.setData(FRAGMENT_MIME, JSON.stringify(payload.fragment))
    data.setData('text/plain', payload.text)
    data.setData('text/html', payload.html)
    if (kind === 'cut' && !readOnly) {
      if (inFilm && mode === 'slides') removeSlides()
      else deleteSelected()
    }
  }
  useEffect(() => {
    const on = (kind: 'copy' | 'cut' | 'paste') => (e: ClipboardEvent) => clip.current(e, kind)
    const copy = on('copy'),
      cut = on('cut'),
      pasteH = on('paste')
    document.addEventListener('copy', copy)
    document.addEventListener('cut', cut)
    document.addEventListener('paste', pasteH)
    return () => {
      document.removeEventListener('copy', copy)
      document.removeEventListener('cut', cut)
      document.removeEventListener('paste', pasteH)
    }
  }, [])

  /* ───────────── Latest values for long-lived adapters ───────────── */
  const latest = useRef({
    file,
    slide,
    selection,
    commit,
    readOnly,
    goToSlide,
    setFindHit,
    setNotesShown,
  })
  latest.current = { file, slide, selection, commit, readOnly, goToSlide, setFindHit, setNotesShown }

  /* ───────────── Comments ───────────── */
  useEffect(() => {
    setAnchors({
      capture: () =>
        captureTarget(latest.current.file, latest.current.slide.id, latest.current.selection),
      resolve: (t) => resolveTarget(latest.current.file, t),
      reveal: (t) => {
        if (t.kind !== 'slides') return
        const f = latest.current.file
        const s = f.slides.find((x) => x.id === t.slide)
        if (!s) return
        latest.current.goToSlide(
          s.id,
          t.object && s.objects.some((o) => o.id === t.object) ? [t.object] : [],
        )
      },
      highlight: (list) => setHighlights(list),
    })
    return () => setAnchors(null)
  }, [setAnchors])
  const badges = useMemo(() => badgeCounts(highlights), [highlights])

  /* ───────────── Find and replace ───────────── */
  const findAdapter = useMemo<FindAdapter>(() => {
    let matches: FindMatch[] = []
    let index = -1
    let query = ''
    let options: FindOptions = { caseSensitive: false, wholeWord: false }
    const show = () => {
      const m = matches[index]
      latest.current.setFindHit(m ?? null)
      if (!m) return
      latest.current.goToSlide(m.slide, m.object ? [m.object] : [])
      if (m.where === 'notes') latest.current.setNotesShown(true)
    }
    return {
      search(q, o) {
        query = q
        options = o
        const f = latest.current.file
        matches = findMatches(f, q, o)
        const from = f.slides.findIndex((s) => s.id === latest.current.slide.id)
        const order = new Map(f.slides.map((s, i) => [s.id, i]))
        index = matches.length
          ? Math.max(
              0,
              matches.findIndex((m) => (order.get(m.slide) ?? 0) >= from),
            )
          : -1
        show()
        return matches.length
      },
      current: () => index,
      next() {
        if (!matches.length) return
        index = (index + 1) % matches.length
        show()
      },
      previous() {
        if (!matches.length) return
        index = (index - 1 + matches.length) % matches.length
        show()
      },
      replace(r) {
        const m = matches[index]
        const l = latest.current
        if (!m || l.readOnly) return
        const ops = replaceMatches(l.file, [m], r)
        l.commit(ops, 'Replace', { slide: m.slide, selection: m.object ? [m.object] : [] })
        const nextFile = applyOps(l.file, ops).root
        matches = findMatches(nextFile, query, options)
        index = matches.length ? Math.min(index, matches.length - 1) : -1
        show()
      },
      replaceAll(r) {
        const l = latest.current
        if (l.readOnly || !matches.length) return 0
        const n = matches.length
        l.commit(replaceMatches(l.file, matches, r), 'Replace all')
        matches = []
        index = -1
        l.setFindHit(null)
        return n
      },
      clear() {
        matches = []
        index = -1
        latest.current.setFindHit(null)
      },
    }
  }, [])
  useFind(findAdapter)

  /* ───────────── Commands ───────────── */
  const sel1 = () =>
    selection.length === 1 ? target.objects.find((o) => o.id === selection[0]) : undefined
  const isText = () => (editing || textIds().length ? true : 'Select text or a text box')
  const twoUnits = () =>
    units(target.objects, expandSelection(target.objects, selection)).length >= 2
      ? true
      : 'Select two or more objects'
  const threeUnits = () =>
    units(target.objects, expandSelection(target.objects, selection)).length >= 3
      ? true
      : 'Select three or more objects'
  const commands: Command[] = [
    // Objects on the canvas.
    {
      id: 'object.duplicate',
      label: 'Duplicate',
      aliases: ['copy', 'clone'],
      shortcut: 'Mod+D',
      scope: 'canvas',
      menu: 'edit',
      group: 'objects',
      icon: Copy,
      context: ['canvas'],
      enabled: canEditObjects,
      run: duplicate,
    },
    {
      id: 'object.delete',
      label: 'Delete',
      aliases: ['remove'],
      shortcut: 'Delete',
      shortcuts: ['Backspace'],
      scope: 'canvas',
      menu: 'edit',
      group: 'objects',
      icon: Trash2,
      context: ['canvas'],
      enabled: canEditObjects,
      run: deleteSelected,
    },
    {
      id: 'object.selectAll',
      label: 'Select all',
      shortcut: 'Mod+A',
      scope: 'canvas',
      menu: 'edit',
      group: 'select',
      requires: 'view',
      run: () => setSel(scene.objects.filter((o) => !o.empty).map((o) => o.id)),
    },
    {
      id: 'object.deselect',
      label: 'Select none',
      shortcut: 'Escape',
      scope: 'canvas',
      requires: 'view',
      hidden: true,
      run: () => (cropping ? setCropping(null) : setSel([])),
    },
    {
      id: 'object.next',
      label: 'Select next object',
      shortcut: 'Tab',
      scope: 'canvas',
      requires: 'view',
      hidden: true,
      run: () => setSel(nextInOrder(target.objects, selection, false)),
    },
    {
      id: 'object.previous',
      label: 'Select previous object',
      shortcut: 'Shift+Tab',
      scope: 'canvas',
      requires: 'view',
      hidden: true,
      run: () => setSel(nextInOrder(target.objects, selection, true)),
    },
    {
      id: 'object.editText',
      label: 'Edit text',
      shortcut: 'Enter',
      scope: 'canvas',
      hidden: true,
      enabled: () => {
        const o = sel1()
        return o && (o.text || o.type === 'shape' || o.table)
          ? true
          : 'Select a text box, shape or table'
      },
      run: () => setEditing(selection[0]),
    },
    ...(
      [
        ['Left', -1, 0, 'ArrowLeft'],
        ['Right', 1, 0, 'ArrowRight'],
        ['Up', 0, -1, 'ArrowUp'],
        ['Down', 0, 1, 'ArrowDown'],
      ] as const
    ).flatMap(([name, dx, dy, key]): Command[] => [
      {
        id: 'object.nudge' + name,
        label: 'Nudge ' + name.toLowerCase(),
        shortcut: key,
        scope: 'canvas',
        hidden: true,
        enabled: canEditObjects,
        run: () => nudge(dx, dy),
      },
      {
        id: 'object.nudge' + name + 'Far',
        label: 'Nudge ' + name.toLowerCase() + ' 10px',
        shortcut: 'Shift+' + key,
        scope: 'canvas',
        hidden: true,
        enabled: canEditObjects,
        run: () => nudge(dx * 10, dy * 10),
      },
    ]),
    // Insert.
    {
      id: 'insert.textBox',
      label: 'Text box',
      aliases: ['text', 'type'],
      scope: 'global',
      menu: 'insert',
      group: 'objects',
      icon: Type,
      toolbar: 2,
      enabled: inSlides,
      run: () => insert([makeTextBox(file.size)], 'Insert text box', true),
    },
    {
      id: 'insert.image',
      label: 'Image from Drive…',
      aliases: ['picture', 'photo', 'image'],
      scope: 'global',
      menu: 'insert',
      group: 'objects',
      icon: ImageIcon,
      toolbar: 3,
      enabled: inSlides,
      run: () => chooseImage({ kind: 'image' }),
    },
    {
      id: 'insert.shape',
      label: 'Shape',
      scope: 'global',
      icon: Shapes,
      toolbar: 4,
      control: 'select',
      value: () => '',
      options: () => shapeKinds.map((k) => ({ value: k, label: shapeLabels[k] })),
      enabled: inSlides,
      hidden: true,
      run: (arg) =>
        insert([makeShape(((arg as ShapeKind) || 'rect') as ShapeKind, file.size)], 'Insert shape'),
    },
    ...shapeKinds.map((k): Command => ({
      id: 'insert.shape.' + k,
      label: shapeLabels[k],
      aliases: ['shape', k],
      scope: 'global',
      menu: 'insert',
      submenu: 'Shape',
      group: 'objects',
      icon: k === 'rect' ? Square : undefined,
      enabled: inSlides,
      run: () => insert([makeShape(k, file.size)], 'Insert shape'),
    })),
    {
      id: 'insert.line',
      label: 'Line',
      scope: 'global',
      menu: 'insert',
      group: 'lines',
      icon: Minus,
      toolbar: 5,
      enabled: inSlides,
      run: () => insert([makeLine(file.size)], 'Insert line'),
    },
    {
      id: 'insert.arrow',
      label: 'Arrow',
      scope: 'global',
      menu: 'insert',
      group: 'lines',
      icon: ArrowRight,
      enabled: inSlides,
      run: () => insert([makeLine(file.size, true)], 'Insert arrow'),
    },
    {
      id: 'insert.connector',
      label: 'Connector between selected objects',
      aliases: ['connect', 'link objects', 'arrow between'],
      scope: 'global',
      menu: 'insert',
      group: 'lines',
      enabled: () => {
        if (mode !== 'slides') return 'Not available while editing layouts'
        const objs = scene.objects.filter((o) => selection.includes(o.id) && !o.line)
        return objs.length === 2 ? true : 'Select exactly two objects'
      },
      run: () => {
        const objs = scene.objects.filter((o) => selection.includes(o.id) && !o.line)
        if (objs.length === 2) insert([makeConnector(objs[0], objs[1])], 'Insert connector')
      },
    },
    {
      id: 'insert.table',
      label: 'Table…',
      aliases: ['grid'],
      scope: 'global',
      menu: 'insert',
      group: 'objects',
      icon: Table,
      enabled: inSlides,
      run: (arg) => {
        const m = /^(\d+)x(\d+)$/.exec(arg ?? '')
        if (m) insert([makeTable(Number(m[1]), Number(m[2]), file.size)], 'Insert table')
        else setDialog({ kind: 'table' })
      },
    },
    {
      id: 'insert.chart',
      label: 'Chart',
      aliases: ['graph'],
      scope: 'global',
      menu: 'insert',
      group: 'objects',
      icon: BarChart3,
      enabled: inSlides,
      run: () => insert([makeChart(file.size)], 'Insert chart'),
    },
    {
      id: 'insert.slide',
      label: 'New slide',
      aliases: ['add slide'],
      shortcut: 'Mod+M',
      scope: 'global',
      menu: 'insert',
      group: 'slide',
      icon: Plus,
      toolbar: 1,
      enabled: inSlides,
      run: () => newSlide(),
    },
    // Format.
    {
      id: 'format.bold',
      label: 'Bold',
      shortcut: 'Mod+B',
      scope: 'canvas',
      menu: 'format',
      group: 'text',
      icon: Bold,
      toolbar: 10,
      enabled: isText,
      checked: () => markState('bold'),
      run: () => format('bold'),
    },
    {
      id: 'format.italic',
      label: 'Italic',
      shortcut: 'Mod+I',
      scope: 'canvas',
      menu: 'format',
      group: 'text',
      icon: Italic,
      toolbar: 11,
      enabled: isText,
      checked: () => markState('italic'),
      run: () => format('italic'),
    },
    {
      id: 'format.underline',
      label: 'Underline',
      shortcut: 'Mod+U',
      scope: 'canvas',
      menu: 'format',
      group: 'text',
      icon: Underline,
      toolbar: 12,
      enabled: isText,
      checked: () => markState('underline'),
      run: () => format('underline'),
    },
    {
      id: 'format.strike',
      label: 'Strikethrough',
      shortcut: 'Mod+Shift+X',
      scope: 'canvas',
      menu: 'format',
      group: 'text',
      enabled: isText,
      checked: () => markState('strike'),
      run: () => format('strike'),
    },
    {
      id: 'format.textColor',
      label: 'Text color',
      aliases: ['font color'],
      scope: 'global',
      menu: 'format',
      group: 'text',
      control: 'color',
      toolbar: 13,
      enabled: isText,
      value: () => {
        const c = [...new Set(sceneRuns().map((r) => r.color))]
        return c.length === 1 ? c[0] : ''
      },
      run: (v) => format('color', v),
    },
    {
      id: 'format.fontSize',
      label: 'Font size',
      aliases: ['text size'],
      scope: 'global',
      menu: 'format',
      group: 'text',
      control: 'number',
      toolbar: 14,
      enabled: isText,
      value: () => {
        const s = [...new Set(sceneRuns().map((r) => r.size))]
        return s.length === 1 ? String(Math.round(s[0])) : ''
      },
      run: (v) => {
        if (v) format('size', v)
      },
    },
    {
      id: 'format.align',
      label: 'Align text',
      aliases: ['alignment', 'justify'],
      scope: 'global',
      menu: 'format',
      group: 'paragraph',
      icon: AlignCenter,
      control: 'select',
      toolbar: 15,
      enabled: isText,
      options: () =>
        ['left', 'center', 'right', 'justify'].map((a) => ({
          value: a,
          label: a[0].toUpperCase() + a.slice(1),
        })),
      value: () => {
        const a = [
          ...new Set(
            scene.objects
              .filter((o) => textIds().includes(o.id))
              .flatMap((o) => o.text?.paragraphs.map((p) => p.align) ?? []),
          ),
        ]
        return a.length === 1 ? a[0] : ''
      },
      run: (v) => {
        if (v) format('align', v)
      },
    },
    {
      id: 'format.alignLeft',
      label: 'Align left',
      shortcut: 'Mod+Shift+L',
      scope: 'canvas',
      menu: 'format',
      submenu: 'Align text',
      group: 'paragraph',
      enabled: isText,
      run: () => format('align', 'left'),
    },
    {
      id: 'format.alignCenter',
      label: 'Align center',
      shortcut: 'Mod+Shift+E',
      scope: 'canvas',
      menu: 'format',
      submenu: 'Align text',
      group: 'paragraph',
      enabled: isText,
      run: () => format('align', 'center'),
    },
    {
      id: 'format.alignRight',
      label: 'Align right',
      shortcut: 'Mod+Shift+R',
      scope: 'canvas',
      menu: 'format',
      submenu: 'Align text',
      group: 'paragraph',
      enabled: isText,
      run: () => format('align', 'right'),
    },
    {
      id: 'format.alignJustify',
      label: 'Justify',
      shortcut: 'Mod+Shift+J',
      scope: 'canvas',
      menu: 'format',
      submenu: 'Align text',
      group: 'paragraph',
      enabled: isText,
      run: () => format('align', 'justify'),
    },
    {
      id: 'format.bullets',
      label: 'Bulleted list',
      aliases: ['bullets'],
      shortcut: 'Mod+Shift+8',
      scope: 'canvas',
      menu: 'format',
      group: 'paragraph',
      enabled: isText,
      run: () => format('bullet', 'disc'),
    },
    {
      id: 'format.numbered',
      label: 'Numbered list',
      aliases: ['numbers'],
      shortcut: 'Mod+Shift+7',
      scope: 'canvas',
      menu: 'format',
      group: 'paragraph',
      enabled: isText,
      run: () => format('bullet', 'number'),
    },
    {
      id: 'format.indent',
      label: 'Increase indent',
      shortcut: 'Mod+]',
      scope: 'canvas',
      menu: 'format',
      group: 'paragraph',
      enabled: isText,
      run: () => format('indent'),
    },
    {
      id: 'format.outdent',
      label: 'Decrease indent',
      shortcut: 'Mod+[',
      scope: 'canvas',
      menu: 'format',
      group: 'paragraph',
      enabled: isText,
      run: () => format('outdent'),
    },
    {
      id: 'format.clear',
      label: 'Clear formatting',
      shortcut: 'Mod+\\',
      scope: 'canvas',
      menu: 'format',
      group: 'paragraph',
      enabled: isText,
      run: () => format('clear'),
    },
    {
      id: 'format.crop',
      label: 'Crop image',
      scope: 'global',
      menu: 'format',
      group: 'image',
      enabled: () => (sel1()?.image ? true : 'Select an image'),
      checked: () => !!cropping,
      run: () => setCropping(cropping ? null : selection[0]),
    },
    {
      id: 'format.altText',
      label: 'Alt text…',
      aliases: ['accessibility', 'description'],
      scope: 'global',
      menu: 'format',
      group: 'image',
      context: ['canvas'],
      enabled: () => (sel1() ? true : 'Select one object'),
      run: () => {
        openPanel('properties')
        setTimeout(
          () => (document.getElementById('sl-alt-text') as HTMLTextAreaElement | null)?.focus(),
          50,
        )
      },
    },
    {
      id: 'format.options',
      label: 'Format options',
      aliases: ['properties', 'inspector', 'position', 'size', 'opacity'],
      scope: 'global',
      menu: 'format',
      group: 'panels',
      icon: SlidersHorizontal,
      toolbar: 25,
      requires: 'view',
      context: ['canvas'],
      run: () => openPanel('properties'),
    },
    // Arrange.
    {
      id: 'arrange.front',
      label: 'Bring to front',
      aliases: ['order', 'z-order'],
      shortcut: 'Mod+Shift+ArrowUp',
      scope: 'canvas',
      menu: 'arrange',
      submenu: 'Order',
      group: 'order',
      icon: BringToFront,
      context: ['canvas'],
      enabled: canEditObjects,
      run: () => commit(orderObjects(target, selection, 'front'), 'Bring to front'),
    },
    {
      id: 'arrange.forward',
      label: 'Bring forward',
      shortcut: 'Mod+ArrowUp',
      scope: 'canvas',
      menu: 'arrange',
      submenu: 'Order',
      group: 'order',
      context: ['canvas'],
      enabled: canEditObjects,
      run: () => commit(orderObjects(target, selection, 'forward'), 'Bring forward'),
    },
    {
      id: 'arrange.backward',
      label: 'Send backward',
      shortcut: 'Mod+ArrowDown',
      scope: 'canvas',
      menu: 'arrange',
      submenu: 'Order',
      group: 'order',
      context: ['canvas'],
      enabled: canEditObjects,
      run: () => commit(orderObjects(target, selection, 'backward'), 'Send backward'),
    },
    {
      id: 'arrange.back',
      label: 'Send to back',
      shortcut: 'Mod+Shift+ArrowDown',
      scope: 'canvas',
      menu: 'arrange',
      submenu: 'Order',
      group: 'order',
      icon: SendToBack,
      context: ['canvas'],
      enabled: canEditObjects,
      run: () => commit(orderObjects(target, selection, 'back'), 'Send to back'),
    },
    {
      id: 'arrange.align',
      label: 'Align',
      aliases: ['align objects'],
      scope: 'global',
      control: 'select',
      toolbar: 20,
      hidden: true,
      enabled: canEditObjects,
      value: () => '',
      options: () =>
        (['left', 'center', 'right', 'top', 'middle', 'bottom'] as const).map((m) => ({
          value: m,
          label: m[0].toUpperCase() + m.slice(1),
        })),
      run: (v) => {
        if (v) align(v as AlignMode)
      },
    },
    ...(['left', 'center', 'right', 'top', 'middle', 'bottom'] as const).map((m): Command => ({
      id: 'arrange.align.' + m,
      label: 'Align ' + (m === 'center' ? 'centers' : m === 'middle' ? 'middles' : m),
      aliases: ['align'],
      shortcut:
        m === 'left'
          ? 'Alt+Mod+Shift+L'
          : m === 'right'
            ? 'Alt+Mod+Shift+R'
            : m === 'center'
              ? 'Alt+Mod+Shift+C'
              : m === 'top'
                ? 'Alt+Mod+Shift+T'
                : m === 'bottom'
                  ? 'Alt+Mod+Shift+B'
                  : 'Alt+Mod+Shift+M',
      scope: 'canvas',
      menu: 'arrange',
      submenu: 'Align',
      group: 'align',
      context: ['canvas'],
      enabled: canEditObjects,
      run: () => align(m),
    })),
    {
      id: 'arrange.distribute.horizontal',
      label: 'Distribute horizontally',
      aliases: ['distribute', 'equal spacing'],
      scope: 'canvas',
      menu: 'arrange',
      submenu: 'Distribute',
      group: 'align',
      enabled: threeUnits,
      run: () => distribute('x'),
    },
    {
      id: 'arrange.distribute.vertical',
      label: 'Distribute vertically',
      aliases: ['distribute', 'equal spacing'],
      scope: 'canvas',
      menu: 'arrange',
      submenu: 'Distribute',
      group: 'align',
      enabled: threeUnits,
      run: () => distribute('y'),
    },
    {
      id: 'arrange.group',
      label: 'Group',
      aliases: ['group objects'],
      shortcut: 'Mod+Alt+G',
      scope: 'canvas',
      menu: 'arrange',
      group: 'group',
      icon: Group,
      context: ['canvas'],
      enabled: twoUnits,
      run: () => {
        const r = groupObjects(target, selection)
        commit(r.ops, 'Group', { selection: expandSelection(target.objects, selection) })
      },
    },
    {
      id: 'arrange.ungroup',
      label: 'Ungroup',
      shortcut: 'Mod+Alt+Shift+G',
      scope: 'canvas',
      menu: 'arrange',
      group: 'group',
      icon: Ungroup,
      context: ['canvas'],
      enabled: () =>
        selection.some((id) => target.objects.find((o) => o.id === id)?.group) ? true : 'Select a group',
      run: () => commit(ungroupObjects(target, selection), 'Ungroup'),
    },
    {
      id: 'arrange.lock',
      label: 'Lock position',
      aliases: ['lock', 'unlock', 'pin'],
      scope: 'canvas',
      menu: 'arrange',
      group: 'group',
      icon: Lock,
      context: ['canvas'],
      enabled: canEditObjects,
      checked: () =>
        selection.length > 0 && selection.every((id) => target.objects.find((o) => o.id === id)?.locked),
      run: toggleLock,
    },
    {
      id: 'arrange.rotateRight',
      label: 'Rotate 90° clockwise',
      aliases: ['rotate'],
      scope: 'canvas',
      menu: 'arrange',
      submenu: 'Rotate',
      group: 'rotate',
      enabled: canEditObjects,
      run: () =>
        commit(
          setGeometry(
            target,
            Object.fromEntries(
              selection.map((id) => [
                id,
                { rotation: (target.objects.find((o) => o.id === id)?.rotation ?? 0) + 90 },
              ]),
            ),
          ),
          'Rotate',
        ),
    },
    {
      id: 'arrange.rotateLeft',
      label: 'Rotate 90° counter-clockwise',
      aliases: ['rotate'],
      scope: 'canvas',
      menu: 'arrange',
      submenu: 'Rotate',
      group: 'rotate',
      enabled: canEditObjects,
      run: () =>
        commit(
          setGeometry(
            target,
            Object.fromEntries(
              selection.map((id) => [
                id,
                { rotation: (target.objects.find((o) => o.id === id)?.rotation ?? 0) - 90 },
              ]),
            ),
          ),
          'Rotate',
        ),
    },
    {
      id: 'arrange.snap',
      label: 'Snap to guides',
      aliases: ['snapping', 'guides'],
      scope: 'global',
      menu: 'arrange',
      group: 'snap',
      requires: 'view',
      checked: () => snapping,
      run: () => setSnapping(!snapping),
    },
    // Slides.
    {
      id: 'slide.new',
      label: 'New slide',
      aliases: ['add slide'],
      scope: 'panel',
      menu: 'slide',
      group: 'slides',
      icon: Plus,
      context: ['panel'],
      enabled: inSlides,
      run: () => newSlide(),
    },
    {
      id: 'slide.duplicate',
      label: 'Duplicate slide',
      aliases: ['copy slide'],
      scope: 'panel',
      menu: 'slide',
      group: 'slides',
      context: ['panel'],
      enabled: inSlides,
      run: dupSlides,
    },
    {
      id: 'slide.delete',
      label: 'Delete slide',
      scope: 'panel',
      menu: 'slide',
      group: 'slides',
      context: ['panel'],
      enabled: inSlides,
      run: removeSlides,
    },
    {
      id: 'slide.skip',
      label: 'Skip slide',
      aliases: ['hide slide', 'unskip'],
      scope: 'panel',
      menu: 'slide',
      group: 'slides',
      context: ['panel'],
      enabled: inSlides,
      checked: () => file.slides.filter((s) => filmIds().includes(s.id)).every((s) => s.skip),
      run: skipToggle,
    },
    {
      id: 'slide.moveUp',
      label: 'Move slide up',
      aliases: ['reorder'],
      scope: 'panel',
      menu: 'slide',
      submenu: 'Move',
      group: 'move',
      context: ['panel'],
      enabled: () =>
        mode === 'slides' && file.slides.findIndex((s) => filmIds().includes(s.id)) > 0
          ? true
          : 'Already first',
      run: () => shift('up'),
    },
    {
      id: 'slide.moveDown',
      label: 'Move slide down',
      aliases: ['reorder'],
      scope: 'panel',
      menu: 'slide',
      submenu: 'Move',
      group: 'move',
      context: ['panel'],
      enabled: () => {
        const ids = filmIds()
        return mode === 'slides' && file.slides[file.slides.length - 1].id !== ids[ids.length - 1]
          ? true
          : 'Already last'
      },
      run: () => shift('down'),
    },
    {
      id: 'slide.moveStart',
      label: 'Move slide to beginning',
      scope: 'panel',
      menu: 'slide',
      submenu: 'Move',
      group: 'move',
      enabled: inSlides,
      run: () => shift('start'),
    },
    {
      id: 'slide.moveEnd',
      label: 'Move slide to end',
      scope: 'panel',
      menu: 'slide',
      submenu: 'Move',
      group: 'move',
      enabled: inSlides,
      run: () => shift('end'),
    },
    {
      id: 'slide.previous',
      label: 'Previous slide',
      shortcut: 'PageUp',
      scope: 'canvas',
      requires: 'view',
      hidden: true,
      run: () => {
        if (activeIndex > 0) goToSlide(file.slides[activeIndex - 1].id)
      },
    },
    {
      id: 'slide.next',
      label: 'Next slide',
      shortcut: 'PageDown',
      scope: 'canvas',
      requires: 'view',
      hidden: true,
      run: () => {
        if (activeIndex < file.slides.length - 1) goToSlide(file.slides[activeIndex + 1].id)
      },
    },
    {
      id: 'slide.layout',
      label: 'Layout',
      aliases: ['layout', 'apply layout'],
      scope: 'global',
      control: 'select',
      toolbar: 30,
      enabled: inSlides,
      value: () => slide.layout ?? '',
      options: () => file.layouts.map((l) => ({ value: l.id, label: l.name })),
      run: (v) => {
        if (!v) {
          openPanel('layouts')
          return
        }
        commit(
          slidesForSettings.flatMap((s) => applyLayout(file, s.id, v)),
          'Apply layout',
        )
      },
    },
    {
      id: 'slide.layouts',
      label: 'Layouts…',
      aliases: ['layout'],
      scope: 'global',
      menu: 'slide',
      group: 'design',
      icon: LayoutTemplate,
      requires: 'view',
      run: () => openPanel('layouts'),
    },
    {
      id: 'slide.resetLayout',
      label: 'Reset layout',
      aliases: ['reset slide', 'reset placeholders'],
      scope: 'global',
      menu: 'slide',
      group: 'design',
      context: ['panel'],
      enabled: () => (mode === 'slides' && layoutOf(file, slide) ? true : 'This slide has no layout'),
      run: () =>
        commit(
          slidesForSettings.flatMap((s) => resetLayout(file, s.id)),
          'Reset layout',
        ),
    },
    {
      id: 'slide.theme',
      label: 'Theme…',
      aliases: ['theme', 'colors', 'fonts', 'design'],
      scope: 'global',
      menu: 'slide',
      group: 'design',
      icon: Palette,
      toolbar: 31,
      requires: 'view',
      run: () => openPanel('theme'),
    },
    {
      id: 'slide.editMaster',
      label: 'Edit theme and layouts',
      aliases: ['master', 'edit master', 'placeholders'],
      scope: 'global',
      menu: 'slide',
      group: 'design',
      checked: () => mode === 'master',
      run: () => {
        if (mode === 'master') setMode('slides')
        else {
          setMasterId(
            slide.layout && file.layouts.some((l) => l.id === slide.layout)
              ? slide.layout
              : file.layouts[0]?.id,
          )
          setMode('master')
          setSel([])
        }
      },
    },
    {
      id: 'slide.transition',
      label: 'Transition…',
      aliases: ['transition', 'motion'],
      scope: 'global',
      menu: 'slide',
      group: 'motion',
      icon: Sparkles,
      toolbar: 32,
      requires: 'view',
      run: () => openPanel('motion'),
    },
    {
      id: 'slide.animations',
      label: 'Animations…',
      aliases: ['animate', 'animation', 'motion', 'build'],
      scope: 'global',
      menu: 'slide',
      group: 'motion',
      requires: 'view',
      context: ['canvas'],
      run: () => openPanel('motion'),
    },
    {
      id: 'slide.notes',
      label: 'Speaker notes',
      aliases: ['notes', 'speaker notes'],
      scope: 'global',
      menu: 'view',
      group: 'panes',
      requires: 'view',
      checked: () => notesShown,
      run: () => setNotesShown(!notesShown),
    },
    {
      id: 'slide.present',
      label: 'Present',
      aliases: ['present', 'slideshow', 'play'],
      shortcut: 'Mod+Enter',
      scope: 'global',
      menu: 'slide',
      group: 'present',
      icon: Play,
      requires: 'view',
      enabled: () => (session.caps.present ? true : 'Presenting is turned off for this file'),
      run: () => present({}),
    },
    // The shell's Present button looks for 'slides.present'; keep it as a hidden alias of 'slide.present'.
    {
      id: 'slides.present',
      label: 'Present',
      scope: 'global',
      requires: 'view',
      hidden: true,
      enabled: () => (session.caps.present ? true : 'Presenting is turned off for this file'),
      run: () => present({}),
    },
    {
      id: 'slide.presentFromStart',
      label: 'Present from beginning',
      aliases: ['present', 'slideshow'],
      shortcut: 'Mod+Shift+Enter',
      scope: 'global',
      menu: 'slide',
      group: 'present',
      requires: 'view',
      enabled: () => (session.caps.present ? true : 'Presenting is turned off for this file'),
      run: () => present({ fromStart: true }),
    },
    {
      id: 'slide.presenterView',
      label: 'Presenter view',
      aliases: ['present', 'speaker view', 'notes'],
      shortcut: 'Mod+Alt+Shift+Enter',
      scope: 'global',
      menu: 'slide',
      group: 'present',
      requires: 'view',
      enabled: () => (session.caps.present ? true : 'Presenting is turned off for this file'),
      run: () => present({ presenterWindow: true }),
    },
    {
      id: 'slide.rehearse',
      label: 'Rehearse timings',
      aliases: ['rehearse', 'practice', 'timer'],
      scope: 'global',
      menu: 'tools',
      group: 'present',
      requires: 'view',
      enabled: () => (session.caps.present ? true : 'Presenting is turned off for this file'),
      run: () => present({ fromStart: true, rehearse: true }),
    },
    {
      id: 'slide.clearTimings',
      label: 'Stop auto-advance',
      aliases: ['timings'],
      scope: 'global',
      menu: 'tools',
      group: 'present',
      requires: 'view',
      enabled: () => (autoAdvance ? true : 'No rehearsed timings in use'),
      run: () => {
        setAutoAdvance(null)
        if (savedTimings && !readOnly)
          session.apply({
            ops: file.slides
              .filter((sl) => sl.transition?.advance)
              .map((sl) => {
                const { advance: _drop, ...rest } = sl.transition!
                return set(['slides', sl.id, 'transition'], rest)
              }),
            label: 'Stop auto-advance',
          })
      },
    },
    {
      id: 'file.exportPng',
      label: 'Download slide as PNG',
      aliases: ['export', 'image', 'png'],
      scope: 'global',
      menu: 'file',
      group: 'export',
      requires: 'view',
      enabled: () => (session.caps.download ? true : 'Downloading is turned off for this file'),
      run: () => exportSlide('png'),
    },
    {
      id: 'file.exportSvg',
      label: 'Download slide as SVG',
      aliases: ['export', 'vector', 'svg'],
      scope: 'global',
      menu: 'file',
      group: 'export',
      requires: 'view',
      enabled: () => (session.caps.download ? true : 'Downloading is turned off for this file'),
      run: () => exportSlide('svg'),
    },
    {
      id: 'file.print',
      label: 'Print slides and handouts…',
      aliases: ['print', 'handouts', 'pdf'],
      shortcut: 'Mod+P',
      scope: 'global',
      menu: 'file',
      group: 'print',
      requires: 'view',
      enabled: () => (session.caps.download ? true : 'Printing is turned off for this file'),
      run: print,
    },
    {
      id: 'tools.overflow',
      label: 'Check text that doesn’t fit',
      aliases: ['overflow', 'check'],
      scope: 'global',
      menu: 'tools',
      group: 'check',
      icon: TriangleAlert,
      requires: 'view',
      enabled: () => (overflow.length ? true : 'All text fits'),
      run: () => {
        const i =
          overflow.find((x) => file.slides.findIndex((s) => s.id === x.slide) > activeIndex) ??
          overflow[0]
        if (i) goToSlide(i.slide, [i.object])
      },
    },
    {
      id: 'view.zoomIn',
      label: 'Zoom in',
      shortcut: 'Mod+Alt+=',
      scope: 'global',
      menu: 'view',
      group: 'zoom',
      requires: 'view',
      run: () => setZoom(stepZoom(effectiveZoom, 1)),
    },
    {
      id: 'view.zoomOut',
      label: 'Zoom out',
      shortcut: 'Mod+Alt+-',
      scope: 'global',
      menu: 'view',
      group: 'zoom',
      requires: 'view',
      run: () => setZoom(stepZoom(effectiveZoom, -1)),
    },
    {
      id: 'view.zoomFit',
      label: 'Zoom to fit',
      aliases: ['fit'],
      shortcut: 'Mod+Alt+0',
      scope: 'global',
      menu: 'view',
      group: 'zoom',
      requires: 'view',
      checked: () => zoom === 'fit',
      run: () => setZoom('fit'),
    },
    {
      id: 'view.zoom',
      label: 'Zoom',
      scope: 'global',
      control: 'select',
      toolbar: 40,
      requires: 'view',
      hidden: true,
      value: () => (zoom === 'fit' ? 'fit' : String(zoom)),
      options: () => [
        { value: 'fit', label: 'Fit' },
        ...[0.5, 0.75, 1, 1.5, 2].map((z) => ({ value: String(z), label: Math.round(z * 100) + '%' })),
      ],
      run: (v) => setZoom(v === 'fit' || !v ? 'fit' : Number(v)),
    },
    {
      id: 'view.comments',
      label: 'Comment on selection',
      aliases: ['comment'],
      scope: 'canvas',
      requires: 'comment',
      icon: MessageSquare,
      hidden: true,
      run: () => {
        openPanel('threads')
        requestComment()
      },
    },
  ]
  useCommands(commands)

  // Local shortcut routing for the stage and filmstrip (the shell routes the rest).
  const onKeys = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.defaultPrevented) return
    const match = findShortcut(registry.all(), e.nativeEvent, focusInfo(e.target))
    if (!match) return
    e.preventDefault()
    e.stopPropagation()
    void registry.run(match.command.id)
  }
  // Filmstrip keys. These slide commands declare no shortcut on purpose: the shell routes scoped
  // shortcuts even from text fields in side panels (also data-scope="panel"), where Backspace or
  // Mod+D must keep their text-editing meaning. Here the focus is on a slide thumbnail.
  const filmKeys: [test: (e: ReactKeyboardEvent<HTMLElement>) => boolean, id: string][] = [
    [(e) => !e.shiftKey && (e.key === 'Delete' || e.key === 'Backspace'), 'slide.delete'],
    [(e) => (e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'd', 'slide.duplicate'],
    [(e) => (e.metaKey || e.ctrlKey) && !e.shiftKey && e.key === 'ArrowUp', 'slide.moveUp'],
    [(e) => (e.metaKey || e.ctrlKey) && !e.shiftKey && e.key === 'ArrowDown', 'slide.moveDown'],
    [(e) => (e.metaKey || e.ctrlKey) && e.shiftKey && e.key === 'ArrowUp', 'slide.moveStart'],
    [(e) => (e.metaKey || e.ctrlKey) && e.shiftKey && e.key === 'ArrowDown', 'slide.moveEnd'],
  ]
  const onFilmKeys = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.defaultPrevented || e.altKey || e.nativeEvent.isComposing || isEditableEl(e.target as Element))
      return
    const hit = filmKeys.find(([test]) => test(e))
    if (!hit) return onKeys(e)
    e.preventDefault()
    e.stopPropagation()
    void registry.run(hit[1]).then(() =>
      // Keep keyboard focus on the (possibly new) active thumbnail.
      requestAnimationFrame(() =>
        rootRef.current
          ?.querySelector<HTMLElement>('.sl-film-item.is-active')
          ?.focus({ preventScroll: true }),
      ),
    )
  }

  /* ───────────── Panels and status ───────────── */
  usePanel({
    id: 'properties',
    title: 'Format options',
    icon: SlidersHorizontal,
    render: () =>
      layout ? (
        <MasterPanel
          file={file}
          layout={layout}
          selection={selection}
          readOnly={readOnly}
          commit={(ops, label, s) => commit(ops, label, { selection: s })}
        />
      ) : (
        <Inspector
          file={file}
          target={target}
          slides={slidesForSettings}
          scene={scene}
          selection={selection}
          readOnly={readOnly}
          commit={(ops, label, group) => commit(withDerived(file, target, ops, env), label, { group })}
          format={format}
          run={(id) => void registry.run(id)}
          onReplaceImage={(id) => chooseImage({ kind: 'image', replace: id })}
          onBackgroundImage={() => chooseImage({ kind: 'image', background: true })}
          cropping={cropping}
          onCrop={setCropping}
          natural={(item) => naturals[item]}
          overflow={overflow}
          onReveal={(i) => goToSlide(i.slide, [i.object])}
          layoutName={layoutOf(file, slide)?.name}
        />
      ),
  })
  usePanel({
    id: 'theme',
    title: 'Theme',
    icon: Palette,
    render: () => (
      <ThemePanel
        file={file}
        readOnly={readOnly}
        commit={(ops, label, group) => commit(ops, label, { group })}
      />
    ),
  })
  usePanel({
    id: 'layouts',
    title: 'Layouts',
    icon: LayoutTemplate,
    render: () => (
      <LayoutsPanel
        file={file}
        slides={slidesForSettings}
        env={env}
        readOnly={readOnly}
        commit={(ops, label) => commit(ops, label)}
        onNewSlide={(id) => newSlide(id)}
        onEditMaster={() => {
          setMasterId(
            slide.layout && file.layouts.some((l) => l.id === slide.layout)
              ? slide.layout
              : file.layouts[0]?.id,
          )
          setMode('master')
          setSel([])
        }}
      />
    ),
  })
  usePanel({
    id: 'motion',
    title: 'Motion',
    icon: Sparkles,
    render: () => (
      <div className="sl-panel">
        <TransitionSection
          file={file}
          slides={slidesForSettings}
          readOnly={readOnly}
          commit={(ops, label) => commit(ops, label)}
          onPreview={() => {
            setTransitionKey((k) => k + 1)
            setTransitionPreview(transitionStyle(slide.transition, reduce).className ? slide.id : null)
          }}
          reduce={reduce}
        />
        <AnimationsSection
          slide={slide}
          selection={selection}
          readOnly={readOnly || mode !== 'slides'}
          commit={(ops, label, group) => commit(ops, label, { group })}
          onPreview={() => setMotion('animations')}
        />
      </div>
    ),
  })

  const overflowHere = overflow.filter((i) => i.slide === slide.id).length
  useStatus(
    'slides',
    <span className="sl-status">
      <span>
        {mode === 'master'
          ? 'Editing layout · ' + (layout?.name ?? '')
          : `Slide ${activeIndex + 1} of ${file.slides.length}`}
      </span>
      {overflow.length > 0 && (
        <button
          type="button"
          className="flat small sl-status-warn"
          onClick={() => void registry.run('tools.overflow')}
          title="Text that doesn’t fit its box"
        >
          <TriangleAlert size={13} /> {overflow.length} overflow{overflow.length === 1 ? '' : 's'}
          {overflowHere ? ' · this slide' : ''}
        </button>
      )}
      {autoAdvance && <span>Auto-advance on</span>}
      <ZoomControl setting={zoom} effective={effectiveZoom} onChange={setZoom} />
      <span className="sr-only">{zoomLabel(zoom, effectiveZoom)}</span>
    </span>,
  )

  /* ───────────── Rendering ───────────── */
  const overlays = (s: Scene) => (
    <>
      {[...badges.objects.entries()].map(([id, b]) => {
        const o = s.objects.find((x) => x.id === id)
        if (!o) return null
        const r = boundsOf(boxOf(o))
        return (
          <button
            key={'c' + id}
            type="button"
            className={'sl-badge' + (b.active ? ' is-active' : '')}
            style={{
              left: r.x + r.w,
              top: r.y,
              transform: `translate(-50%, -50%) scale(${1 / effectiveZoom})`,
            }}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => {
              setSel([id])
              openPanel('threads')
            }}
            aria-label={`${b.count} comment${b.count === 1 ? '' : 's'} on ${o.placeholder ?? o.type}`}
          >
            <MessageSquare size={12} /> {b.count}
          </button>
        )
      })}
      {findHit?.object &&
        findHit.slide === slide.id &&
        mode === 'slides' &&
        (() => {
          const o = s.objects.find((x) => x.id === findHit.object)
          return o ? (
            <div
              className="sl-find-hit"
              style={{
                left: o.x,
                top: o.y,
                width: o.w,
                height: o.h,
                transform: o.rotation ? `rotate(${o.rotation}deg)` : undefined,
                borderWidth: 3 / effectiveZoom,
              }}
            />
          ) : null
        })()}
      {!editing &&
        s.objects
          .filter((o) => o.text?.overflow)
          .map((o) => (
            <span
              key={'w' + o.id}
              className="sl-overflow-badge"
              title="Text doesn’t fit this box"
              style={{
                left: o.x + o.w,
                top: o.y + o.h,
                transform: `translate(-50%, -50%) scale(${1 / effectiveZoom})`,
              }}
            >
              <TriangleAlert size={14} />
            </span>
          ))}
      {(session.live?.peers ?? [])
        .filter((p) => p.location?.slide === slide.id)
        .flatMap((p) => {
          const ids = ((p.selection as { objects?: string[] } | undefined)?.objects ?? []).filter((id) =>
            s.objects.some((o) => o.id === id),
          )
          return ids.map((id) => {
            const o = s.objects.find((x) => x.id === id)!
            return (
              <div
                key={p.client + id}
                className="sl-peer"
                style={{
                  left: o.x,
                  top: o.y,
                  width: o.w,
                  height: o.h,
                  borderColor: p.color,
                  borderWidth: 2 / effectiveZoom,
                  transform: o.rotation ? `rotate(${o.rotation}deg)` : undefined,
                }}
              >
                <span style={{ background: p.color, transform: `scale(${1 / effectiveZoom})` }}>
                  {p.name}
                </span>
              </div>
            )
          })
        })}
    </>
  )

  const slideBadge = badges.slides.get(slide.id)
  const tr =
    transitionPreview === slide.id
      ? transitionStyle(slide.transition, reduce)
      : { className: '', style: {} }

  return (
    <div className="sl-editor" ref={rootRef} data-mode={mode} data-readonly={readOnly || undefined}>
      {mode === 'master' && layout ? (
        <MasterRail
          file={file}
          env={env}
          active={layout.id}
          onSelect={(id) => {
            setMasterId(id)
            setSel([])
          }}
          onDone={() => setMode('slides')}
        />
      ) : (
        <Filmstrip
          file={file}
          env={env}
          active={slide.id}
          selected={slideSel.includes(slide.id) ? slideSel : [slide.id]}
          onSelect={(ids, a) => {
            setSlideSel(ids)
            if (a !== slide.id) {
              setActiveId(a)
              setSel([])
              setEditingState(null)
              setCropping(null)
            }
          }}
          onMove={moveSlidesTo}
          onNewSlide={() => newSlide()}
          readOnly={readOnly}
          badges={badges.slides}
          peers={session.live?.peers}
          onKeyDown={onFilmKeys}
          focusKey={filmFocus}
        />
      )}
      <div className="sl-main">
        <div className="sl-viewport" ref={viewportRef}>
          <div
            className={'sl-stage-wrap ' + tr.className}
            style={tr.style}
            key={'tr' + transitionKey}
            onAnimationEnd={(e) => {
              if (e.target === e.currentTarget) setTransitionPreview(null)
            }}
          >
            <Canvas
              file={file}
              target={target}
              env={env}
              zoom={effectiveZoom}
              selection={selection}
              onSelect={(ids) => {
                setSel(ids)
                if (cropping && !ids.includes(cropping)) setCropping(null)
              }}
              editing={editing}
              caret={caret}
              onEdit={(id, at) => {
                if (!id) inline.current?.flush()
                setEditing(id, at)
              }}
              cropping={cropping}
              onCrop={setCropping}
              readOnly={readOnly}
              snapping={snapping}
              commit={(ops, label, s) => commit(ops, label, { selection: s })}
              onTextChange={(id, paragraphs) =>
                commit(
                  withDerived(file, target, setParagraphs(target, id, paragraphs), env),
                  'Edit text',
                  { group: 'text:' + id },
                )
              }
              onTableChange={(id, rows) => {
                const o = target.objects.find((x) => x.id === id)
                if (o?.table)
                  commit(setProps(target, id, { table: { ...o.table, rows } }), 'Edit table', {
                    group: 'table:' + id,
                  })
              }}
              inlineRef={inline}
              onPlaceholder={(o) => {
                setSel([o.id])
                if (readOnly) return
                if (o.placeholder === 'image') chooseImage({ kind: 'image', placeholder: o.id })
                else
                  notify('Copy a chart in Sheets, then paste it here, or use Insert › Chart.', {
                    label: 'Insert chart',
                    run: () => void registry.run('insert.chart'),
                  })
              }}
              onImage={rememberNatural}
              onKeyDown={onKeys}
              overlays={overlays}
              label={
                mode === 'master'
                  ? 'Layout ' + (layout?.name ?? '')
                  : `Slide ${activeIndex + 1} of ${file.slides.length}${slideTitle(slide) ? ': ' + slideTitle(slide) : ''}`
              }
              notify={notify}
            />
            {slideBadge && mode === 'slides' && (
              <button
                type="button"
                className={'sl-slide-badge' + (slideBadge.active ? ' is-active' : '')}
                onClick={() => openPanel('threads')}
                aria-label={`${slideBadge.count} comments on this slide`}
              >
                <MessageSquare size={13} /> {slideBadge.count}
              </button>
            )}
            {motion === 'animations' && mode === 'slides' && (
              <MotionPreview
                file={file}
                slide={slide}
                env={env}
                scale={effectiveZoom}
                reduce={reduce}
                onDone={() => setMotion(null)}
              />
            )}
          </div>
        </div>
        {mode === 'slides' && notesShown && (
          <Notes
            value={slide.notes}
            readOnly={readOnly}
            height={notesH}
            onResize={setNotesH}
            slideNumber={activeIndex + 1}
            onChange={(text) =>
              commit([set(['slides', slide.id, 'notes'], text)], 'Edit notes', {
                group: 'notes:' + slide.id,
              })
            }
          />
        )}
      </div>

      {dialog?.kind === 'image' && (
        <ImagePicker
          items={items}
          title={
            dialog.replace
              ? 'Replace image'
              : dialog.background
                ? 'Background image'
                : 'Insert image from Drive'
          }
          onPick={(item) => {
            const d = dialog
            setDialog(null)
            void applyImage(d, item)
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'table' && (
        <TablePicker
          onClose={() => setDialog(null)}
          onInsert={(r, c) => {
            setDialog(null)
            insert([makeTable(r, c, file.size)], 'Insert table')
          }}
        />
      )}
      {dialog?.kind === 'print' && (
        <PrintDialog
          onClose={() => setDialog(null)}
          onPrint={(o) => {
            setDialog(null)
            setPrinting(o)
          }}
        />
      )}
      {dialog?.kind === 'overflow' && (
        <Dialog title="Some text doesn’t fit" onClose={() => setDialog(null)}>
          <p>Text in these boxes runs past their edges and may be cut off or overlap other content:</p>
          <ul className="sl-issues">
            {dialog.issues.slice(0, 12).map((i) => (
              <li key={i.slide + i.object}>{i.label}</li>
            ))}
          </ul>
          <div className="sl-dialog-actions">
            <button
              type="button"
              onClick={() => {
                const first = dialog.issues[0]
                setDialog(null)
                goToSlide(first.slide, [first.object])
              }}
            >
              Review
            </button>
            <button
              type="button"
              className="primary"
              onClick={() => {
                const then = dialog.then
                setDialog(null)
                then()
              }}
            >
              {dialog.action} anyway
            </button>
          </div>
        </Dialog>
      )}
      {printing && (
        <PrintPages file={file} env={env} options={printing} onDone={() => setPrinting(null)} />
      )}
      {presenting && (
        <Presentation
          file={file}
          env={env}
          start={presenting.start}
          presenterWindow={presenting.presenterWindow}
          rehearse={presenting.rehearse}
          autoAdvance={presenting.rehearse ? undefined : (autoAdvance ?? undefined)}
          title={host.item.name}
          notify={notify}
          onExit={(r) => {
            endPresentation(r)
            setFilmFocus((n) => n)
          }}
        />
      )}
      <div className="sr-only" aria-live="polite">
        {announce}
      </div>
    </div>
  )
}

export type { Slide }
