import { describe, expect, it } from 'vitest'
import {
  applyLiveBriefingsToThemeDetail,
  computeTopicMovePosition,
  getAdjacentThemes,
  getAllOrderedTopics,
  getStandaloneTopics,
  moveItemByDirection,
  patchThemeDetailBriefing,
  reorderItemsByDrop,
  resolveVerticalDropZone,
  resolveWorkspaceSelection,
  upsertStreamingCard,
  type WorkspaceSelection,
} from '../workspaceSelection'
import type { BriefingCard, BriefingRead, ThemeDetailRead, ThemeRead, TopicRead } from '../../types/api'

function makeTopic(
  id: number,
  name: string,
  themeId: number | null = null,
  position = 0,
): TopicRead {
  return {
    id,
    name,
    slug: name.toLowerCase(),
    is_public: false,
    source_count: 1,
    created_at: '2026-12-22T10:00:00Z',
    theme_id: themeId,
    position,
    max_cards: themeId === null ? 5 : 3,
  }
}

function makeTheme(id: number, name: string, topics: TopicRead[], position = 0): ThemeRead {
  return {
    id,
    name,
    slug: name.toLowerCase(),
    is_public: false,
    position,
    created_at: '2026-12-22T10:00:00Z',
    topic_count: topics.length,
    topics,
  }
}

describe('workspaceSelection helpers', () => {
  it('moves items up or down and returns null at boundaries', () => {
    expect(moveItemByDirection(['a', 'b', 'c'], 0, 'up')).toBeNull()
    expect(moveItemByDirection(['a', 'b', 'c'], 2, 'down')).toBeNull()
    expect(moveItemByDirection(['a', 'b', 'c'], 1, 'up')).toEqual(['b', 'a', 'c'])
    expect(moveItemByDirection(['a', 'b', 'c'], 1, 'down')).toEqual(['a', 'c', 'b'])
  })

  it('orders all topics matching sidebar visual hierarchy and isolates standalone topics', () => {
    const sub1 = makeTopic(11, 'Nationale', 1, 0)
    const sub2 = makeTopic(12, 'Internationale', 1, 1)
    const solo = makeTopic(20, 'Python', null, 0)
    const theme = makeTheme(1, 'Politique', [sub1, sub2], 0)

    expect(getStandaloneTopics([solo, sub1, sub2]).map((t) => t.id)).toEqual([20])
    expect(getAllOrderedTopics([theme], [solo, sub2, sub1]).map((t) => t.id)).toEqual([
      11, 12, 20,
    ])
  })

  it('resolves selection in priority order: preferred -> current -> saved -> first theme -> first topic', () => {
    const sub = makeTopic(11, 'Nationale', 1)
    const solo = makeTopic(20, 'Python', null)
    const theme = makeTheme(1, 'Politique', [sub])

    expect(
      resolveWorkspaceSelection([theme], [sub, solo], {
        preferred: { kind: 'topic', id: 20 },
        current: { kind: 'theme', id: 1 },
      }),
    ).toEqual({ kind: 'topic', id: 20 })

    expect(
      resolveWorkspaceSelection([theme], [sub, solo], {
        preferred: { kind: 'theme', id: 999 },
        current: { kind: 'topic', id: 11 },
      }),
    ).toEqual({ kind: 'topic', id: 11 })

    expect(
      resolveWorkspaceSelection([theme], [sub, solo], {
        saved: { kind: 'theme', id: 1 },
      }),
    ).toEqual({ kind: 'theme', id: 1 })

    expect(resolveWorkspaceSelection([theme], [sub, solo])).toEqual({ kind: 'theme', id: 1 })
    expect(resolveWorkspaceSelection([], [solo])).toEqual({ kind: 'topic', id: 20 })
    expect(resolveWorkspaceSelection([], [])).toBeNull()
  })

  it('patches a single section briefing in ThemeDetailRead and recomputes total reading time', () => {
    const sub1 = { ...makeTopic(11, 'Nationale', 1, 0), sources: [] }
    const sub2 = { ...makeTopic(12, 'Internationale', 1, 1), sources: [] }
    const existingBriefing: BriefingRead = {
      id: 1,
      topic_id: 11,
      overview: 'Ancien',
      reading_time_min: 2,
      cards: [],
      created_at: '2026-12-22T08:00:00Z',
    }
    const detail: ThemeDetailRead = {
      id: 1,
      name: 'Politique',
      slug: 'politique',
      is_public: false,
      position: 0,
      created_at: '2026-12-22T07:00:00Z',
      sections: [
        { topic: sub1, briefing: existingBriefing },
        { topic: sub2, briefing: null },
      ],
      total_reading_time_min: 2,
    }

    const freshBriefing: BriefingRead = {
      id: 2,
      topic_id: 12,
      overview: 'Monde',
      reading_time_min: 3,
      cards: [],
      created_at: '2026-12-22T12:00:00Z',
    }

    const updated = patchThemeDetailBriefing(detail, 12, freshBriefing)
    expect(updated.total_reading_time_min).toBe(5)
    expect(updated.sections[1].briefing).toEqual(freshBriefing)
    expect(updated.sections[0].briefing).toEqual(existingBriefing)

    // Unrelated topic returns same reference unchanged
    expect(patchThemeDetailBriefing(detail, 999, freshBriefing)).toBe(detail)

    // Preserves newer live SSE briefings if a stale GET /api/themes/{id} resolves later
    const liveMap = new Map<number, BriefingRead>([[12, freshBriefing]])
    const reconciled = applyLiveBriefingsToThemeDetail(detail, liveMap)
    expect(reconciled.sections[1].briefing).toEqual(freshBriefing)
    expect(reconciled.total_reading_time_min).toBe(5)
    // Does not overwrite an already up-to-date or newer briefing
    expect(applyLiveBriefingsToThemeDetail(reconciled, liveMap)).toBe(reconciled)
  })

  it('preserves current selection object identity when preferred points to the same item', () => {
    const solo = makeTopic(20, 'Python', null)
    const current: WorkspaceSelection = { kind: 'topic', id: 20 }
    const resolved = resolveWorkspaceSelection([], [solo], {
      preferred: { kind: 'topic', id: 20 },
      current,
    })
    expect(resolved).toBe(current)
  })

  it('upserts streaming cards by index without sparse holes', () => {
    const cardA: BriefingCard = {
      title: 'A',
      bullets: ['1', '2'],
      deep_dive: 'D',
      sources: [],
      has_paywall: false,
    }
    const cardB: BriefingCard = { ...cardA, title: 'B' }
    const step1 = upsertStreamingCard([], { index: 0, total: 2, card: cardA })
    const step2 = upsertStreamingCard(step1, { index: 1, total: 2, card: cardB })
    expect(step2.map((c) => c.title)).toEqual(['A', 'B'])
  })

  it('resolves vertical drop zones with or without an inside grouping band', () => {
    expect(resolveVerticalDropZone(5, 40, false)).toBe('before')
    expect(resolveVerticalDropZone(30, 40, false)).toBe('after')

    expect(resolveVerticalDropZone(4, 40, true)).toBe('before')
    expect(resolveVerticalDropZone(20, 40, true)).toBe('inside')
    expect(resolveVerticalDropZone(36, 40, true)).toBe('after')
  })

  it('reorders items on drag-and-drop and returns null on no-op drops', () => {
    const items = [{ id: 1 }, { id: 2 }, { id: 3 }]
    expect(reorderItemsByDrop(items, 1, 1, 'before')).toBeNull()
    expect(reorderItemsByDrop(items, 1, 2, 'before')).toBeNull()
    expect(reorderItemsByDrop(items, 3, 2, 'after')).toBeNull()

    expect(reorderItemsByDrop(items, 1, 2, 'after')?.map((i) => i.id)).toEqual([2, 1, 3])
    expect(reorderItemsByDrop(items, 3, 1, 'before')?.map((i) => i.id)).toEqual([3, 1, 2])
  })

  it('computes exact target position for same-group and cross-group topic drops', () => {
    const group = [{ id: 10 }, { id: 20 }, { id: 30 }]

    // Same-group no-ops return null
    expect(computeTopicMovePosition(group, 20, { kind: 'item', targetTopicId: 20, placement: 'before' })).toBeNull()
    expect(computeTopicMovePosition(group, 20, { kind: 'item', targetTopicId: 10, placement: 'after' })).toBeNull()
    expect(computeTopicMovePosition(group, 20, { kind: 'item', targetTopicId: 30, placement: 'before' })).toBeNull()
    expect(computeTopicMovePosition(group, 30, { kind: 'end' })).toBeNull()

    // Same-group real moves
    expect(computeTopicMovePosition(group, 30, { kind: 'item', targetTopicId: 10, placement: 'before' })).toBe(0)
    expect(computeTopicMovePosition(group, 10, { kind: 'item', targetTopicId: 20, placement: 'after' })).toBe(1)
    expect(computeTopicMovePosition(group, 10, { kind: 'end' })).toBe(2)

    // Cross-group moves (dragged id 99 not currently in target group)
    expect(computeTopicMovePosition(group, 99, { kind: 'end' })).toBe(3)
    expect(computeTopicMovePosition(group, 99, { kind: 'item', targetTopicId: 20, placement: 'before' })).toBe(1)
    expect(computeTopicMovePosition(group, 99, { kind: 'item', targetTopicId: 20, placement: 'after' })).toBe(2)
    expect(computeTopicMovePosition([], 99, { kind: 'end' })).toBe(0)
  })

  it('computes previous and next themes in sidebar order without looping', () => {
    const t1 = makeTheme(1, 'Politique', [], 0)
    const t2 = makeTheme(2, 'Tech & IA', [], 1)
    const t3 = makeTheme(3, 'Économie', [], 2)

    expect(getAdjacentThemes([t1, t2, t3], 1)).toEqual({
      prev: null,
      next: { id: 2, name: 'Tech & IA' },
      index: 0,
      total: 3,
    })

    expect(getAdjacentThemes([t1, t2, t3], 2)).toEqual({
      prev: { id: 1, name: 'Politique' },
      next: { id: 3, name: 'Économie' },
      index: 1,
      total: 3,
    })

    expect(getAdjacentThemes([t1, t2, t3], 3)).toEqual({
      prev: { id: 2, name: 'Tech & IA' },
      next: null,
      index: 2,
      total: 3,
    })

    expect(getAdjacentThemes([t1], 1)).toEqual({
      prev: null,
      next: null,
      index: 0,
      total: 1,
    })

    expect(getAdjacentThemes([t1, t2], 999)).toEqual({
      prev: null,
      next: null,
      index: -1,
      total: 2,
    })
  })
})
