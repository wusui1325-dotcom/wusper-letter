# Wusper Letter

**Wusper Letter** is an open-source **64×64 English Word Search Sprint** web game with real-time multiplayer, hosted at [letter.wusper.com](https://letter.wusper.com) on Cloudflare Workers and Durable Objects.

## Gameplay

- **64×64 Letterpress Matrix**: 4,096 uppercase English letters generated deterministically from a shared seed, embedding hundreds of English words across all eight directions alongside frequency-weighted filler letters.
- **60-Second Sprint**: Find as many valid English words (3–14 letters) as possible before the timer expires, validated against a 165,000+ word English dictionary (`ENABLE1`).
- **Swipe-to-Select & Release-to-Settle**: Drag across any straight horizontal, vertical, or diagonal line (forward or reverse). Releasing the pointer immediately validates and inks the word onto the board.
- **Scoring**: Quadratic length scaling, **+25% Diagonal Bonus**, and up to **+50% Streak Multiplier** for rapid consecutive finds.
- **Interactive 64×64 Navigation**: High-DPI 60fps Canvas viewport with smooth zoom, right-drag / Space-drag / WASD / two-finger pan, edge auto-pan while swiping, and an interactive 64×64 mini-map.

## Multiplayer Modes

Powered by Cloudflare Durable Objects and WebSockets (2 to 8 players per room):

1. **Territory Race**: All players share the same 64×64 board; claiming a word-span locks it permanently in your ink color so no one else can claim the same span.
2. **Parallel Sprint**: Everyone competes simultaneously on the exact same 64×64 board and 60-second server clock with independent word scoring.

Includes public salon discovery, private 6-character invitation codes (`?room=XXXXXX`), live standings, activity ledger, and real-time opponent sector presence on the 64×64 mini-map.

## Architecture

- `src/index.js` — Cloudflare Worker entry point routing `/api/*`, `/ws/room/:code`, and Static Assets.
- `src/game-room.js` — `GameRoom` Durable Object managing WebSocket sessions, authoritative dictionary validation, server-clocked 60-second rounds, and state broadcasts.
- `src/room-directory.js` — `RoomDirectory` Durable Object tracking open public salons.
- `src/board-gen.js` & `public/js/board-gen.js` — Deterministic Mulberry32 seeded 64×64 board generator and scoring rules.
- `public/` — Artisanal letterpress frontend, 60fps Canvas board engine, Web Audio tactile sound synthesizer, front-coded English dictionary, and bespoke editorial visual assets.

## Local Development & Deployment

```bash
npm install
npm run dev
npm run deploy
```

## License

MIT License. See [LICENSE](./LICENSE).
