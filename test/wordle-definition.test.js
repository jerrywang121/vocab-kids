import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chooseWordleDefinition } from '../src/games/wordle.js'

const cards = [
  { deckId: 'other', word: 'BALLO', definition: 'Foreign meaning' },
  { deckId: 'chosen', word: '  BaLLo ', definition: '  ' },
  { deckId: 'chosen', word: ' BALLO ', definition: ' First meaning  ' },
  { deckId: 'chosen', word: 'ballo', definition: null },
  { deckId: 'chosen', word: 'unrelated', definition: 'Wrong word' },
  { deckId: 'chosen', word: 42, definition: 'Invalid word' },
  { deckId: 'chosen', word: ' bAlLo\t', definition: '\tLater meaning\n' },
]

test('selects first or later trimmed matching definition from the chosen deck using the random value', () => {
  for (const [random, expected] of [[0, 'First meaning'], [0.499, 'First meaning'], [0.5, 'Later meaning'], [0.999, 'Later meaning']]) {
    assert.equal(chooseWordleDefinition(cards, 'chosen', ' BALLO ', () => random), expected)
  }
})

test('uses the fallback when the chosen deck has no nonblank matching definition', () => {
  assert.equal(chooseWordleDefinition(cards, 'missing', 'ballo', () => 0), 'No definition available.')
  assert.equal(chooseWordleDefinition([
    { deckId: 'chosen', word: 'ballo', definition: '   ' },
    { deckId: 'chosen', word: 'ballo', definition: 123 },
    { deckId: 'other', word: 'ballo', definition: 'Foreign meaning' },
  ], 'chosen', 'ballo', () => 0.99), 'No definition available.')
})
