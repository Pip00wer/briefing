import { describe, expect, it } from 'vitest'
import {
  READ_CARDS_STORAGE_KEY,
  clearReadCards,
  getReadCardIndices,
  toggleReadCard,
  type StorageLike,
} from '../readState'

function createMemoryStorage(): StorageLike {
  const store = new Map<string, string>()
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value)
    },
  }
}

describe('readState', () => {
  it('toggles card indices on and off and persists across reads', () => {
    const storage = createMemoryStorage()

    expect(Array.from(getReadCardIndices(42, storage))).toEqual([])

    const afterAdd = toggleReadCard(42, 0, { storage, now: 1000 })
    expect(Array.from(afterAdd)).toEqual([0])

    toggleReadCard(42, 2, { storage, now: 1001 })
    expect(Array.from(getReadCardIndices(42, storage))).toEqual([0, 2])

    const afterRemove = toggleReadCard(42, 0, { storage, now: 1002 })
    expect(Array.from(afterRemove)).toEqual([2])
    expect(Array.from(getReadCardIndices(42, storage))).toEqual([2])
  })

  it('prunes oldest briefings when exceeding maxEntries', () => {
    const storage = createMemoryStorage()

    toggleReadCard(1, 0, { storage, now: 10, maxEntries: 2 })
    toggleReadCard(2, 0, { storage, now: 20, maxEntries: 2 })
    toggleReadCard(3, 0, { storage, now: 30, maxEntries: 2 })

    expect(Array.from(getReadCardIndices(1, storage))).toEqual([])
    expect(Array.from(getReadCardIndices(2, storage))).toEqual([0])
    expect(Array.from(getReadCardIndices(3, storage))).toEqual([0])
  })

  it('clears all read cards for a specific briefing without affecting others', () => {
    const storage = createMemoryStorage()

    toggleReadCard(10, 1, { storage, now: 100 })
    toggleReadCard(20, 3, { storage, now: 200 })

    clearReadCards(10, storage)

    expect(Array.from(getReadCardIndices(10, storage))).toEqual([])
    expect(Array.from(getReadCardIndices(20, storage))).toEqual([3])
  })

  it('gracefully recovers from corrupted JSON in storage', () => {
    const storage = createMemoryStorage()
    storage.setItem(READ_CARDS_STORAGE_KEY, '{not valid json')

    expect(Array.from(getReadCardIndices(7, storage))).toEqual([])
    toggleReadCard(7, 1, { storage, now: 500 })
    expect(Array.from(getReadCardIndices(7, storage))).toEqual([1])
  })
})
