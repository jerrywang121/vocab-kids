# Vocab Kids — Project Context & Instructions

This document provides essential context and instructions for the **Vocab Kids** project, a browser-based English vocabulary flashcard app designed for kids.

---

## 🚀 Project Overview

**Vocab Kids** is a client-side application with IndexedDB persistence. It is designed for local use and installable as a Progressive Web App (PWA); some features require network access.

### 🛠️ Tech Stack
- **Framework:** Vue 3 (Composition API with `<script setup>`)
- **Build Tool:** Vite
- **Routing:** Vue Router 4 (Hash history mode for serverless deployment)
- **State Management:** Pinia + `pinia-plugin-persistedstate`, configured with an IndexedDB adapter (`src/utils/idbStorage.js`). Existing store data is migrated once from `localStorage` at startup.
- **Charts:** Chart.js + `vue-chartjs`
- **Styling:** Vanilla CSS3 with Custom Properties (Supports dynamic themes and Dark Mode)
- **APIs:**
  - [dictionaryapi.dev](https://dictionaryapi.dev/) for basic enrichment.
  - 17+ AI providers (OpenAI, Gemini, Anthropic, etc.) for enrichment; the AI quiz generation path is currently disabled.
- **TTS:** Web Speech API (via `composables/useSpeech.js`)
- **PWA:** `vite-plugin-pwa` (Workbox)

---

## 📂 Project Structure

- `src/api/`: API wrappers for Dictionary and AI services.
- `src/components/`: Reusable UI components.
- `src/composables/`: Shared logic (speech, Google sync, app updates).
- `src/games/`: Game logic, including Wordle (`wordle.js`).
- `src/quiz/`: Core logic for quiz generation and question factories.
- `src/router/`: Vue Router configuration.
- `src/stores/`: Pinia stores (Decks, Cards, Progress, Settings).
- `src/views/`: Main page components for each route.
- `src/assets/`: Global styles and assets.
- `public/`: Static assets (avatars, PWA icons, templates).
- `docs/`: Design documentation (`design.md`).

---

## ⚙️ Building and Running

### Prerequisites
- Node.js `^20.19.0 || >=22.12.0` (required by the installed Vite 8)
- npm

### Commands
- **Install Dependencies:** `npm install`
- **Start Development Server:** `npm run dev` (normally http://localhost:5173/vocab-kids/)
- **Production Build:** `npm run build` (Outputs to `dist/`)
- **Preview Production Build:** `npm run preview`
- **Run Tests:** `npm test` (Node's built-in `node --test` runner)

---

## 📝 Development Conventions

- **Component Style:** Use Vue 3 Single File Components (SFC) with `<script setup>`.
- **State Management:** Use Pinia stores for application state and the configured persistence adapter. Legacy migration and AI rate limiting also use `localStorage` directly.
- **Styling:** Prefer CSS Custom Properties for theming. The app supports 5 color schemes and a dark mode, toggled via classes on the `<body>`.
- **Typing:** The project uses plain JavaScript but follows consistent object structures for `FlashCard`, `Deck`, and `Progress`.
- **Routing:** Use hash history (`/#/route`) to ensure compatibility with static hosting like GitHub Pages.
- **AI Integration:** AI features are optional. Dictionary lookup is available as a user-selected fallback in supported flows; manual card entry remains available.
- **Testing:** Run `npm test` for the Node test suite and use browser testing for UI behavior.

---

## 🤖 AI & Dictionary Enrichment

`src/components/CardFormModal.vue` and `src/views/ManageView.vue` use `src/api/ai.js` and `src/api/dictionary.js`:
1. The card form offers AI lookup when configured, with a dictionary fallback on failure or empty results.
2. Text-list import tries AI in batches and asks before dictionary fallback. CSV/JSON import uses AI to fill missing fields when configured.
3. AI prompts adapt to `userAgeGroup` (3–5, 6–8, 9–11, 12+) and can fill definitions, parts of speech, examples, synonyms, antonyms and inflected forms.

---

## 🟩 Wordle

`src/components/WordleGame.vue` uses `src/games/wordle.js`. Deck words are unique, case-insensitive A–Z words of 3–8 letters. Players get six guesses for words up to five letters and five for longer words; guesses need not be dictionary words. Feedback accounts for repeated letters, prioritizing exact matches.

On a win or loss, the result reveals the answer and a randomly chosen nonblank definition matching the answer from the selected deck, or `No definition available.` The choice is made once on completion and stays stable. Play Again starts a fresh round, avoiding the previous answer when another eligible word exists.

---

## 📱 PWA Support

The app is configured as a PWA in `vite.config.js`. Workbox precaches app assets and runtime-caches Google Fonts. After assets are cached, local gameplay can use saved IndexedDB data offline; dictionary lookups, remote AI providers and Google Drive sync still require network access. Speech availability depends on the device and browser.
