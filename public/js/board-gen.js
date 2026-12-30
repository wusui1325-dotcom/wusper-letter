import { SEED_WORDS } from './seed-words.js?v=20261230.2';

export const GRID_SIZE = 64;
export const MIN_WORD_LEN = 3;
export const MAX_WORD_LEN = 14;
export const ROUND_DURATION_MS = 60000;

// 8 directions: horizontal, vertical, diagonal (both ways)
export const DIRECTIONS = [
  [0, 1],   // E
  [0, -1],  // W
  [1, 0],   // S
  [-1, 0],  // N
  [1, 1],   // SE
  [-1, -1], // NW
  [1, -1],  // SW
  [-1, 1],  // NE
];

// Weighted English letter frequency table (1000 slots) for natural incidental words
const LETTER_WEIGHTS = [
  ['E', 120], ['T', 88], ['A', 84], ['O', 76], ['I', 72],
  ['N', 68],  ['S', 66], ['R', 62], ['H', 54], ['L', 44],
  ['D', 42],  ['C', 32], ['U', 32], ['M', 28], ['F', 22],
  ['P', 22],  ['G', 22], ['W', 20], ['Y', 20], ['B', 18],
  ['V', 10],  ['K', 10], ['X', 3],  ['J', 2],  ['Q', 2], ['Z', 2],
];

const WEIGHTED_POOL = (() => {
  let s = '';
  for (const [ch, w] of LETTER_WEIGHTS) s += ch.repeat(w);
  return s;
})();

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generates a deterministic 64x64 uppercase English letter grid from a numeric seed.
 * Embeds ~380 recognizable English words across all 8 directions (H, V, Diag)
 * and fills remaining cells using weighted English letter frequencies.
 */
export function generateBoard(seed) {
  const rng = mulberry32(seed);
  const grid = new Array(GRID_SIZE);
  for (let r = 0; r < GRID_SIZE; r++) {
    grid[r] = new Array(GRID_SIZE).fill('');
  }

  // Shuffle a copy of SEED_WORDS deterministically
  const pool = SEED_WORDS.slice();
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = pool[i];
    pool[i] = pool[j];
    pool[j] = tmp;
  }

  // Distribute words across the 16 quadrants (4x4 sectors of 16x16) for uniform density,
  // with an extra burst around the center (rows 20..44, cols 20..44) where players start.
  const targetPlacements = 420;
  let placed = 0;
  let wordIdx = 0;

  for (let attempt = 0; attempt < 2600 && placed < targetPlacements && wordIdx < pool.length; attempt++) {
    const word = pool[wordIdx];
    const len = word.length;
    const dir = DIRECTIONS[Math.floor(rng() * DIRECTIONS.length)];
    const [dr, dc] = dir;

    let r0, c0;
    if (placed < 80) {
      // Center cluster so the initial viewport is immediately rich with words
      r0 = 18 + Math.floor(rng() * 28);
      c0 = 18 + Math.floor(rng() * 28);
    } else {
      r0 = Math.floor(rng() * GRID_SIZE);
      c0 = Math.floor(rng() * GRID_SIZE);
    }

    const rEnd = r0 + dr * (len - 1);
    const cEnd = c0 + dc * (len - 1);
    if (rEnd < 0 || rEnd >= GRID_SIZE || cEnd < 0 || cEnd >= GRID_SIZE) {
      continue;
    }

    let fits = true;
    for (let k = 0; k < len; k++) {
      const ch = grid[r0 + dr * k][c0 + dc * k];
      if (ch !== '' && ch !== word[k]) {
        fits = false;
        break;
      }
    }

    if (fits) {
      for (let k = 0; k < len; k++) {
        grid[r0 + dr * k][c0 + dc * k] = word[k];
      }
      placed++;
      wordIdx++;
    } else if (attempt % 5 === 4) {
      wordIdx++;
    }
  }

  // Fill remaining cells with weighted English letters
  const poolLen = WEIGHTED_POOL.length;
  for (let r = 0; r < GRID_SIZE; r++) {
    for (let c = 0; c < GRID_SIZE; c++) {
      if (grid[r][c] === '') {
        grid[r][c] = WEIGHTED_POOL[Math.floor(rng() * poolLen)];
      }
    }
  }

  return grid;
}

/**
 * Validates and extracts a straight-line selection (horizontal, vertical, or 45-deg diagonal).
 */
export function extractLineSelection(grid, r0, c0, r1, c1) {
  if (
    !Number.isInteger(r0) || !Number.isInteger(c0) ||
    !Number.isInteger(r1) || !Number.isInteger(c1)
  ) {
    return null;
  }
  if (
    r0 < 0 || r0 >= GRID_SIZE || c0 < 0 || c0 >= GRID_SIZE ||
    r1 < 0 || r1 >= GRID_SIZE || c1 < 0 || c1 >= GRID_SIZE
  ) {
    return null;
  }

  const drTotal = r1 - r0;
  const dcTotal = c1 - c0;
  const absR = Math.abs(drTotal);
  const absC = Math.abs(dcTotal);

  // Must be strictly horizontal, vertical, or 45-degree diagonal
  if (!(drTotal === 0 || dcTotal === 0 || absR === absC)) {
    return null;
  }

  const steps = Math.max(absR, absC);
  const len = steps + 1;
  if (len < MIN_WORD_LEN || len > MAX_WORD_LEN) {
    return null;
  }

  const dr = drTotal === 0 ? 0 : drTotal > 0 ? 1 : -1;
  const dc = dcTotal === 0 ? 0 : dcTotal > 0 ? 1 : -1;

  const cells = [];
  let word = '';
  for (let k = 0; k < len; k++) {
    const r = r0 + dr * k;
    const c = c0 + dc * k;
    cells.push([r, c]);
    word += grid[r][c];
  }

  const isDiagonal = dr !== 0 && dc !== 0;
  // Canonical undirected span key prevents claiming the exact same cells in reverse
  const a = `${r0},${c0}`;
  const b = `${r1},${c1}`;
  const spanKey = a < b ? `${a}:${b}` : `${b}:${a}`;

  return { word, cells, isDiagonal, spanKey, r0, c0, r1, c1 };
}

/**
 * Computes score for a valid word with length scaling, diagonal bonus, and combo streak.
 */
export function computeWordScore(word, isDiagonal, streak) {
  const len = word.length;
  const baseTable = {
    3: 100,
    4: 200,
    5: 350,
    6: 550,
    7: 800,
    8: 1100,
  };
  const base = baseTable[len] || (1100 + (len - 8) * 300);
  const diagMult = isDiagonal ? 1.25 : 1.0;
  const streakBonus = Math.min(streak - 1, 5) * 0.1; // up to +50%
  return Math.round(base * diagMult * (1 + streakBonus));
}
