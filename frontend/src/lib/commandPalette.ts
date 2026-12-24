import type { ThemeRead, TopicRead } from '../types/api'

export type CommandItemKind = 'theme' | 'subtopic' | 'topic' | 'action'

export type CommandActionId =
  | 'refresh-all'
  | 'new-theme'
  | 'new-topic'
  | 'open-drawer'
  | 'open-models'
  | 'toggle-color-mode'

export interface CommandPaletteItem {
  id: string
  kind: CommandItemKind
  label: string
  subtitle?: string
  keywords?: string
  themeId?: number
  topicId?: number
  actionId?: CommandActionId
  disabled?: boolean
}

export function normalizeSearchText(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
}

export function buildCommandPaletteItems(options: {
  themes: readonly ThemeRead[]
  standaloneTopics: readonly TopicRead[]
  canRefreshAll: boolean
  isAnyRefreshRunning: boolean
  colorMode: 'light' | 'dark'
}): CommandPaletteItem[] {
  const { themes, standaloneTopics, canRefreshAll, isAnyRefreshRunning, colorMode } = options
  const items: CommandPaletteItem[] = []

  for (const theme of themes) {
    items.push({
      id: `theme:${theme.id}`,
      kind: 'theme',
      label: theme.name,
      subtitle: `${theme.topics.length} rubrique${theme.topics.length > 1 ? 's' : ''}`,
      keywords: `theme rubriques ${theme.slug}`,
      themeId: theme.id,
    })

    for (const subtopic of theme.topics) {
      items.push({
        id: `subtopic:${subtopic.id}`,
        kind: 'subtopic',
        label: subtopic.name,
        subtitle: theme.name,
        keywords: `${theme.name} ${subtopic.slug}`,
        themeId: theme.id,
        topicId: subtopic.id,
      })
    }
  }

  for (const topic of standaloneTopics) {
    items.push({
      id: `topic:${topic.id}`,
      kind: 'topic',
      label: topic.name,
      subtitle: 'Sujet indépendant',
      keywords: `sujet independant ${topic.slug}`,
      topicId: topic.id,
    })
  }

  items.push(
    {
      id: 'action:refresh-all',
      kind: 'action',
      label: 'Tout actualiser',
      subtitle: 'Mettre à jour toutes les rubriques avec sources',
      keywords: 'refresh maj actualisation',
      actionId: 'refresh-all',
      disabled: !canRefreshAll || isAnyRefreshRunning,
    },
    {
      id: 'action:open-drawer',
      kind: 'action',
      label: 'Ouvrir le sommaire & réorganiser',
      subtitle: 'Drag-and-drop des thèmes et sujets',
      keywords: 'sidebar sommaire trier ordre organiser',
      actionId: 'open-drawer',
    },
    {
      id: 'action:new-theme',
      kind: 'action',
      label: 'Nouveau thème',
      subtitle: 'Créer un dossier éditorial',
      keywords: 'creer ajouter dossier',
      actionId: 'new-theme',
    },
    {
      id: 'action:new-topic',
      kind: 'action',
      label: 'Nouveau sujet indépendant',
      subtitle: 'Créer un sujet autonome',
      keywords: 'creer ajouter sujet',
      actionId: 'new-topic',
    },
    {
      id: 'action:open-models',
      kind: 'action',
      label: 'Modèles IA & quotas',
      subtitle: 'Configurer le modèle Gemini actif et les plafonds',
      keywords: 'gemini ia quotas llm',
      actionId: 'open-models',
    },
    {
      id: 'action:toggle-color-mode',
      kind: 'action',
      label: colorMode === 'dark' ? 'Passer en Kiosque Clair' : 'Passer en Kiosque Sombre',
      subtitle: 'Basculer le thème clair / sombre',
      keywords: 'theme dark light clair sombre nuit jour',
      actionId: 'toggle-color-mode',
    },
  )

  return items
}

export function filterCommandPaletteItems(
  items: readonly CommandPaletteItem[],
  query: string,
): CommandPaletteItem[] {
  const normalizedQuery = normalizeSearchText(query)
  if (!normalizedQuery) return [...items]

  const tokens = normalizedQuery.split(/\s+/).filter(Boolean)
  return items.filter((item) => {
    const haystack = normalizeSearchText(
      `${item.label} ${item.subtitle ?? ''} ${item.keywords ?? ''}`,
    )
    return tokens.every((token) => haystack.includes(token))
  })
}
