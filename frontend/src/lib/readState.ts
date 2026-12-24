export const READ_CARDS_STORAGE_KEY = 'briefing-read-cards-v1'
export const MAX_STORED_BRIEFINGS = 100

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

interface StoredBriefingEntry {
  cards: number[]
  updatedAt: number
}

type StoredReadMap = Record<string, StoredBriefingEntry>

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage
    }
  } catch {
    // Ignore storage access errors in restricted contexts
  }
  return null
}

function readMap(storage: StorageLike | null): StoredReadMap {
  if (!storage) return {}
  try {
    const raw = storage.getItem(READ_CARDS_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {}
    }
    const clean: StoredReadMap = {}
    for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (!val || typeof val !== 'object' || Array.isArray(val)) continue
      const entry = val as { cards?: unknown; updatedAt?: unknown }
      if (!Array.isArray(entry.cards)) continue
      const validCards = Array.from(
        new Set(
          entry.cards.filter(
            (n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0,
          ),
        ),
      ).sort((a, b) => a - b)
      if (validCards.length === 0) continue
      clean[key] = {
        cards: validCards,
        updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : 0,
      }
    }
    return clean
  } catch {
    return {}
  }
}

function writeMap(
  map: StoredReadMap,
  storage: StorageLike | null,
  maxEntries: number = MAX_STORED_BRIEFINGS,
): void {
  if (!storage) return
  const entries = Object.entries(map)
  let trimmed = map
  if (entries.length > maxEntries) {
    entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt)
    trimmed = Object.fromEntries(entries.slice(0, maxEntries))
  }
  try {
    storage.setItem(READ_CARDS_STORAGE_KEY, JSON.stringify(trimmed))
  } catch {
    // Ignore quota or storage write errors
  }
}

export function getReadCardIndices(
  briefingId: number,
  storage: StorageLike | null = getDefaultStorage(),
): Set<number> {
  const map = readMap(storage)
  const entry = map[String(briefingId)]
  return new Set(entry ? entry.cards : [])
}

export function toggleReadCard(
  briefingId: number,
  cardIndex: number,
  options?: {
    storage?: StorageLike | null
    now?: number
    maxEntries?: number
  },
): Set<number> {
  const storage = options?.storage !== undefined ? options.storage : getDefaultStorage()
  const now = options?.now ?? Date.now()
  const maxEntries = options?.maxEntries ?? MAX_STORED_BRIEFINGS

  const map = readMap(storage)
  const key = String(briefingId)
  const current = new Set(map[key]?.cards ?? [])

  if (current.has(cardIndex)) {
    current.delete(cardIndex)
  } else if (Number.isInteger(cardIndex) && cardIndex >= 0) {
    current.add(cardIndex)
  }

  if (current.size === 0) {
    delete map[key]
  } else {
    map[key] = {
      cards: Array.from(current).sort((a, b) => a - b),
      updatedAt: now,
    }
  }

  writeMap(map, storage, maxEntries)
  return current
}

export function clearReadCards(
  briefingId: number,
  storage: StorageLike | null = getDefaultStorage(),
): void {
  const map = readMap(storage)
  const key = String(briefingId)
  if (!(key in map)) return
  delete map[key]
  writeMap(map, storage)
}
