import { describe, expect, it } from 'vitest'
import {
  getAllOrderedTopics,
  getStandaloneTopics,
  moveItemByDirection,
  patchThemeDetailBriefing,
  resolveWorkspaceSelection,
} from '../workspaceSelection'
import type { BriefingRead, ThemeDetailRead, ThemeRead, TopicRead } from '../../types/api'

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
  })
})
