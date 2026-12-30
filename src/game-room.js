import { DurableObject } from 'cloudflare:workers';
import {
  generateBoard,
  extractLineSelection,
  computeWordScore,
  ROUND_DURATION_MS,
} from './board-gen.js';
import { getDictionary } from './dict-loader.js';

const MAX_PLAYERS = 8;
const COUNTDOWN_MS = 3200;

// Refined archival ink palette (zero neon)
const INK_PALETTE = [
  '#B84A39', // Terracotta Vermilion
  '#2E5266', // Slate Indigo
  '#3E6B48', // Botanical Sage
  '#B07D3B', // Burnished Ochre
  '#7A3B5E', // Archival Plum
  '#3A6B6E', // Deep Verdigris
  '#8C5327', // Raw Umber
  '#4A4E69', // Iron Gall
];

const VALID_AVATARS = ['owl', 'quill', 'watch', 'loupe'];

function sanitizeName(name) {
  const cleaned = String(name || '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
    .slice(0, 18);
  return cleaned || 'Scholar';
}

export class GameRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.roomCode = '';
    this.status = 'lobby'; // lobby | countdown | playing | finished
    this.isPublic = true;
    this.ruleMode = 'territory'; // territory | sprint
    this.hostId = null;
    this.seed = 0;
    this.grid = null;
    this.matchStartAt = 0;
    this.matchEndAt = 0;
    this.players = new Map(); // playerId -> playerState
    this.sockets = new Map(); // playerId -> WebSocket
    this.claimedSpans = new Map(); // spanKey -> { playerId, word, color, cells, r0, c0, r1, c1 }
    this.feed = [];
  }

  pickColor() {
    const used = new Set(Array.from(this.players.values()).map((p) => p.color));
    for (const c of INK_PALETTE) {
      if (!used.has(c)) return c;
    }
    return INK_PALETTE[this.players.size % INK_PALETTE.length];
  }

  serializePlayers() {
    return Array.from(this.players.values())
      .map((p) => ({
        id: p.id,
        name: p.name,
        avatar: p.avatar,
        color: p.color,
        ready: p.ready,
        connected: p.connected,
        score: p.score,
        wordCount: p.words.length,
        longestWord: p.longestWord,
        diagonalCount: p.diagonalCount,
        streak: p.streak,
        lastWord: p.words.length ? p.words[p.words.length - 1].word : '',
        words: this.status === 'finished' ? p.words : undefined,
        cursor: p.cursor,
      }))
      .sort((a, b) => b.score - a.score || b.wordCount - a.wordCount);
  }

  buildRoomSnapshot() {
    return {
      type: 'room_state',
      roomCode: this.roomCode,
      status: this.status,
      isPublic: this.isPublic,
      ruleMode: this.ruleMode,
      hostId: this.hostId,
      seed: this.seed,
      matchStartAt: this.matchStartAt,
      matchEndAt: this.matchEndAt,
      serverNow: Date.now(),
      players: this.serializePlayers(),
      claimedSpans: Array.from(this.claimedSpans.entries()).map(([key, v]) => ({
        spanKey: key,
        playerId: v.playerId,
        word: v.word,
        color: v.color,
        r0: v.r0,
        c0: v.c0,
        r1: v.r1,
        c1: v.c1,
      })),
      feed: this.feed.slice(-20),
    };
  }

  broadcast(payload, excludeId = null) {
    const msg = JSON.stringify(payload);
    for (const [pid, ws] of this.sockets.entries()) {
      if (pid === excludeId) continue;
      try {
        ws.send(msg);
      } catch {
        // Ignore broken sockets; close handler cleans up
      }
    }
  }

  sendTo(playerId, payload) {
    const ws = this.sockets.get(playerId);
    if (!ws) return;
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // Ignore
    }
  }

  async syncDirectory() {
    if (!this.roomCode) return;
    try {
      const id = this.env.ROOM_DIRECTORY.idFromName('global');
      const stub = this.env.ROOM_DIRECTORY.get(id);
      const host = this.hostId ? this.players.get(this.hostId) : null;
      const connectedCount = Array.from(this.players.values()).filter((p) => p.connected).length;
      await stub.fetch('https://directory/upsert', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: this.roomCode,
          hostName: host ? host.name : 'Host',
          playerCount: connectedCount,
          maxPlayers: MAX_PLAYERS,
          ruleMode: this.ruleMode,
          status: this.status,
          isPublic: this.isPublic,
        }),
      });
    } catch {
      // Non-fatal
    }
  }

  reassignHostIfNeeded() {
    const current = this.hostId ? this.players.get(this.hostId) : null;
    if (current && current.connected) return;
    for (const p of this.players.values()) {
      if (p.connected) {
        this.hostId = p.id;
        return;
      }
    }
    this.hostId = null;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const code = (url.searchParams.get('code') || '').toUpperCase();
    if (code && !this.roomCode) {
      this.roomCode = code;
    }

    if (request.headers.get('Upgrade') !== 'websocket') {
      return Response.json({
        roomCode: this.roomCode,
        status: this.status,
        players: this.players.size,
      });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();

    const playerId = crypto.randomUUID().slice(0, 12);

    server.addEventListener('message', (event) => {
      this.handleMessage(playerId, server, event.data).catch(() => {});
    });

    server.addEventListener('close', () => {
      this.handleDisconnect(playerId).catch(() => {});
    });

    server.addEventListener('error', () => {
      this.handleDisconnect(playerId).catch(() => {});
    });

    return new Response(null, { status: 101, webSocket: client });
  }

  async handleMessage(playerId, ws, rawData) {
    let data;
    try {
      data = JSON.parse(typeof rawData === 'string' ? rawData : '');
    } catch {
      return;
    }
    if (!data || typeof data.type !== 'string') return;

    if (data.type === 'join') {
      if (this.players.size >= MAX_PLAYERS && !this.players.has(playerId)) {
        ws.send(JSON.stringify({ type: 'error', message: 'This room is full (8 players max).' }));
        ws.close(1008, 'Room full');
        return;
      }
      const isFirst = this.players.size === 0;
      if (isFirst) {
        if (typeof data.isPublic === 'boolean') this.isPublic = data.isPublic;
        if (data.ruleMode === 'sprint' || data.ruleMode === 'territory') {
          this.ruleMode = data.ruleMode;
        }
      }

      const avatar = VALID_AVATARS.includes(data.avatar) ? data.avatar : VALID_AVATARS[this.players.size % 4];
      const player = {
        id: playerId,
        name: sanitizeName(data.name),
        avatar,
        color: this.pickColor(),
        ready: false,
        connected: true,
        score: 0,
        words: [],
        claimedBySelf: new Set(),
        longestWord: '',
        diagonalCount: 0,
        streak: 0,
        lastClaimAt: 0,
        cursor: { r: 32, c: 32 },
      };

      this.players.set(playerId, player);
      this.sockets.set(playerId, ws);
      if (!this.hostId) {
        this.hostId = playerId;
      }

      this.sendTo(playerId, {
        type: 'welcome',
        playerId,
        snapshot: this.buildRoomSnapshot(),
      });
      this.broadcast(this.buildRoomSnapshot(), playerId);
      await this.syncDirectory();
      return;
    }

    const player = this.players.get(playerId);
    if (!player) return;

    if (data.type === 'ping') {
      this.sendTo(playerId, { type: 'pong', serverNow: Date.now() });
      return;
    }

    if (data.type === 'set_ready') {
      if (this.status !== 'lobby') return;
      player.ready = Boolean(data.ready);
      this.broadcast(this.buildRoomSnapshot());
      return;
    }

    if (data.type === 'set_settings') {
      if (playerId !== this.hostId || this.status !== 'lobby') return;
      if (data.ruleMode === 'territory' || data.ruleMode === 'sprint') {
        this.ruleMode = data.ruleMode;
      }
      if (typeof data.isPublic === 'boolean') {
        this.isPublic = data.isPublic;
      }
      this.broadcast(this.buildRoomSnapshot());
      await this.syncDirectory();
      return;
    }

    if (data.type === 'chat') {
      const text = String(data.text || '').trim().slice(0, 120);
      if (!text) return;
      const entry = {
        kind: 'chat',
        playerId,
        name: player.name,
        color: player.color,
        text,
        ts: Date.now(),
      };
      this.feed.push(entry);
      if (this.feed.length > 40) this.feed.shift();
      this.broadcast({ type: 'feed_event', event: entry });
      return;
    }

    if (data.type === 'start_game') {
      if (playerId !== this.hostId) return;
      if (this.status !== 'lobby' && this.status !== 'finished') return;
      await this.startMatch();
      return;
    }

    if (data.type === 'play_again') {
      if (playerId !== this.hostId || this.status !== 'finished') return;
      this.status = 'lobby';
      this.claimedSpans.clear();
      this.feed = [];
      for (const p of this.players.values()) {
        p.ready = false;
        p.score = 0;
        p.words = [];
        p.claimedBySelf = new Set();
        p.longestWord = '';
        p.diagonalCount = 0;
        p.streak = 0;
        p.lastClaimAt = 0;
      }
      this.broadcast(this.buildRoomSnapshot());
      await this.syncDirectory();
      return;
    }

    if (data.type === 'viewport_ping') {
      if (this.status !== 'playing') return;
      const r = Math.max(0, Math.min(63, Math.round(Number(data.r) || 32)));
      const c = Math.max(0, Math.min(63, Math.round(Number(data.c) || 32)));
      player.cursor = { r, c };
      this.broadcast(
        { type: 'cursor_update', playerId, color: player.color, name: player.name, r, c },
        playerId
      );
      return;
    }

    if (data.type === 'submit_word') {
      if (this.status !== 'playing' || !this.grid) return;
      const now = Date.now();
      if (now > this.matchEndAt + 400) {
        await this.finishMatch();
        return;
      }

      const sel = extractLineSelection(
        this.grid,
        Number(data.r0),
        Number(data.c0),
        Number(data.r1),
        Number(data.c1)
      );
      if (!sel) {
        this.sendTo(playerId, { type: 'word_result', ok: false, reason: 'invalid_line' });
        return;
      }

      const dict = getDictionary();
      if (!dict.has(sel.word)) {
        this.sendTo(playerId, {
          type: 'word_result',
          ok: false,
          reason: 'not_in_dict',
          word: sel.word,
        });
        return;
      }

      // Check duplicate claim
      if (this.ruleMode === 'territory') {
        if (this.claimedSpans.has(sel.spanKey)) {
          this.sendTo(playerId, {
            type: 'word_result',
            ok: false,
            reason: 'already_claimed',
            word: sel.word,
          });
          return;
        }
      } else {
        if (player.claimedBySelf.has(sel.spanKey)) {
          this.sendTo(playerId, {
            type: 'word_result',
            ok: false,
            reason: 'already_found',
            word: sel.word,
          });
          return;
        }
      }

      // Combo streak: within 6.5s of previous valid word
      if (player.lastClaimAt > 0 && now - player.lastClaimAt <= 6500) {
        player.streak += 1;
      } else {
        player.streak = 1;
      }
      player.lastClaimAt = now;

      const points = computeWordScore(sel.word, sel.isDiagonal, player.streak);
      player.score += points;
      if (sel.isDiagonal) player.diagonalCount += 1;
      if (sel.word.length > player.longestWord.length) {
        player.longestWord = sel.word;
      }
      player.words.push({
        word: sel.word,
        points,
        isDiagonal: sel.isDiagonal,
        r0: sel.r0,
        c0: sel.c0,
        r1: sel.r1,
        c1: sel.c1,
      });
      player.claimedBySelf.add(sel.spanKey);

      const claimObj = {
        spanKey: sel.spanKey,
        playerId,
        playerName: player.name,
        word: sel.word,
        points,
        isDiagonal: sel.isDiagonal,
        streak: player.streak,
        color: player.color,
        r0: sel.r0,
        c0: sel.c0,
        r1: sel.r1,
        c1: sel.c1,
      };

      if (this.ruleMode === 'territory') {
        this.claimedSpans.set(sel.spanKey, claimObj);
      }

      const feedEvent = {
        kind: 'claim',
        playerId,
        name: player.name,
        color: player.color,
        word: sel.word,
        points,
        isDiagonal: sel.isDiagonal,
        ts: now,
      };
      this.feed.push(feedEvent);
      if (this.feed.length > 40) this.feed.shift();

      this.sendTo(playerId, {
        type: 'word_result',
        ok: true,
        claim: claimObj,
      });

      this.broadcast({
        type: 'word_claimed',
        ruleMode: this.ruleMode,
        claim: claimObj,
        players: this.serializePlayers(),
        feedEvent,
      });
      return;
    }
  }

  async startMatch() {
    this.seed = (Math.floor(Math.random() * 0x7fffffff) ^ Date.now()) >>> 0;
    this.grid = generateBoard(this.seed);
    this.claimedSpans.clear();
    this.feed = [];
    for (const p of this.players.values()) {
      p.score = 0;
      p.words = [];
      p.claimedBySelf = new Set();
      p.longestWord = '';
      p.diagonalCount = 0;
      p.streak = 0;
      p.lastClaimAt = 0;
    }

    const now = Date.now();
    this.status = 'countdown';
    this.matchStartAt = now + COUNTDOWN_MS;
    this.matchEndAt = this.matchStartAt + ROUND_DURATION_MS;

    await this.ctx.storage.setAlarm(this.matchStartAt);
    this.broadcast(this.buildRoomSnapshot());
    await this.syncDirectory();
  }

  async finishMatch() {
    if (this.status === 'finished') return;
    this.status = 'finished';
    this.broadcast(this.buildRoomSnapshot());
    await this.syncDirectory();
  }

  async alarm() {
    const now = Date.now();
    if (this.status === 'countdown' && now >= this.matchStartAt - 50) {
      this.status = 'playing';
      await this.ctx.storage.setAlarm(this.matchEndAt);
      this.broadcast({
        type: 'match_started',
        serverNow: now,
        matchStartAt: this.matchStartAt,
        matchEndAt: this.matchEndAt,
      });
      await this.syncDirectory();
      return;
    }
    if (this.status === 'playing' && now >= this.matchEndAt - 50) {
      await this.finishMatch();
    }
  }

  async handleDisconnect(playerId) {
    this.sockets.delete(playerId);
    const player = this.players.get(playerId);
    if (!player) return;

    if (this.status === 'lobby') {
      this.players.delete(playerId);
    } else {
      player.connected = false;
    }

    this.reassignHostIfNeeded();

    const anyConnected = Array.from(this.players.values()).some((p) => p.connected);
    if (!anyConnected) {
      this.players.clear();
      this.status = 'lobby';
      this.claimedSpans.clear();
      this.grid = null;
      await this.ctx.storage.deleteAlarm();
    } else {
      this.broadcast(this.buildRoomSnapshot());
    }

    await this.syncDirectory();
  }
}
