import { describe, expect, it } from 'vitest'
import type { ThemeRead, TopicRead } from '../../types/api'
import {
  buildCommandPaletteItems,
  filterCommandPaletteItems,
  normalizeSearchText,
} from '../commandPalette'

function makeTopic(overrides: Partial<TopicRead>): TopicRead {
  return {
    id: 1,
    name: 'Topic',
    slug: 'topic',
    is_public: false,
    theme_id: null,
    position: 0,
    max_cards: 5,
    language: 'fr',
    editorial_focus: null,
    created_at: '2026-12-24T08:00:00Z',
    source_count: 2,
    ...overrides,
  }
}

function makeTheme(overrides: Partial<ThemeRead>): ThemeRead {
  return {
    id: 10,
    name: 'Actualités',
    slug: 'actualites',
    is_public: false,
    position: 0,
    created_at: '2026-12-24T08:00:00Z',
    topic_count: 0,
    topics: [],
    ...overrides,
  }
}

describe('commandPalette', () => {
  it('normalizes accents and casing', () => {
    expect(normalizeSearchText('  Économiques & Actualités  ')).toBe('economiques & actualites')
  })

  it('builds themes, subtopics, standalone topics, and global actions', () => {
    const sub = makeTopic({ id: 2, name: 'Économiques', slug: 'economiques', theme_id: 10 })
    const theme = makeTheme({ id: 10, name: 'Actualités', topic_count: 1, topics: [sub] })
    const standalone = makeTopic({ id: 3, name: 'Livre', slug: 'livre', theme_id: null })

    const items = buildCommandPaletteItems({
      themes: [theme],
      standaloneTopics: [standalone],
      canRefreshAll: true,
      isAnyRefreshRunning: false,
      colorMode: 'dark',
    })

    expect(items.some((i) => i.id === 'theme:10')).toBe(true)
    expect(items.find((i) => i.id === 'subtopic:2')?.subtitle).toBe('Actualités')
    expect(items.find((i) => i.id === 'topic:3')?.subtitle).toBe('Sujet indépendant')
    expect(items.find((i) => i.id === 'action:toggle-color-mode')?.label).toContain('Clair')
  })

  it('filters accent-insensitively across label and parent theme', () => {
    const sub = makeTopic({ id: 2, name: 'Économiques', slug: 'economiques', theme_id: 10 })
    const theme = makeTheme({ id: 10, name: 'Actualités', topic_count: 1, topics: [sub] })
    const standalone = makeTopic({ id: 3, name: 'Livre', slug: 'livre', theme_id: null })

    const items = buildCommandPaletteItems({
      themes: [theme],
      standaloneTopics: [standalone],
      canRefreshAll: false,
      isAnyRefreshRunning: false,
      colorMode: 'light',
    })

    const matches = filterCommandPaletteItems(items, 'actualites econom')
    expect(matches.map((m) => m.id)).toEqual(['subtopic:2'])

    const actionMatches = filterCommandPaletteItems(items, 'gemini')
    expect(actionMatches.map((m) => m.id)).toEqual(['action:open-models'])
  })
})
