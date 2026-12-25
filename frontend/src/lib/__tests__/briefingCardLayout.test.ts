import { describe, expect, it } from 'vitest'
import { getBriefingCardLayout } from '../briefingCardLayout'

describe('briefingCardLayout', () => {
  it('makes the first card full-width when card count is odd and greater than 1', () => {
    const empty = new Set<number>()

    // 3 cards: card 0 full-width, cards 1 & 2 paired
    expect(getBriefingCardLayout(3, 0, empty)).toEqual({
      isFullWidth: true,
      alignSelfStart: false,
    })
    expect(getBriefingCardLayout(3, 1, empty)).toEqual({
      isFullWidth: false,
      alignSelfStart: false,
    })
    expect(getBriefingCardLayout(3, 2, empty)).toEqual({
      isFullWidth: false,
      alignSelfStart: false,
    })

    // 5 cards: card 0 full-width, cards 1-4 paired
    expect(getBriefingCardLayout(5, 0, empty).isFullWidth).toBe(true)
    expect(getBriefingCardLayout(5, 1, empty).isFullWidth).toBe(false)
    expect(getBriefingCardLayout(5, 4, empty).isFullWidth).toBe(false)
  })

  it('keeps all cards in 2-column pairs when card count is even', () => {
    const empty = new Set<number>()
    for (let idx = 0; idx < 4; idx++) {
      expect(getBriefingCardLayout(4, idx, empty)).toEqual({
        isFullWidth: false,
        alignSelfStart: false,
      })
    }
  })

  it('does not flag full-width span or self-start for a single-card briefing', () => {
    expect(getBriefingCardLayout(1, 0, new Set([0]))).toEqual({
      isFullWidth: false,
      alignSelfStart: false,
    })
  })

  it('applies alignSelfStart only to the pair row containing an expanded card', () => {
    // 4 cards: (0, 1) and (2, 3); expand card 1 (right column of row 1)
    const expanded = new Set([1])
    expect(getBriefingCardLayout(4, 0, expanded).alignSelfStart).toBe(true)
    expect(getBriefingCardLayout(4, 1, expanded).alignSelfStart).toBe(true)
    expect(getBriefingCardLayout(4, 2, expanded).alignSelfStart).toBe(false)
    expect(getBriefingCardLayout(4, 3, expanded).alignSelfStart).toBe(false)
  })

  it('pairs cards correctly after the full-width lead card on odd counts', () => {
    // 5 cards: [0], (1, 2), (3, 4); expand card 2 (right column of row 2)
    const expanded = new Set([2])
    expect(getBriefingCardLayout(5, 0, expanded)).toEqual({
      isFullWidth: true,
      alignSelfStart: false,
    })
    expect(getBriefingCardLayout(5, 1, expanded).alignSelfStart).toBe(true)
    expect(getBriefingCardLayout(5, 2, expanded).alignSelfStart).toBe(true)
    expect(getBriefingCardLayout(5, 3, expanded).alignSelfStart).toBe(false)
    expect(getBriefingCardLayout(5, 4, expanded).alignSelfStart).toBe(false)
  })

  it('does not affect sibling rows when the lead card itself is expanded', () => {
    const expanded = new Set([0])
    expect(getBriefingCardLayout(3, 0, expanded)).toEqual({
      isFullWidth: true,
      alignSelfStart: false,
    })
    expect(getBriefingCardLayout(3, 1, expanded).alignSelfStart).toBe(false)
    expect(getBriefingCardLayout(3, 2, expanded).alignSelfStart).toBe(false)
  })
})
