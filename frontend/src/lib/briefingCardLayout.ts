export interface BriefingCardLayout {
  /** True when the card spans both columns on desktop (lead card for odd counts > 1). */
  isFullWidth: boolean
  /** True when the card should align to the top of its row instead of stretching. */
  alignSelfStart: boolean
}

/**
 * Computes desktop 2-column layout hints for a briefing card:
 * - When there is an odd number of cards (> 1), card 0 spans both columns so
 *   the remaining cards pair up cleanly without leaving an empty slot.
 * - Cards expand in place inside their own column; when either card in a pair
 *   is expanded, both cards in that row use `self-start` so the closed sibling
 *   does not stretch awkwardly while closed rows stay equal-height.
 */
export function getBriefingCardLayout(
  count: number,
  index: number,
  expandedIndices: ReadonlySet<number>,
): BriefingCardLayout {
  const hasLeadCard = count > 1 && count % 2 === 1
  if (hasLeadCard && index === 0) {
    return { isFullWidth: true, alignSelfStart: false }
  }

  if (count <= 1) {
    return { isFullWidth: false, alignSelfStart: false }
  }

  const pairStartOffset = hasLeadCard ? 1 : 0
  const positionInPairs = index - pairStartOffset
  const siblingIndex = positionInPairs % 2 === 0 ? index + 1 : index - 1
  const rowHasExpanded =
    expandedIndices.has(index) ||
    (siblingIndex >= pairStartOffset && siblingIndex < count && expandedIndices.has(siblingIndex))

  return {
    isFullWidth: false,
    alignSelfStart: rowHasExpanded,
  }
}
