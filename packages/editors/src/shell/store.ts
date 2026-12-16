// Tiny external store. Shell regions that editors write to on every render (status, find adapter,
// anchors, notices) live here so updates re-render only the region, never the editor itself.
import { useSyncExternalStore } from 'react'

export type Store<T> = {
  get: () => T
  set: (next: T | ((prev: T) => T)) => void
  subscribe: (listener: () => void) => () => void
}

export function createStore<T>(initial: T): Store<T> {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    get: () => value,
    set: (next) => {
      const v = typeof next === 'function' ? (next as (prev: T) => T)(value) : next
      if (Object.is(v, value)) return
      value = v
      for (const l of [...listeners]) l()
    },
    subscribe: (l) => {
      listeners.add(l)
      return () => void listeners.delete(l)
    },
  }
}

export const useStore = <T>(store: Store<T>) =>
  useSyncExternalStore(store.subscribe, store.get, store.get)
