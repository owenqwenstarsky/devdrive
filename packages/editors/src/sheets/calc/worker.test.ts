import { expect, test } from 'vitest'
import {
  createCalcClient,
  installCalcWorker,
  type CalcRequest,
  type CalcResponse,
  type WorkerLike,
  type WorkerScope,
} from './worker'
import { setCell, sheetFrom } from './testkit'
import { CalcError } from './values'

/** An in-memory worker pair: messages are delivered asynchronously, optionally out of order. */
function fakeWorker(opts: { reverse?: boolean } = {}) {
  const scope: WorkerScope = { onmessage: null, postMessage: () => {} }
  const queue: CalcRequest[] = []
  let flushing = false
  const worker: WorkerLike & { terminated: boolean } = {
    onmessage: null,
    onerror: null,
    terminated: false,
    postMessage(msg) {
      queue.push(structuredClone(msg))
      if (!flushing) {
        flushing = true
        setTimeout(() => {
          flushing = false
          const batch = queue.splice(0)
          if (opts.reverse) batch.reverse()
          for (const m of batch) scope.onmessage?.({ data: m })
        }, 0)
      }
    },
    terminate() {
      this.terminated = true
    },
  }
  scope.postMessage = (res: CalcResponse) => worker.onmessage?.({ data: structuredClone(res) })
  installCalcWorker(scope)
  return worker
}

test('in-thread fallback is the default and computes values', async () => {
  const client = createCalcClient()
  expect(client.mode).toBe('inline')
  const file = sheetFrom({ S: { A1: '2', B1: '=A1*21', C1: '=1/0', D1: '=SEQUENCE(2)' } })
  const snap = await client.recalc(file)
  const values = snap!.values.get('t0')!
  expect(values.get('t0r0:t0c1')).toBe(42)
  expect(values.get('t0r0:t0c2')).toBeInstanceOf(CalcError)
  expect(values.get('t0r1:t0c3')).toBe(2)
})

test('inline: a newer request discards the older result', async () => {
  const client = createCalcClient()
  const f1 = sheetFrom({ S: { A1: '1', B1: '=A1+1' } })
  const p1 = client.recalc(f1)
  const p2 = client.recalc(setCell(f1, 'S', 'A1', '5'))
  expect(await p1).toBeNull()
  expect((await p2)!.values.get('t0')!.get('t0r0:t0c1')).toBe(6)
  expect(client.generation).toBe(2)
})

test('worker: stale generations are discarded even when results arrive out of order', async () => {
  const worker = fakeWorker({ reverse: true })
  const client = createCalcClient({ worker: () => worker })
  expect(client.mode).toBe('worker')
  const f1 = sheetFrom({ S: { A1: '1', B1: '=A1*10' } })
  const p1 = client.recalc(f1)
  const p2 = client.recalc(setCell(f1, 'S', 'A1', '3'))
  const [r1, r2] = await Promise.all([p1, p2])
  expect(r1).toBeNull()
  expect(r2!.generation).toBe(2)
  expect(r2!.values.get('t0')!.get('t0r0:t0c1')).toBe(30)
  client.dispose()
  expect(worker.terminated).toBe(true)
})

test('worker errors fall back to in-thread evaluation', async () => {
  const worker = fakeWorker()
  const client = createCalcClient({ worker: () => worker })
  worker.onerror?.(new Error('boom'))
  expect(client.mode).toBe('inline')
  const snap = await client.recalc(sheetFrom({ S: { A1: '=2+2' } }))
  expect(snap!.values.get('t0')!.get('t0r0:t0c0')).toBe(4)
})

test('a throwing worker factory falls back to in-thread evaluation', () => {
  const client = createCalcClient({
    worker: () => {
      throw new Error('Worker URLs are not supported')
    },
  })
  expect(client.mode).toBe('inline')
})
