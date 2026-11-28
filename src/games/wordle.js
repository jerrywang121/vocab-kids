export function getWordleWords(cards) {
  const words = new Set()

  for (const card of cards) {
    if (typeof card?.word !== 'string') continue

    const word = card.word.trim()
    if (/^[A-Za-z]{3,8}$/.test(word)) words.add(word.toLowerCase())
  }

  return [...words]
}

export function chooseWordleDefinition(cards, deckId, answer, random = Math.random) {
  const normalizedAnswer = answer.trim().toLowerCase()
  const definitions = cards
    .filter(card => card?.deckId === deckId &&
      typeof card.word === 'string' && card.word.trim().toLowerCase() === normalizedAnswer &&
      typeof card.definition === 'string' && card.definition.trim())
    .map(card => card.definition.trim())

  return definitions.length
    ? definitions[Math.floor(random() * definitions.length)]
    : 'No definition available.'
}

export function createWordleRound(answer) {
  return {
    answer,
    maxGuesses: answer.length <= 5 ? 6 : 5,
    guesses: [],
    draft: '',
    status: 'playing',
  }
}

function scoreGuess(answer, word) {
  const feedback = Array(word.length).fill('absent')
  const remaining = new Map()

  // Reserve exact matches before deciding which other copies can be present.
  for (let i = 0; i < word.length; i++) {
    const letter = answer[i]
    if (word[i] === letter) {
      feedback[i] = 'correct'
    } else {
      remaining.set(letter, (remaining.get(letter) ?? 0) + 1)
    }
  }

  for (let i = 0; i < word.length; i++) {
    if (feedback[i] === 'correct') continue
    const letter = word[i]
    const count = remaining.get(letter) ?? 0
    if (count > 0) {
      feedback[i] = 'present'
      remaining.set(letter, count - 1)
    }
  }

  return feedback
}

export function applyWordleKey(round, key) {
  if (round.status !== 'playing') return round

  if (key === 'Enter' && round.draft.length === round.answer.length) {
    const word = round.draft
    const feedback = scoreGuess(round.answer, word)
    const guesses = [...round.guesses, { word, feedback }]
    let status = 'playing'
    if (word === round.answer) status = 'won'
    else if (guesses.length === round.maxGuesses) status = 'lost'
    return { ...round, draft: '', guesses, status }
  }

  if (key === 'Backspace') {
    return round.draft ? { ...round, draft: round.draft.slice(0, -1) } : round
  }

  if (typeof key === 'string' && /^[A-Za-z]$/.test(key) && round.draft.length < round.answer.length) {
    return { ...round, draft: round.draft + key.toLowerCase() }
  }

  return round
}

export function getWordleKeyboardFeedback(guesses) {
  const strength = { absent: 1, present: 2, correct: 3 }
  const keyboard = {}

  for (const { word, feedback } of guesses) {
    for (let i = 0; i < word.length; i++) {
      const letter = word[i]
      const status = feedback[i]
      if (strength[status] > (strength[keyboard[letter]] ?? 0)) {
        keyboard[letter] = status
      }
    }
  }

  return keyboard
}
