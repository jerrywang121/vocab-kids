import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  applyWordleKey,
  createWordleRound,
  getWordleKeyboardFeedback,
  getWordleWords,
} from '../src/games/wordle.js'

test('normalizes deck words and keeps only the first occurrence in deck order', () => {
  const cards = [{ word: '  Pear\t' }, { word: 'APPLE' }, { word: 'pEaR' }, { word: 'apple' }]

  assert.deepEqual(getWordleWords(cards), ['pear', 'apple'])
})

test('accepts only trimmed ASCII words of three through eight letters', () => {
  const cards = [
    { word: 'an' }, { word: ' CAt ' }, { word: 'ELEPHANT' }, { word: 'pineapple' },
    { word: 'café' }, { word: 'sKy' }, { word: 'ice tea' }, { word: 'a\nbc' },
    { word: 'ab3' }, { word: 're-do' }, { word: '   ' }, { word: 123 }, {}, null,
  ]

  assert.deepEqual(getWordleWords(cards), ['cat', 'elephant'])
})

const roundLimits = [
  ['cat', 6],
  ['pear', 6],
  ['apple', 6],
  ['banana', 5],
  ['pumpkin', 5],
  ['elephant', 5],
]

for (const [answer, maxGuesses] of roundLimits) {
  test(`starts an empty round with ${maxGuesses} attempts for a ${answer.length}-letter answer`, () => {
    assert.deepEqual(createWordleRound(answer), {
      answer, maxGuesses, guesses: [], draft: '', status: 'playing',
    })
  })
}

function pressKeys(round, ...keys) {
  return keys.reduce(applyWordleKey, round)
}

test('adds uppercase and lowercase letter keys to a new normalized draft', () => {
  const initial = createWordleRound('cat')
  const first = applyWordleKey(initial, 'C')
  const second = applyWordleKey(first, 'a')

  assert.notStrictEqual(first, initial)
  assert.equal(initial.draft, '')
  assert.equal(first.draft, 'c')
  assert.equal(second.draft, 'ca')
  assert.deepEqual(second.guesses, [])
})

test('Backspace removes the last draft letter without changing the prior round', () => {
  const round = pressKeys(createWordleRound('cat'), 'C', 'a')
  const next = applyWordleKey(round, 'Backspace')
  assert.equal(round.draft, 'ca')
  assert.equal(next.draft, 'c')
})

test('ignores keys other than single ASCII letters, Enter, and Backspace', () => {
  const round = createWordleRound('cat')

  for (const key of ['ArrowLeft', 'BackSpace', 'enter', '1', '!', 'é', 'K', '🙂', 'ab', 'a\n', ' ', '', null, ['a']]) {
    assert.strictEqual(applyWordleKey(round, key), round, 'Unexpected change for ' + JSON.stringify(key))
  }
})

test('ignores Enter while a draft is shorter than the answer', () => {
  const empty = createWordleRound('cat')
  const partial = pressKeys(empty, 'C', 'a')

  assert.strictEqual(applyWordleKey(empty, 'Enter'), empty)
  assert.strictEqual(applyWordleKey(partial, 'Enter'), partial)
})

test('ignores Backspace on an empty draft', () => {
  const round = createWordleRound('cat')
  assert.strictEqual(applyWordleKey(round, 'Backspace'), round)
})

test('ignores additional letters once the draft reaches the answer length', () => {
  const round = pressKeys(createWordleRound('cat'), 'd', 'o', 'g')
  assert.equal(round.draft, 'dog')
  assert.strictEqual(applyWordleKey(round, 's'), round)
})

function submitGuess(round, word) {
  return pressKeys(round, ...word, 'Enter')
}

test('Enter appends a full guess without a dictionary and clears only the next draft', () => {
  const previous = submitGuess(createWordleRound('caper'), 'zzzzz')
  const draft = pressKeys(previous, ...'qqqqq')
  const next = applyWordleKey(draft, 'Enter')

  assert.equal(next.draft, '')
  assert.deepEqual(next.guesses.map(({ word }) => word), ['zzzzz', 'qqqqq'])
  assert.equal(draft.draft, 'qqqqq')
  assert.deepEqual(draft.guesses.map(({ word }) => word), ['zzzzz'])
})

test('scores exact, misplaced, and absent letters in guess order', () => {
  const round = submitGuess(createWordleRound('caper'), 'Crate')

  assert.deepEqual(round.guesses, [
    { word: 'crate', feedback: ['correct', 'present', 'present', 'absent', 'present'] },
  ])
})

test('reserves duplicate exact matches before scoring misplaced letters', () => {
  const round = submitGuess(createWordleRound('apple'), 'ppaxp')

  assert.deepEqual(round.guesses, [
    { word: 'ppaxp', feedback: ['present', 'correct', 'present', 'absent', 'absent'] },
  ])
})

test('does not mark excess copies of misplaced letters present', () => {
  const round = submitGuess(createWordleRound('apple'), 'llama')

  assert.deepEqual(round.guesses, [
    { word: 'llama', feedback: ['present', 'absent', 'present', 'absent', 'absent'] },
  ])
})

for (const [answer, limit] of roundLimits) {
  test(`loses on miss ${limit} for a ${answer.length}-letter answer and stops accepting keys`, () => {
    const miss = 'z'.repeat(answer.length)
    let round = createWordleRound(answer)

    for (let attempt = 1; attempt < limit; attempt++) {
      round = submitGuess(round, miss)
      assert.equal(round.status, 'playing')
    }

    const lost = submitGuess(round, miss)
    assert.equal(lost.guesses.length, limit)
    assert.equal(lost.status, 'lost')
    for (const key of ['a', 'Backspace', 'Enter']) {
      assert.strictEqual(applyWordleKey(lost, key), lost)
    }
  })
}

test('wins immediately on an exact guess', () => {
  const won = submitGuess(createWordleRound('cat'), 'CAT')
  assert.equal(won.status, 'won')
  assert.deepEqual(won.guesses, [{ word: 'cat', feedback: ['correct', 'correct', 'correct'] }])
})

for (const [answer, limit] of roundLimits) {
  test(`wins on attempt ${limit} for a ${answer.length}-letter answer and stops accepting keys`, () => {
    let round = createWordleRound(answer)
    for (let attempt = 1; attempt < limit; attempt++) {
      round = submitGuess(round, 'z'.repeat(answer.length))
      assert.equal(round.status, 'playing')
    }
    const won = submitGuess(round, answer)

    assert.equal(won.guesses.length, limit)
    assert.equal(won.status, 'won')
    assert.equal(won.guesses.at(-1).word, answer)
    for (const key of ['a', 'Backspace', 'Enter']) {
      assert.strictEqual(applyWordleKey(won, key), won)
    }
  })
}

test('a new round after finishing starts fresh without changing the finished round', () => {
  const finished = submitGuess(createWordleRound('cat'), 'cat')
  const next = createWordleRound('banana')

  assert.deepEqual(next, { answer: 'banana', maxGuesses: 5, guesses: [], draft: '', status: 'playing' })
  assert.deepEqual(finished, {
    answer: 'cat',
    maxGuesses: 6,
    guesses: [{ word: 'cat', feedback: ['correct', 'correct', 'correct'] }],
    draft: '',
    status: 'won',
  })
})

test('starts with no keyboard feedback before any guess', () => {
  assert.deepEqual(getWordleKeyboardFeedback([]), {})
})

test('keeps the strongest keyboard feedback across guesses and duplicate tiles', () => {
  const first = submitGuess(createWordleRound('caper'), 'exxxx')
  const second = submitGuess(first, 'aaxex')
  const third = submitGuess(second, 'errxa')

  assert.deepEqual(getWordleKeyboardFeedback(first.guesses), { e: 'present', x: 'absent' })
  assert.deepEqual(getWordleKeyboardFeedback(second.guesses), { e: 'correct', x: 'absent', a: 'correct' })
  assert.deepEqual(getWordleKeyboardFeedback(third.guesses), {
    e: 'correct', x: 'absent', a: 'correct', r: 'present',
  })
})
