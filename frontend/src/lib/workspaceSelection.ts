import type {
  BriefingCard,
  BriefingRead,
  SseCardEvent,
  ThemeDetailRead,
  ThemeRead,
  TopicRead,
} from '../types/api'

export type WorkspaceSelection =
  | { kind: 'theme'; id: number }
  | { kind: 'topic'; id: number }

export interface AdjacentThemeSummary {
  id: number
  name: string
}

export interface AdjacentThemes {
  prev: AdjacentThemeSummary | null
  next: AdjacentThemeSummary | null
  index: number
  total: number
}

export function getAdjacentThemes(
  themes: readonly Pick<ThemeRead, 'id' | 'name'>[],
  currentThemeId: number,
): AdjacentThemes {
  const index = themes.findIndex((theme) => theme.id === currentThemeId)
  if (index === -1) {
    return { prev: null, next: null, index: -1, total: themes.length }
  }
  const prevTheme = index > 0 ? themes[index - 1] : null
  const nextTheme = index < themes.length - 1 ? themes[index + 1] : null
  return {
    prev: prevTheme ? { id: prevTheme.id, name: prevTheme.name } : null,
    next: nextTheme ? { id: nextTheme.id, name: nextTheme.name } : null,
    index,
    total: themes.length,
  }
}

export const ACTIVE_SELECTION_STORAGE_KEY = 'briefing-active-selection'
export const ACTIVE_TOPIC_STORAGE_KEY = 'briefing-active-topic-id'

export function isSameSelection(
  a: WorkspaceSelection | null,
  b: WorkspaceSelection | null,
): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.kind === b.kind && a.id === b.id
}

export function selectionExists(
  selection: WorkspaceSelection | null | undefined,
  themes: readonly ThemeRead[],
  topics: readonly TopicRead[],
): boolean {
  if (!selection) return false
  if (selection.kind === 'theme') {
    return themes.some((theme) => theme.id === selection.id)
  }
  return topics.some((topic) => topic.id === selection.id)
}

export function getStandaloneTopics(topics: readonly TopicRead[]): TopicRead[] {
  return topics.filter((topic) => topic.theme_id === null)
}

/**
 * Return every topic in the exact visual order displayed in the sidebar:
 * each theme's subtopics in order, followed by standalone topics.
 */
export function getAllOrderedTopics(
  themes: readonly ThemeRead[],
  topics: readonly TopicRead[],
): TopicRead[] {
  const ordered: TopicRead[] = []
  const seen = new Set<number>()
  for (const theme of themes) {
    for (const topic of theme.topics) {
      if (!seen.has(topic.id)) {
        seen.add(topic.id)
        ordered.push(topic)
      }
    }
  }
  for (const topic of topics) {
    if (!seen.has(topic.id)) {
      seen.add(topic.id)
      ordered.push(topic)
    }
  }
  return ordered
}

export function resolveWorkspaceSelection(
  themes: readonly ThemeRead[],
  topics: readonly TopicRead[],
  options: {
    preferred?: WorkspaceSelection | null
    current?: WorkspaceSelection | null
    saved?: WorkspaceSelection | null
  } = {},
): WorkspaceSelection | null {
  const pick = (): WorkspaceSelection | null => {
    const candidates = [options.preferred, options.current, options.saved]
    for (const candidate of candidates) {
      if (candidate && selectionExists(candidate, themes, topics)) {
        return candidate
      }
    }
    if (themes.length > 0) {
      return { kind: 'theme', id: themes[0].id }
    }
    if (topics.length > 0) {
      return { kind: 'topic', id: topics[0].id }
    }
    return null
  }
  const resolved = pick()
  if (options.current && isSameSelection(options.current, resolved)) {
    return options.current
  }
  return resolved
}

export function moveItemByDirection<T>(
  items: readonly T[],
  index: number,
  direction: 'up' | 'down',
): T[] | null {
  const targetIndex = direction === 'up' ? index - 1 : index + 1
  if (index < 0 || index >= items.length || targetIndex < 0 || targetIndex >= items.length) {
    return null
  }
  const next = [...items]
  const [moved] = next.splice(index, 1)
  next.splice(targetIndex, 0, moved)
  return next
}

export type VerticalDropZone = 'before' | 'inside' | 'after'

export function resolveVerticalDropZone(
  offsetY: number,
  height: number,
  allowInside: boolean,
): VerticalDropZone {
  if (height <= 0) {
    return allowInside ? 'inside' : 'after'
  }
  const ratio = Math.max(0, Math.min(1, offsetY / height))
  if (allowInside) {
    if (ratio < 0.25) return 'before'
    if (ratio > 0.75) return 'after'
    return 'inside'
  }
  return ratio < 0.5 ? 'before' : 'after'
}

export function reorderItemsByDrop<T extends { id: number }>(
  items: readonly T[],
  draggedId: number,
  targetId: number,
  placement: 'before' | 'after',
): T[] | null {
  if (draggedId === targetId) return null
  const dragged = items.find((item) => item.id === draggedId)
  if (!dragged) return null
  if (!items.some((item) => item.id === targetId)) return null

  const withoutDragged = items.filter((item) => item.id !== draggedId)
  const targetIdx = withoutDragged.findIndex((item) => item.id === targetId)
  if (targetIdx < 0) return null

  const insertAt = placement === 'before' ? targetIdx : targetIdx + 1
  const next = [...withoutDragged]
  next.splice(insertAt, 0, dragged)

  if (next.every((item, idx) => item.id === items[idx]?.id)) {
    return null
  }
  return next
}

export type TopicDropPositionTarget =
  | { kind: 'end' }
  | { kind: 'item'; targetTopicId: number; placement: 'before' | 'after' }

/**
 * Compute the 0-based target index expected by `PUT /api/topics/{id}/move`
 * (index in the target group after removing `draggedTopicId`).
 * Returns `null` when the drop would leave the group order unchanged.
 */
export function computeTopicMovePosition(
  targetGroupTopics: readonly { id: number }[],
  draggedTopicId: number,
  dropTarget: TopicDropPositionTarget,
): number | null {
  const originalIdx = targetGroupTopics.findIndex((item) => item.id === draggedTopicId)
  const withoutDragged = targetGroupTopics.filter((item) => item.id !== draggedTopicId)

  let insertAt: number
  if (dropTarget.kind === 'end') {
    insertAt = withoutDragged.length
  } else {
    if (dropTarget.targetTopicId === draggedTopicId) return null
    const targetIdx = withoutDragged.findIndex((item) => item.id === dropTarget.targetTopicId)
    if (targetIdx < 0) return null
    insertAt = dropTarget.placement === 'before' ? targetIdx : targetIdx + 1
  }

  if (originalIdx >= 0 && insertAt === originalIdx) {
    return null
  }
  return insertAt
}

export function loadSavedSelection(): WorkspaceSelection | null {
  try {
    const raw = window.localStorage.getItem(ACTIVE_SELECTION_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<WorkspaceSelection>
      if (
        (parsed.kind === 'theme' || parsed.kind === 'topic') &&
        typeof parsed.id === 'number' &&
        Number.isInteger(parsed.id) &&
        parsed.id > 0
      ) {
        return { kind: parsed.kind, id: parsed.id }
      }
    }
    const legacyTopicId = window.localStorage.getItem(ACTIVE_TOPIC_STORAGE_KEY)
    if (legacyTopicId) {
      const parsedId = Number(legacyTopicId)
      if (Number.isInteger(parsedId) && parsedId > 0) {
        return { kind: 'topic', id: parsedId }
      }
    }
  } catch {
    // Ignore storage access errors
  }
  return null
}

export function patchThemeDetailBriefing(
  detail: ThemeDetailRead,
  topicId: number,
  briefing: BriefingRead,
): ThemeDetailRead {
  let matched = false
  const sections = detail.sections.map((section) => {
    if (section.topic.id !== topicId) return section
    matched = true
    return { ...section, briefing }
  })
  if (!matched) return detail
  const totalReadingTime = sections.reduce(
    (sum, section) => sum + (section.briefing?.reading_time_min ?? 0),
    0,
  )
  return {
    ...detail,
    sections,
    total_reading_time_min: totalReadingTime,
  }
}

export function applyLiveBriefingsToThemeDetail(
  detail: ThemeDetailRead,
  liveBriefings: ReadonlyMap<number, BriefingRead>,
): ThemeDetailRead {
  if (liveBriefings.size === 0) return detail
  let next = detail
  for (const section of detail.sections) {
    const live = liveBriefings.get(section.topic.id)
    if (live && live.id > (section.briefing?.id ?? 0)) {
      next = patchThemeDetailBriefing(next, section.topic.id, live)
    }
  }
  return next
}

export function upsertStreamingCard(
  prev: readonly BriefingCard[],
  payload: SseCardEvent,
): BriefingCard[] {
  const next = [...prev]
  next[payload.index] = payload.card
  return next.filter(Boolean)
}

export function saveSelection(selection: WorkspaceSelection | null): void {
  try {
    if (selection) {
      window.localStorage.setItem(ACTIVE_SELECTION_STORAGE_KEY, JSON.stringify(selection))
      if (selection.kind === 'topic') {
        window.localStorage.setItem(ACTIVE_TOPIC_STORAGE_KEY, String(selection.id))
      } else {
        window.localStorage.removeItem(ACTIVE_TOPIC_STORAGE_KEY)
      }
    } else {
      window.localStorage.removeItem(ACTIVE_SELECTION_STORAGE_KEY)
      window.localStorage.removeItem(ACTIVE_TOPIC_STORAGE_KEY)
    }
  } catch {
    // Ignore storage access errors
  }
}
