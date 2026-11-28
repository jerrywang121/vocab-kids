<script setup>
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useDecksStore } from '../stores/useDecksStore'
import { useCardsStore } from '../stores/useCardsStore'
import { applyWordleKey, createWordleRound, getWordleKeyboardFeedback, getWordleWords } from '../games/wordle'

const emit = defineEmits(['back'])
const decksStore = useDecksStore()
const cardsStore = useCardsStore()

const deckChoices = computed(() => decksStore.decks.map(deck => ({
  id: deck.id,
  name: deck.name,
  words: getWordleWords(cardsStore.cards.filter(card => card.deckId === deck.id)),
})))
const selectedDeckId = ref(null)
const selectedDeck = computed(() => deckChoices.value.find(deck => deck.id === selectedDeckId.value))
const round = ref(null)
const needsLetters = ref(false)
const pickerHeading = ref(null)
const playHeading = ref(null)
const resultHeading = ref(null)
const keyboardArea = ref(null)

const isPlaying = computed(() => round.value?.status === 'playing')
const answerDefinition = computed(() => {
  const answer = round.value?.answer.toLowerCase()
  const card = cardsStore.cards.find(card =>
    card.deckId === selectedDeckId.value &&
    typeof card.word === 'string' && card.word.trim().toLowerCase() === answer &&
    typeof card.definition === 'string' && card.definition.trim()
  )
  return card?.definition.trim() || 'No definition available.'
})
const keyboardFeedback = computed(() => getWordleKeyboardFeedback(round.value?.guesses ?? []))
const keyRows = [
  [...'qwertyuiop'],
  [...'asdfghjkl'],
  ['Enter', ...'zxcvbnm', 'Backspace'],
]
const feedbackLabels = {
  correct: { name: 'correct', symbol: '✓', meaning: 'Right spot' },
  present: { name: 'misplaced', symbol: '↔', meaning: 'Wrong spot' },
  absent: { name: 'absent', symbol: '×', meaning: 'No match left' },
}

const boardRows = computed(() => {
  if (!round.value) return []
  const { answer, maxGuesses, guesses, draft } = round.value
  return Array.from({ length: maxGuesses }, (_, row) => {
    const guess = guesses[row]
    const word = guess?.word ?? (row === guesses.length ? draft : '')
    return Array.from({ length: answer.length }, (_, column) => ({
      letter: word[column]?.toUpperCase(),
      feedback: guess?.feedback[column],
    }))
  })
})

function letterLabel(letter, feedback) {
  return feedback ? `${letter}: ${feedbackLabels[feedback].name}` : letter
}

function showDecks() {
  round.value = null
  selectedDeckId.value = null
  nextTick(() => pickerHeading.value?.focus())
}

function startRound(deck, previousAnswer) {
  if (!deck?.words.length) {
    showDecks()
    return
  }

  const words = deck.words.length > 1 ? deck.words.filter(word => word !== previousAnswer) : deck.words
  const answer = words[Math.floor(Math.random() * words.length)]
  selectedDeckId.value = deck.id
  round.value = createWordleRound(answer)
  needsLetters.value = false
  nextTick(() => playHeading.value?.focus())
}

function playKey(key) {
  if (!isPlaying.value) return
  const current = round.value
  const next = applyWordleKey(current, key)
  if (next === current) {
    if (key === 'Enter') needsLetters.value = true
    return
  }

  round.value = next
  needsLetters.value = false
  if (next.status !== 'playing') nextTick(() => resultHeading.value?.focus())
}

function clickKey(key, event) {
  // Pointer users can immediately continue typing; keyboard users keep their native button focus.
  if (event.detail > 0) playHeading.value?.focus({ preventScroll: true })
  playKey(key)
}

function handleKeydown(event) {
  if (!isPlaying.value || event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return

  const { key } = event
  const isLetter = /^[A-Za-z]$/.test(key)
  if (!isLetter && (event.shiftKey || (key !== 'Enter' && key !== 'Backspace'))) return

  const target = event.target
  const atBoard = target === playHeading.value || target === document.body
  const atKeyboard = target instanceof HTMLButtonElement && keyboardArea.value?.contains(target)
  if (!atBoard && !atKeyboard) return

  // When an on-screen key is focused, Enter activates that key rather than submitting the board.
  if (key === 'Enter' && !atBoard) return
  event.preventDefault()
  playKey(key)
}

onMounted(() => pickerHeading.value?.focus())
watch(isPlaying, (playing, _, onCleanup) => {
  if (!playing) return
  window.addEventListener('keydown', handleKeydown)
  onCleanup(() => window.removeEventListener('keydown', handleKeydown))
})
</script>

<template>
  <div class="wordle">
    <div v-if="!round">
      <button class="btn btn-ghost" type="button" @click="emit('back')">Back to Games</button>
      <h1 ref="pickerHeading" class="mt-1" tabindex="-1"><span aria-hidden="true">🟩</span> Wordle</h1>
      <p class="text-muted mt-1">Choose a deck to play with. Words need 3–8 letters from A–Z.</p>

      <p v-if="!deckChoices.length" class="text-muted mt-2">
        No decks yet — <RouterLink class="manage-link" to="/manage">create one first</RouterLink>.
      </p>
      <div v-else class="deck-list mt-2">
        <button
          v-for="deck in deckChoices"
          :key="deck.id"
          class="deck-btn card-surface"
          type="button"
          :disabled="!deck.words.length"
          @click="startRound(deck)"
        >
          <span class="deck-name">{{ deck.name }}</span>
          <span class="deck-count text-muted">
            {{ deck.words.length }} playable {{ deck.words.length === 1 ? 'word' : 'words' }}
            <span v-if="!deck.words.length" class="deck-note">Add a 3–8 letter word (A–Z).</span>
          </span>
        </button>
      </div>
    </div>

    <div v-else>
      <div class="back-row">
        <button class="btn btn-ghost" type="button" @click="showDecks">Back to Decks</button>
        <button class="btn btn-ghost" type="button" @click="emit('back')">Back to Games</button>
      </div>
      <h1 ref="playHeading" class="mt-1" :tabindex="isPlaying ? 0 : -1">Wordle</h1>
      <p v-if="selectedDeck" class="deck-name text-muted">{{ selectedDeck.name }}</p>
      <ul class="legend mt-1" aria-label="Tile meanings">
        <li v-for="(item, feedback) in feedbackLabels" :key="feedback">
          <span class="legend-symbol" :class="feedback" aria-hidden="true">{{ item.symbol }}</span>
          {{ item.meaning }}
        </li>
      </ul>

      <table class="board mt-2" aria-label="Wordle board" :style="{ '--columns': round.answer.length }">
        <tbody>
          <tr v-for="(row, rowIndex) in boardRows" :key="rowIndex">
            <td
              v-for="(tile, column) in row"
              :key="column"
              :aria-label="letterLabel(tile.letter, tile.feedback) ?? 'Empty'"
            >
              <span class="tile" :class="tile.feedback" aria-hidden="true">
                {{ tile.letter }}
                <span v-if="tile.feedback" class="tile-symbol">{{ feedbackLabels[tile.feedback].symbol }}</span>
              </span>
            </td>
          </tr>
        </tbody>
      </table>

      <div class="round-status mt-1 text-center" role="status">
        <template v-if="isPlaying">
          <p>Guess {{ round.guesses.length + 1 }} of {{ round.maxGuesses }}</p>
          <p v-if="needsLetters">Enter {{ round.answer.length }} letters before submitting.</p>
        </template>
        <template v-else>
          <h2 ref="resultHeading" tabindex="-1">{{ round.status === 'won' ? 'You win!' : 'Out of guesses!' }}</h2>
          <p>The answer was <strong>{{ round.answer.toUpperCase() }}</strong>.</p>
          <p>{{ answerDefinition }}</p>
        </template>
      </div>

      <div v-if="isPlaying" ref="keyboardArea" class="keyboard mt-1" role="group" aria-label="Wordle keyboard">
        <div v-for="(row, index) in keyRows" :key="index" class="key-row">
          <button
            v-for="key in row"
            :key="key"
            class="key"
            :class="[keyboardFeedback[key], { 'action-key': key.length > 1 }]"
            type="button"
            :aria-label="key.length === 1 ? letterLabel(key.toUpperCase(), keyboardFeedback[key]) : key"
            @click="clickKey(key, $event)"
          >{{ key === 'Backspace' ? '⌫' : (key.length === 1 ? key.toUpperCase() : key) }}</button>
        </div>
      </div>

      <div v-if="!isPlaying" class="text-center mt-2">
        <button class="btn btn-secondary" type="button" @click="startRound(selectedDeck, round.answer)">Play Again</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.back-row,
.legend { display: flex; flex-wrap: wrap; gap: 0.5rem; }
.back-row .btn { padding-inline: 0.85rem; }
.btn-ghost { color: var(--color-text); }
.manage-link { color: var(--color-text); text-decoration: underline; }
.deck-list { display: flex; flex-direction: column; gap: 0.75rem; }
.deck-btn {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  width: 100%;
  min-height: 44px;
  border: none;
  color: var(--color-text);
  text-align: left;
  overflow-wrap: anywhere;
  transition: transform 0.15s, box-shadow 0.15s;
}
.deck-btn:hover:not(:disabled) { transform: translateY(-2px); box-shadow: 0 6px 18px rgba(0,0,0,0.1); }
.deck-btn:disabled { background: var(--color-surface-alt); cursor: not-allowed; }
.deck-name { font-weight: 800; }
.deck-count { font-size: 0.85rem; }
.deck-note { display: block; }

.legend { justify-content: center; padding: 0; list-style: none; font-size: 0.85rem; }
.legend li { display: flex; align-items: center; gap: 0.25rem; }
.legend-symbol {
  display: grid;
  place-items: center;
  width: 1.25rem;
  height: 1.25rem;
  border-radius: 0.3rem;
  font-weight: 800;
}

.board {
  width: min(100%, calc(var(--columns) * 3.25rem));
  margin-inline: auto;
  border-spacing: 0.2rem;
  table-layout: fixed;
}
.tile {
  position: relative;
  display: grid;
  place-items: center;
  aspect-ratio: 1;
  border-radius: 0.4rem;
  border: 1px solid var(--color-text-muted);
  background: var(--color-surface);
  color: var(--color-text);
  font-size: clamp(1rem, 3.8vw, 1.5rem);
  font-weight: 900;
  line-height: 1;
}
.tile-symbol {
  position: absolute;
  inset-inline: 0;
  bottom: 1px;
  font-size: 0.6rem;
  text-align: center;
}
.tile:is(.correct, .present, .absent) { padding-bottom: 0.45rem; }

.round-status { min-height: 2.75rem; overflow-wrap: anywhere; }
.keyboard {
  display: grid;
  gap: 0.25rem;
  max-width: 29rem;
  margin-inline: auto;
}
.key-row { display: flex; justify-content: center; gap: 0.18rem; }
.key {
  flex: 1;
  min-width: 0;
  max-width: 2.7rem;
  min-height: 44px;
  border: 1px solid var(--color-text-muted);
  border-radius: 0.4rem;
  background: var(--color-surface-alt);
  color: var(--color-text);
  font-size: 0.95rem;
  font-weight: 800;
}
.key.action-key { flex: 1.55; max-width: 4.25rem; font-size: 0.75rem; }
.key:disabled { cursor: default; }
.key:focus-visible, .deck-btn:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; }
.correct { background: #286534; border-color: #286534; color: #fff; }
.present { background: #ffd761; border-color: #9c6700; color: #3a2800; }
.absent { background: #596477; border-color: #596477; color: #fff; }
</style>
