import {
  generateBoard,
  extractLineSelection,
  computeWordScore,
  ROUND_DURATION_MS,
} from './board-gen.js';
import { CanvasBoard } from './canvas-board.js';
import { MultiplayerClient } from './multiplayer.js';
import { sound } from './sound.js';

const AVATAR_PATHS = {
  owl: '/assets/avatar-owl.webp',
  quill: '/assets/avatar-quill.webp',
  watch: '/assets/avatar-watch.webp',
  loupe: '/assets/avatar-loupe.webp',
};

// DOM References
const views = {
  home: document.getElementById('view-home'),
  lobby: document.getElementById('view-lobby'),
  game: document.getElementById('view-game'),
};

const els = {
  toastContainer: document.getElementById('toast-container'),
  playerNameInput: document.getElementById('player-name-input'),
  homeAvatarPreview: document.getElementById('home-avatar-preview'),
  avatarPicker: document.getElementById('avatar-picker'),
  dictStatusVal: document.getElementById('dict-status-val'),
  soloBestScore: document.getElementById('solo-best-score'),
  btnStartSolo: document.getElementById('btn-start-solo'),
  createRuleMode: document.getElementById('create-rule-mode'),
  createVisibility: document.getElementById('create-visibility'),
  btnCreateRoom: document.getElementById('btn-create-room'),
  joinCodeInput: document.getElementById('join-code-input'),
  btnJoinRoom: document.getElementById('btn-join-room'),
  btnRefreshRooms: document.getElementById('btn-refresh-rooms'),
  publicRoomsList: document.getElementById('public-rooms-list'),
  btnSoundHome: document.getElementById('btn-sound-home'),
  btnSoundGame: document.getElementById('btn-sound-game'),

  // Lobby
  lobbyCodeBadge: document.getElementById('lobby-code-badge'),
  lobbyCodeLarge: document.getElementById('lobby-code-large'),
  lobbyRuleTag: document.getElementById('lobby-rule-tag'),
  lobbyVisTag: document.getElementById('lobby-vis-tag'),
  hostSettingsPanel: document.getElementById('host-settings-panel'),
  lobbyRuleSelect: document.getElementById('lobby-rule-select'),
  lobbyVisSelect: document.getElementById('lobby-vis-select'),
  lobbyPlayerCount: document.getElementById('lobby-player-count'),
  lobbyRoster: document.getElementById('lobby-roster'),
  btnToggleReady: document.getElementById('btn-toggle-ready'),
  btnHostStart: document.getElementById('btn-host-start'),
  btnCopyInvite: document.getElementById('btn-copy-invite'),
  btnLeaveLobby: document.getElementById('btn-leave-lobby'),
  lobbyChatLog: document.getElementById('lobby-chat-log'),
  lobbyChatForm: document.getElementById('lobby-chat-form'),
  lobbyChatInput: document.getElementById('lobby-chat-input'),

  // Game Arena
  hudModeLabel: document.getElementById('hud-mode-label'),
  hudRoomSub: document.getElementById('hud-room-sub'),
  hudTimer: document.getElementById('hud-timer'),
  hudTimerBar: document.getElementById('hud-timer-bar'),
  hudScore: document.getElementById('hud-score'),
  hudWords: document.getElementById('hud-words'),
  btnExitGame: document.getElementById('btn-exit-game'),
  gameCanvas: document.getElementById('game-canvas'),
  minimapCanvas: document.getElementById('minimap-canvas'),
  selectionPill: document.getElementById('selection-pill'),
  selectionWord: document.getElementById('selection-word'),
  selectionMeta: document.getElementById('selection-meta'),
  toolSelect: document.getElementById('tool-select'),
  toolPan: document.getElementById('tool-pan'),
  toolZoomOut: document.getElementById('tool-zoom-out'),
  toolZoomIn: document.getElementById('tool-zoom-in'),
  toolCenter: document.getElementById('tool-center'),
  countdownOverlay: document.getElementById('countdown-overlay'),
  countdownDigit: document.getElementById('countdown-digit'),
  sidebarStandingsWrap: document.getElementById('sidebar-standings-wrap'),
  liveStandings: document.getElementById('live-standings'),
  sidebarLedgerTitle: document.getElementById('sidebar-ledger-title'),
  wordLedger: document.getElementById('word-ledger'),

  // Results Modal
  modalResults: document.getElementById('modal-results'),
  resultsKicker: document.getElementById('results-kicker'),
  resultsHeadline: document.getElementById('results-headline'),
  resultsSubtitle: document.getElementById('results-subtitle'),
  resScore: document.getElementById('res-score'),
  resWords: document.getElementById('res-words'),
  resLongest: document.getElementById('res-longest'),
  resDiagonals: document.getElementById('res-diagonals'),
  resultsPodiumWrap: document.getElementById('results-podium-wrap'),
  resultsPodium: document.getElementById('results-podium'),
  resultsWordChips: document.getElementById('results-word-chips'),
  btnPlayAgain: document.getElementById('btn-play-again'),
  btnBackLobby: document.getElementById('btn-back-lobby'),
  btnBackHome: document.getElementById('btn-back-home'),
};

// Application State
const state = {
  dict: null,
  dictReady: false,
  profile: {
    name: localStorage.getItem('wl_name') || `Scholar${Math.floor(100 + Math.random() * 899)}`,
    avatar: localStorage.getItem('wl_avatar') || 'owl',
  },
  soloBest: Number(localStorage.getItem('wl_solo_best') || 0),
  muted: false,

  // Active Mode
  mode: null, // 'solo' | 'multi'
  grid: null,
  board: null,
  timerRaf: null,
  lastTickSec: -1,

  // Solo State
  solo: {
    startAt: 0,
    endAt: 0,
    score: 0,
    words: [],
    claimedSpans: new Set(),
    streak: 0,
    lastClaimAt: 0,
    longestWord: '',
    diagonalCount: 0,
  },

  // Multiplayer State
  mp: null,
  room: null,
  serverClockOffset: 0,
  myReady: false,
};

function showView(name) {
  Object.entries(views).forEach(([k, el]) => {
    el.classList.toggle('active', k === name);
  });
  if (name === 'game' && state.board) {
    requestAnimationFrame(() => state.board.resize());
  }
}

function toast(msg, kind = 'info') {
  const div = document.createElement('div');
  div.className = `toast ${kind}`;
  div.textContent = msg;
  els.toastContainer.appendChild(div);
  setTimeout(() => {
    div.style.opacity = '0';
    div.style.transition = 'opacity 0.25s ease';
    setTimeout(() => div.remove(), 260);
  }, 2400);
}

// Load front-coded English dictionary (165k words)
async function loadDictionary() {
  try {
    const res = await fetch('/data/dict-fc.txt');
    if (!res.ok) throw new Error('Dictionary fetch failed');
    const text = await res.text();
    const set = new Set();
    const lines = text.split('\n');
    let prev = '';
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;
      const prefixLen = parseInt(line[0], 36);
      const word = prev.slice(0, prefixLen) + line.slice(1);
      set.add(word);
      prev = word;
    }
    state.dict = set;
    state.dictReady = true;
    els.dictStatusVal.textContent = `${Math.floor(set.size / 1000)}K+ WORDS`;
  } catch (err) {
    els.dictStatusVal.textContent = 'OFFLINE';
    toast('Failed to load English dictionary. Please refresh.', 'error');
  }
}

// Initialize Canvas Board once
function ensureBoard() {
  if (state.board) return state.board;
  state.board = new CanvasBoard(els.gameCanvas, els.minimapCanvas, {
    onSelectionChange: (word, isDiag, len) => {
      if (!word || len === 0) {
        els.selectionPill.classList.add('hidden');
        return;
      }
      els.selectionPill.classList.remove('hidden');
      els.selectionWord.textContent = word;
      const parts = [`${len} LTR`];
      if (isDiag) parts.push('DIAGONAL +25%');
      els.selectionMeta.textContent = parts.join(' · ');
    },
    onCommitSelection: (sel) => {
      if (state.mode === 'solo') {
        handleSoloCommit(sel);
      } else if (state.mode === 'multi') {
        handleMultiCommit(sel);
      }
    },
    onViewportMove: (r, c) => {
      if (state.mode === 'multi' && state.mp && state.room && state.room.status === 'playing') {
        state.mp.send({ type: 'viewport_ping', r, c });
      }
    },
  });
  return state.board;
}

// ==========================================
// SOLO 60-SECOND SPRINT
// ==========================================
function startSoloGame() {
  if (!state.dictReady) {
    toast('Dictionary is still loading, please wait a moment.');
    return;
  }
  stopTimerLoop();
  els.modalResults.classList.add('hidden');
  state.mode = 'solo';

  const seed = (Math.floor(Math.random() * 0x7fffffff) ^ Date.now()) >>> 0;
  state.grid = generateBoard(seed);
  const now = Date.now();
  state.solo = {
    startAt: now,
    endAt: now + ROUND_DURATION_MS,
    score: 0,
    words: [],
    claimedSpans: new Set(),
    streak: 0,
    lastClaimAt: 0,
    longestWord: '',
    diagonalCount: 0,
  };

  els.hudModeLabel.textContent = 'SOLO 60S SPRINT';
  els.hudRoomSub.textContent = `SEED #${seed.toString(16).toUpperCase().slice(0, 6)}`;
  els.hudScore.textContent = '0';
  els.hudWords.textContent = '0';
  els.sidebarStandingsWrap.classList.add('hidden');
  els.sidebarLedgerTitle.textContent = 'CLAIMED WORDS';
  els.wordLedger.innerHTML = '';
  els.countdownOverlay.classList.add('hidden');

  const board = ensureBoard();
  board.setMyColor('#B84A39');
  board.setGrid(state.grid);
  board.setActive(true);
  board.setToolMode('select');
  syncToolButtons('select');

  showView('game');
  sound.bell(false);
  startTimerLoop(() => finishSoloGame());
}

function handleSoloCommit(raw) {
  const sel = extractLineSelection(state.grid, raw.r0, raw.c0, raw.r1, raw.c1);
  if (!sel) {
    if (raw.word && raw.word.length < 3) {
      sound.reject();
      toast('Words must be at least 3 letters.', 'error');
    }
    return;
  }

  if (!state.dict.has(sel.word)) {
    sound.reject();
    toast(`"${sel.word}" is not in the English dictionary.`, 'error');
    return;
  }

  if (state.solo.claimedSpans.has(sel.spanKey)) {
    sound.reject();
    toast(`"${sel.word}" at this position was already claimed.`, 'error');
    return;
  }

  const now = Date.now();
  if (state.solo.lastClaimAt > 0 && now - state.solo.lastClaimAt <= 6500) {
    state.solo.streak += 1;
  } else {
    state.solo.streak = 1;
  }
  state.solo.lastClaimAt = now;

  const points = computeWordScore(sel.word, sel.isDiagonal, state.solo.streak);
  state.solo.score += points;
  if (sel.isDiagonal) state.solo.diagonalCount += 1;
  if (sel.word.length > state.solo.longestWord.length) {
    state.solo.longestWord = sel.word;
  }
  state.solo.claimedSpans.add(sel.spanKey);
  state.solo.words.push({
    word: sel.word,
    points,
    isDiagonal: sel.isDiagonal,
    streak: state.solo.streak,
  });

  state.board.addClaim({
    r0: sel.r0,
    c0: sel.c0,
    r1: sel.r1,
    c1: sel.c1,
    word: sel.word,
    points,
    color: '#B84A39',
  });

  sound.success(sel.word.length, state.solo.streak);
  els.hudScore.textContent = String(state.solo.score);
  els.hudWords.textContent = String(state.solo.words.length);
  prependLedgerRow(sel.word, points, sel.isDiagonal, '#B84A39', null);
}

function finishSoloGame() {
  stopTimerLoop();
  if (state.board) state.board.setActive(false);
  sound.bell(true);

  const isNewBest = state.solo.score > state.soloBest;
  if (isNewBest) {
    state.soloBest = state.solo.score;
    localStorage.setItem('wl_solo_best', String(state.soloBest));
    els.soloBestScore.textContent = `${state.soloBest} PTS`;
  }

  els.resultsKicker.textContent = isNewBest ? 'NEW PERSONAL RECORD' : 'SOLO SPRINT CONCLUDED';
  els.resultsHeadline.textContent = `${state.solo.score} Points`;
  els.resultsSubtitle.textContent = `You uncovered ${state.solo.words.length} English words across the 64×64 matrix in 60 seconds.`;
  els.resScore.textContent = String(state.solo.score);
  els.resWords.textContent = String(state.solo.words.length);
  els.resLongest.textContent = state.solo.longestWord || '—';
  els.resDiagonals.textContent = String(state.solo.diagonalCount);
  els.resultsPodiumWrap.classList.add('hidden');
  els.btnBackLobby.classList.add('hidden');
  els.btnPlayAgain.classList.remove('hidden');
  els.btnPlayAgain.textContent = 'Play New 64×64 Board';

  renderResultWordChips(state.solo.words);
  els.modalResults.classList.remove('hidden');
}

// ==========================================
// MULTIPLAYER SALON & REAL-TIME SYNC
// ==========================================
function initMultiplayer() {
  state.mp = new MultiplayerClient({
    onMessage: handleServerMessage,
    onClose: () => {
      if (state.mode === 'multi') {
        stopTimerLoop();
        toast('Disconnected from multiplayer salon.', 'error');
        state.mode = null;
        state.room = null;
        els.modalResults.classList.add('hidden');
        showView('home');
        refreshPublicRooms();
      }
    },
    onError: (msg) => toast(msg, 'error'),
  });
}

async function createAndJoinRoom() {
  saveProfile();
  try {
    const code = await state.mp.createRoomCode();
    connectToRoom(code, {
      isPublic: els.createVisibility.value === 'public',
      ruleMode: els.createRuleMode.value,
    });
  } catch {
    toast('Could not open a new salon room.', 'error');
  }
}

function connectToRoom(code, opts = {}) {
  saveProfile();
  const cleanCode = String(code || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (cleanCode.length < 4) {
    toast('Please enter a valid room code.', 'error');
    return;
  }
  state.mode = 'multi';
  state.room = null;
  state.myReady = false;
  els.lobbyChatLog.innerHTML = '';
  els.modalResults.classList.add('hidden');

  state.mp.connect(cleanCode, {
    name: state.profile.name,
    avatar: state.profile.avatar,
    isPublic: opts.isPublic !== undefined ? opts.isPublic : true,
    ruleMode: opts.ruleMode || 'territory',
  });
}

function handleServerMessage(msg) {
  if (msg.type === 'error') {
    toast(msg.message || 'Room error.', 'error');
    return;
  }

  if (msg.type === 'pong' && msg.serverNow) {
    state.serverClockOffset = msg.serverNow - Date.now();
    return;
  }

  if (msg.type === 'welcome') {
    if (msg.snapshot && msg.snapshot.serverNow) {
      state.serverClockOffset = msg.snapshot.serverNow - Date.now();
    }
    applyRoomSnapshot(msg.snapshot);
    return;
  }

  if (msg.type === 'room_state') {
    if (msg.serverNow) {
      state.serverClockOffset = msg.serverNow - Date.now();
    }
    applyRoomSnapshot(msg);
    return;
  }

  if (msg.type === 'match_started') {
    if (msg.serverNow) state.serverClockOffset = msg.serverNow - Date.now();
    if (state.room) {
      state.room.status = 'playing';
      state.room.matchStartAt = msg.matchStartAt;
      state.room.matchEndAt = msg.matchEndAt;
    }
    els.countdownOverlay.classList.add('hidden');
    if (state.board) state.board.setActive(true);
    sound.bell(false);
    return;
  }

  if (msg.type === 'word_result') {
    if (!msg.ok) {
      sound.reject();
      const map = {
        not_in_dict: `"${msg.word || ''}" is not in the English dictionary.`,
        already_claimed: `"${msg.word || ''}" was already claimed by another scholar.`,
        already_found: `You already found "${msg.word || ''}" here.`,
        invalid_line: 'Select a straight line of 3 to 14 letters.',
      };
      toast(map[msg.reason] || 'Invalid selection.', 'error');
    } else if (msg.claim) {
      sound.success(msg.claim.word.length, msg.claim.streak || 1);
    }
    return;
  }

  if (msg.type === 'word_claimed') {
    if (state.room) {
      state.room.players = msg.players;
    }
    if (state.board && msg.claim) {
      const showOnBoard =
        msg.ruleMode === 'territory' || msg.claim.playerId === state.mp.playerId;
      if (showOnBoard) {
        state.board.addClaim(msg.claim);
      }
    }
    renderLiveStandings(msg.players);
    updateMyMultiHud(msg.players);
    if (msg.claim) {
      prependLedgerRow(
        msg.claim.word,
        msg.claim.points,
        msg.claim.isDiagonal,
        msg.claim.color,
        msg.claim.playerName
      );
    }
    return;
  }

  if (msg.type === 'cursor_update') {
    if (state.board && msg.playerId !== state.mp.playerId) {
      state.board.updateOpponentCursor(msg.playerId, msg.r, msg.c, msg.color, msg.name);
    }
    return;
  }

  if (msg.type === 'feed_event' && msg.event) {
    if (msg.event.kind === 'chat') {
      appendLobbyChat(msg.event);
    }
  }
}

function applyRoomSnapshot(snap) {
  if (!snap) return;
  const prevStatus = state.room ? state.room.status : null;
  const prevSeed = state.room ? state.room.seed : 0;
  state.room = snap;

  const myId = state.mp.playerId;
  const me = snap.players.find((p) => p.id === myId);
  const isHost = snap.hostId === myId;
  if (me) state.myReady = Boolean(me.ready);

  if (snap.status === 'lobby') {
    stopTimerLoop();
    els.modalResults.classList.add('hidden');
    renderLobby(snap, isHost);
    showView('lobby');
    return;
  }

  if (snap.status === 'countdown' || snap.status === 'playing') {
    els.modalResults.classList.add('hidden');
    const board = ensureBoard();
    if (me) board.setMyColor(me.color);

    if (snap.seed && snap.seed !== prevSeed) {
      state.grid = generateBoard(snap.seed);
      board.setGrid(state.grid);
      els.wordLedger.innerHTML = '';
    }
    if (snap.claimedSpans && snap.claimedSpans.length && prevStatus !== 'playing') {
      board.setClaims(snap.claimedSpans);
    }

    els.hudModeLabel.textContent =
      snap.ruleMode === 'territory' ? 'TERRITORY RACE' : 'PARALLEL SPRINT';
    els.hudRoomSub.textContent = `SALON ${snap.roomCode}`;
    els.sidebarStandingsWrap.classList.remove('hidden');
    els.sidebarLedgerTitle.textContent = 'LIVE ACTIVITY LEDGER';

    renderLiveStandings(snap.players);
    updateMyMultiHud(snap.players);
    showView('game');

    if (snap.status === 'countdown') {
      board.setActive(false);
      els.countdownOverlay.classList.remove('hidden');
    } else {
      els.countdownOverlay.classList.add('hidden');
      board.setActive(true);
    }

    startMultiTimerLoop();
    return;
  }

  if (snap.status === 'finished') {
    stopTimerLoop();
    if (state.board) state.board.setActive(false);
    els.countdownOverlay.classList.add('hidden');
    if (prevStatus !== 'finished') {
      sound.bell(true);
    }
    showMultiResults(snap, isHost);
  }
}

function renderLobby(snap, isHost) {
  els.lobbyCodeBadge.textContent = snap.roomCode;
  els.lobbyCodeLarge.textContent = snap.roomCode;
  els.lobbyRuleTag.textContent =
    snap.ruleMode === 'territory' ? 'TERRITORY RACE' : 'PARALLEL SPRINT';
  els.lobbyVisTag.textContent = snap.isPublic ? 'PUBLIC' : 'PRIVATE';
  els.lobbyPlayerCount.textContent = String(snap.players.length);

  els.hostSettingsPanel.classList.toggle('hidden', !isHost);
  if (isHost) {
    els.lobbyRuleSelect.value = snap.ruleMode;
    els.lobbyVisSelect.value = snap.isPublic ? 'public' : 'private';
  }

  els.btnHostStart.classList.toggle('hidden', !isHost);
  els.btnToggleReady.textContent = state.myReady ? 'Cancel Ready' : 'Mark Ready';

  els.lobbyRoster.innerHTML = '';
  for (const p of snap.players) {
    const row = document.createElement('div');
    row.className = 'roster-item';
    const roleText = p.id === snap.hostId ? 'HOST' : p.ready ? 'READY' : 'WAITING';
    const tagClass = p.ready || p.id === snap.hostId ? 'roster-tag ready' : 'roster-tag';
    row.innerHTML = `
      <div class="roster-left">
        <img src="${AVATAR_PATHS[p.avatar] || AVATAR_PATHS.owl}" alt="" class="avatar-sm" />
        <span class="ink-swatch" style="background:${p.color}"></span>
        <span class="roster-name">${escapeHtml(p.name)}${p.id === state.mp.playerId ? ' (You)' : ''}</span>
      </div>
      <span class="${tagClass}">${roleText}</span>
    `;
    els.lobbyRoster.appendChild(row);
  }

  // Update URL query param cleanly so user can share directly
  const url = new URL(location.href);
  if (url.searchParams.get('room') !== snap.roomCode) {
    url.searchParams.set('room', snap.roomCode);
    history.replaceState(null, '', url.toString());
  }
}

function appendLobbyChat(evt) {
  const div = document.createElement('div');
  div.className = 'chat-msg';
  div.innerHTML = `<strong style="color:${evt.color}">${escapeHtml(evt.name)}:</strong><span>${escapeHtml(evt.text)}</span>`;
  els.lobbyChatLog.appendChild(div);
  els.lobbyChatLog.scrollTop = els.lobbyChatLog.scrollHeight;
}

function handleMultiCommit(raw) {
  if (!state.room || state.room.status !== 'playing') return;
  const sel = extractLineSelection(state.grid, raw.r0, raw.c0, raw.r1, raw.c1);
  if (!sel) {
    if (raw.word && raw.word.length < 3) {
      sound.reject();
      toast('Words must be at least 3 letters.', 'error');
    }
    return;
  }
  state.mp.send({
    type: 'submit_word',
    r0: sel.r0,
    c0: sel.c0,
    r1: sel.r1,
    c1: sel.c1,
  });
}

function renderLiveStandings(players) {
  els.liveStandings.innerHTML = '';
  for (const p of players) {
    const row = document.createElement('div');
    row.className = `standing-row${p.id === state.mp.playerId ? ' me' : ''}`;
    row.innerHTML = `
      <div class="standing-left">
        <img src="${AVATAR_PATHS[p.avatar] || AVATAR_PATHS.owl}" alt="" />
        <span class="ink-swatch" style="background:${p.color}"></span>
        <span class="standing-name">${escapeHtml(p.name)}</span>
      </div>
      <span class="standing-score">${p.score}</span>
    `;
    els.liveStandings.appendChild(row);
  }
}

function updateMyMultiHud(players) {
  const me = players.find((p) => p.id === state.mp.playerId);
  if (!me) return;
  els.hudScore.textContent = String(me.score);
  els.hudWords.textContent = String(me.wordCount);
}

function showMultiResults(snap, isHost) {
  const myId = state.mp.playerId;
  const me = snap.players.find((p) => p.id === myId) || snap.players[0];
  const winner = snap.players[0];

  els.resultsKicker.textContent = `SALON ${snap.roomCode} · FINAL LEDGER`;
  els.resultsHeadline.textContent = winner
    ? `${winner.name} Wins with ${winner.score} Pts`
    : 'Match Concluded';
  els.resultsSubtitle.textContent =
    snap.ruleMode === 'territory'
      ? 'Territory Race · Every claimed span locked in the victor’s ink.'
      : 'Parallel Sprint · Pure 60-second lexical speed.';

  els.resScore.textContent = String(me ? me.score : 0);
  els.resWords.textContent = String(me ? me.wordCount : 0);
  els.resLongest.textContent = (me && me.longestWord) || '—';
  els.resDiagonals.textContent = String(me ? me.diagonalCount : 0);

  els.resultsPodiumWrap.classList.remove('hidden');
  els.resultsPodium.innerHTML = '';
  snap.players.forEach((p, idx) => {
    const row = document.createElement('div');
    row.className = `podium-row${idx === 0 ? ' rank-1' : ''}`;
    row.innerHTML = `
      <div class="podium-left">
        <span class="podium-rank">#${idx + 1}</span>
        <img src="${AVATAR_PATHS[p.avatar] || AVATAR_PATHS.owl}" alt="" class="avatar-sm" />
        <span class="ink-swatch" style="background:${p.color}"></span>
        <div>
          <div class="roster-name">${escapeHtml(p.name)}${p.id === myId ? ' (You)' : ''}</div>
          <div class="room-row-meta">${p.wordCount} words · Longest: ${p.longestWord || '—'}</div>
        </div>
      </div>
      <strong class="standing-score">${p.score} PTS</strong>
    `;
    els.resultsPodium.appendChild(row);
  });

  renderResultWordChips((me && me.words) || []);

  els.btnPlayAgain.classList.toggle('hidden', !isHost);
  els.btnPlayAgain.textContent = 'Start Next Round';
  els.btnBackLobby.classList.toggle('hidden', !isHost);
  els.modalResults.classList.remove('hidden');
}

// ==========================================
// TIMERS & SHARED UI HELPERS
// ==========================================
function stopTimerLoop() {
  if (state.timerRaf) {
    cancelAnimationFrame(state.timerRaf);
    state.timerRaf = null;
  }
  state.lastTickSec = -1;
}

function startTimerLoop(onExpire) {
  stopTimerLoop();
  const tick = () => {
    const remain = Math.max(0, state.solo.endAt - Date.now());
    updateTimerDisplay(remain);
    if (remain <= 0) {
      onExpire();
      return;
    }
    state.timerRaf = requestAnimationFrame(tick);
  };
  state.timerRaf = requestAnimationFrame(tick);
}

function startMultiTimerLoop() {
  stopTimerLoop();
  const tick = () => {
    if (!state.room) return;
    const serverNow = Date.now() + state.serverClockOffset;

    if (state.room.status === 'countdown') {
      const toStart = Math.max(0, state.room.matchStartAt - serverNow);
      const sec = Math.max(1, Math.ceil(toStart / 1000));
      if (els.countdownDigit.textContent !== String(sec)) {
        els.countdownDigit.textContent = String(sec);
        sound.clockTick(false);
      }
      updateTimerDisplay(ROUND_DURATION_MS);
    } else if (state.room.status === 'playing') {
      const remain = Math.max(0, state.room.matchEndAt - serverNow);
      updateTimerDisplay(remain);
    }
    state.timerRaf = requestAnimationFrame(tick);
  };
  state.timerRaf = requestAnimationFrame(tick);
}

function updateTimerDisplay(remainMs) {
  const sec = remainMs / 1000;
  els.hudTimer.textContent = sec.toFixed(1);
  const pct = Math.max(0, Math.min(100, (remainMs / ROUND_DURATION_MS) * 100));
  els.hudTimerBar.style.width = `${pct}%`;

  const urgent = sec <= 10.0 && sec > 0;
  els.hudTimer.classList.toggle('urgent', urgent);
  els.hudTimerBar.classList.toggle('urgent', urgent);

  const wholeSec = Math.ceil(sec);
  if (urgent && wholeSec !== state.lastTickSec && wholeSec > 0) {
    state.lastTickSec = wholeSec;
    sound.clockTick(true);
  }
}

function prependLedgerRow(word, points, isDiagonal, color, playerName) {
  const row = document.createElement('div');
  row.className = 'ledger-row';
  row.style.borderLeftColor = color || '#B84A39';
  const tags = [];
  if (playerName) tags.push(escapeHtml(playerName));
  if (isDiagonal) tags.push('DIAG');
  row.innerHTML = `
    <div>
      <span class="ledger-word">${escapeHtml(word)}</span>
      ${tags.length ? `<span class="ledger-sub">${tags.join(' · ')}</span>` : ''}
    </div>
    <span class="ledger-pts">+${points}</span>
  `;
  els.wordLedger.prepend(row);
}

function renderResultWordChips(words) {
  els.resultsWordChips.innerHTML = '';
  if (!words || !words.length) {
    els.resultsWordChips.innerHTML = '<span class="room-row-meta">No words claimed this round.</span>';
    return;
  }
  for (const item of words) {
    const chip = document.createElement('span');
    chip.className = 'word-chip';
    chip.textContent = `${item.word} (+${item.points})`;
    els.resultsWordChips.appendChild(chip);
  }
}

async function refreshPublicRooms() {
  if (!state.mp) return;
  try {
    const rooms = await state.mp.fetchPublicRooms();
    els.publicRoomsList.innerHTML = '';
    if (!rooms.length) {
      els.publicRoomsList.innerHTML =
        '<div class="rooms-empty">No open public salons right now. Open a new table above to invite others.</div>';
      return;
    }
    for (const r of rooms) {
      const card = document.createElement('div');
      card.className = 'room-row';
      const modeName = r.ruleMode === 'territory' ? 'Territory Race' : 'Parallel Sprint';
      const statusName = r.status === 'lobby' ? 'Open Lobby' : 'In Progress';
      card.innerHTML = `
        <div class="room-row-info">
          <span class="room-row-code">${escapeHtml(r.code)}</span>
          <span class="room-row-meta">Host: ${escapeHtml(r.hostName)} · ${r.playerCount}/${r.maxPlayers} · ${modeName} · ${statusName}</span>
        </div>
        <button class="btn btn-secondary btn-sm" data-join-code="${escapeHtml(r.code)}">Join</button>
      `;
      card.querySelector('button').addEventListener('click', () => connectToRoom(r.code));
      els.publicRoomsList.appendChild(card);
    }
  } catch {
    els.publicRoomsList.innerHTML = '<div class="rooms-empty">Unable to reach salon directory.</div>';
  }
}

function saveProfile() {
  const n = els.playerNameInput.value.trim().slice(0, 18) || 'Scholar';
  state.profile.name = n;
  els.playerNameInput.value = n;
  localStorage.setItem('wl_name', n);
  localStorage.setItem('wl_avatar', state.profile.avatar);
}

function syncToolButtons(mode) {
  els.toolSelect.classList.toggle('active', mode === 'select');
  els.toolPan.classList.toggle('active', mode === 'pan');
}

function toggleMute() {
  state.muted = !state.muted;
  sound.setMuted(state.muted);
  els.btnSoundHome.classList.toggle('muted', state.muted);
  els.btnSoundGame.classList.toggle('muted', state.muted);
  toast(state.muted ? 'Sound muted.' : 'Sound enabled.');
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ==========================================
// EVENT WIRING & BOOTSTRAP
// ==========================================
function bindUI() {
  els.playerNameInput.value = state.profile.name;
  els.homeAvatarPreview.src = AVATAR_PATHS[state.profile.avatar] || AVATAR_PATHS.owl;
  els.soloBestScore.textContent = `${state.soloBest} PTS`;

  // Avatar selection
  els.avatarPicker.querySelectorAll('.avatar-option').forEach((btn) => {
    const key = btn.dataset.avatar;
    btn.classList.toggle('selected', key === state.profile.avatar);
    btn.addEventListener('click', () => {
      state.profile.avatar = key;
      els.homeAvatarPreview.src = AVATAR_PATHS[key];
      els.avatarPicker.querySelectorAll('.avatar-option').forEach((b) => {
        b.classList.toggle('selected', b.dataset.avatar === key);
      });
      saveProfile();
    });
  });

  els.playerNameInput.addEventListener('blur', saveProfile);
  els.btnSoundHome.addEventListener('click', toggleMute);
  els.btnSoundGame.addEventListener('click', toggleMute);

  // Home actions
  els.btnStartSolo.addEventListener('click', () => {
    saveProfile();
    startSoloGame();
  });
  els.btnCreateRoom.addEventListener('click', createAndJoinRoom);
  els.btnJoinRoom.addEventListener('click', () => connectToRoom(els.joinCodeInput.value));
  els.joinCodeInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') connectToRoom(els.joinCodeInput.value);
  });
  els.btnRefreshRooms.addEventListener('click', refreshPublicRooms);

  // Lobby actions
  els.btnCopyInvite.addEventListener('click', async () => {
    if (!state.room) return;
    const link = `${location.origin}/?room=${state.room.roomCode}`;
    try {
      await navigator.clipboard.writeText(link);
      toast('Invite link copied to clipboard.', 'success');
    } catch {
      toast(`Share code: ${state.room.roomCode}`);
    }
  });

  els.btnLeaveLobby.addEventListener('click', () => {
    state.mode = null;
    state.mp.disconnect();
    const url = new URL(location.href);
    url.searchParams.delete('room');
    history.replaceState(null, '', url.toString());
    showView('home');
    refreshPublicRooms();
  });

  els.btnToggleReady.addEventListener('click', () => {
    state.myReady = !state.myReady;
    state.mp.send({ type: 'set_ready', ready: state.myReady });
  });

  els.lobbyRuleSelect.addEventListener('change', () => {
    state.mp.send({ type: 'set_settings', ruleMode: els.lobbyRuleSelect.value });
  });

  els.lobbyVisSelect.addEventListener('change', () => {
    state.mp.send({ type: 'set_settings', isPublic: els.lobbyVisSelect.value === 'public' });
  });

  els.btnHostStart.addEventListener('click', () => {
    state.mp.send({ type: 'start_game' });
  });

  els.lobbyChatForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = els.lobbyChatInput.value.trim();
    if (!text) return;
    state.mp.send({ type: 'chat', text });
    els.lobbyChatInput.value = '';
  });

  // Arena controls
  els.toolSelect.addEventListener('click', () => {
    if (state.board) state.board.setToolMode('select');
    syncToolButtons('select');
  });
  els.toolPan.addEventListener('click', () => {
    if (state.board) state.board.setToolMode('pan');
    syncToolButtons('pan');
  });
  els.toolZoomIn.addEventListener('click', () => state.board && state.board.adjustZoom(1.22));
  els.toolZoomOut.addEventListener('click', () => state.board && state.board.adjustZoom(0.82));
  els.toolCenter.addEventListener('click', () => state.board && state.board.centerCamera(1.0));

  els.btnExitGame.addEventListener('click', () => {
    stopTimerLoop();
    if (state.board) state.board.setActive(false);
    if (state.mode === 'multi') {
      state.mode = null;
      state.mp.disconnect();
      const url = new URL(location.href);
      url.searchParams.delete('room');
      history.replaceState(null, '', url.toString());
    } else {
      state.mode = null;
    }
    els.modalResults.classList.add('hidden');
    showView('home');
    refreshPublicRooms();
  });

  // Results modal actions
  els.btnPlayAgain.addEventListener('click', () => {
    if (state.mode === 'solo') {
      startSoloGame();
    } else if (state.mode === 'multi') {
      state.mp.send({ type: 'start_game' });
    }
  });

  els.btnBackLobby.addEventListener('click', () => {
    if (state.mode === 'multi') {
      state.mp.send({ type: 'play_again' });
    }
  });

  els.btnBackHome.addEventListener('click', () => {
    els.btnExitGame.click();
  });
}

// Boot
initMultiplayer();
bindUI();
loadDictionary();
refreshPublicRooms();

// Auto-join room from invite URL (?room=XXXXXX)
const initialParams = new URLSearchParams(location.search);
const inviteRoom = initialParams.get('room');
if (inviteRoom && inviteRoom.trim().length >= 4) {
  connectToRoom(inviteRoom.trim());
}
