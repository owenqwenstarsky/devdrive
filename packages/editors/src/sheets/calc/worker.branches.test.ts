import { expect, test, vi } from 'vitest'
import type { SheetFile } from '../../model/v2'
import {
  createCalcClient,
  fromWire,
  handleRequest,
  installCalcWorker,
  toWire,
  type CalcResponse,
  type WorkerLike,
  type WorkerScope,
} from './worker'
import { sheetFrom } from './testkit'
import { CalcError, err } from './values'

/** A file whose tabs cannot be read, so building an engine throws `thrown`. */
const brokenFile = (thrown: unknown) =>
  ({
    version: 2,
    kind: 'sheet',
    styles: [],
    get tabs(): never {
      throw thrown
    },
  }) as unknown as SheetFile

test('wire format round-trips errors and plain values', () => {
  expect(toWire(err('#REF!', 'gone'))).toEqual({ e: '#REF!', d: 'gone' })
  const back = fromWire({ e: '#N/A' })
  expect(back).toBeInstanceOf(CalcError)
  expect((back as CalcError).code).toBe('#N/A')
  for (const v of [1, 'x', true, null]) expect(fromWire(toWire(v))).toBe(v)
})

test('handleRequest reports engine failures as error responses', () => {
  expect(
    handleRequest({}, { type: 'recalc', generation: 3, file: brokenFile(new Error('bad file')) }),
  ).toEqual({ type: 'error', generation: 3, message: 'bad file' })
  expect(handleRequest({}, { type: 'recalc', generation: 4, file: brokenFile('plain') })).toEqual({
    type: 'error',
    generation: 4,
    message: 'plain',
  })
})

test('the worker handler ignores messages that are not recalc requests', () => {
  const scope: WorkerScope = { onmessage: null, postMessage: vi.fn() }
  installCalcWorker(scope)
  scope.onmessage!({ data: { type: 'ping' } as never })
  scope.onmessage!({ data: undefined as never })
  expect(scope.postMessage).not.toHaveBeenCalled()
  scope.onmessage!({ data: { type: 'recalc', generation: 1, file: sheetFrom({ S: { A1: '=1+1' } }) } })
  expect(scope.postMessage).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'result', generation: 1 }),
  )
})

test('inline evaluation resolves null when the engine fails', async () => {
  const client = createCalcClient()
  expect(client.mode).toBe('inline')
  expect(await client.recalc(brokenFile(new Error('x')))).toBeNull()
})

/** A worker whose replies the test sends by hand. */
function manualWorker() {
  const posted: number[] = []
  const w: WorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage: (m) => void posted.push(m.generation),
    terminate: vi.fn(),
  }
  const reply = (res: CalcResponse) => w.onmessage!({ data: res })
  return { w, posted, reply }
}

test('worker error responses and unknown generations resolve as null or are ignored', async () => {
  const { w, reply } = manualWorker()
  const client = createCalcClient({ worker: () => w })
  expect(client.mode).toBe('worker')
  const p = client.recalc(sheetFrom({ S: {} }))
  // A reply for a generation nobody is waiting for is ignored.
  reply({ type: 'result', generation: 99, values: {}, ms: 0 })
  reply({ type: 'error', generation: 1, message: 'boom' })
  expect(await p).toBeNull()
})

test('worker results become snapshots; dispose terminates and settles pending requests', async () => {
  const { w, reply } = manualWorker()
  const client = createCalcClient({ worker: () => w })
  const first = client.recalc(sheetFrom({ S: {} }))
  reply({ type: 'result', generation: 1, values: { t0: { 'r:c': { e: '#DIV/0!' }, 'r:d': 2 } }, ms: 5 })
  const snap = await first
  expect(snap?.generation).toBe(1)
  expect(snap?.ms).toBe(5)
  expect((snap?.values.get('t0')?.get('r:c') as CalcError).code).toBe('#DIV/0!')
  expect(snap?.values.get('t0')?.get('r:d')).toBe(2)
  const second = client.recalc(sheetFrom({ S: {} }))
  client.dispose()
  expect(w.terminate).toHaveBeenCalled()
  expect(await second).toBeNull()
  expect(client.mode).toBe('inline')
  expect(client.generation).toBe(2)
})
