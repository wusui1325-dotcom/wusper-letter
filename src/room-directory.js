import { DurableObject } from 'cloudflare:workers';

const ROOM_TTL_MS = 15 * 60 * 1000;

export class RoomDirectory extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.rooms = new Map();
    this.loaded = false;
  }

  async ensureLoaded() {
    if (this.loaded) return;
    const saved = await this.ctx.storage.get('rooms');
    if (saved && typeof saved === 'object') {
      for (const [k, v] of Object.entries(saved)) {
        this.rooms.set(k, v);
      }
    }
    this.loaded = true;
  }

  prune() {
    const now = Date.now();
    for (const [code, info] of this.rooms.entries()) {
      if (now - (info.updatedAt || 0) > ROOM_TTL_MS || info.playerCount <= 0) {
        this.rooms.delete(code);
      }
    }
  }

  async persist() {
    const obj = {};
    for (const [k, v] of this.rooms.entries()) {
      obj[k] = v;
    }
    await this.ctx.storage.put('rooms', obj);
  }

  async fetch(request) {
    await this.ensureLoaded();
    const url = new URL(request.url);

    if (request.method === 'GET' && url.pathname === '/list') {
      this.prune();
      const list = Array.from(this.rooms.values())
        .filter((r) => r.isPublic && r.playerCount > 0)
        .sort((a, b) => {
          if (a.status === 'lobby' && b.status !== 'lobby') return -1;
          if (a.status !== 'lobby' && b.status === 'lobby') return 1;
          return (b.updatedAt || 0) - (a.updatedAt || 0);
        });
      return Response.json({ rooms: list });
    }

    if (request.method === 'POST' && url.pathname === '/upsert') {
      const body = await request.json();
      if (!body || !body.code) {
        return Response.json({ ok: false }, { status: 400 });
      }
      if (!body.isPublic || body.playerCount <= 0) {
        this.rooms.delete(body.code);
      } else {
        this.rooms.set(body.code, {
          code: body.code,
          hostName: String(body.hostName || 'Host').slice(0, 24),
          playerCount: Number(body.playerCount) || 0,
          maxPlayers: Number(body.maxPlayers) || 8,
          ruleMode: body.ruleMode === 'sprint' ? 'sprint' : 'territory',
          status: body.status || 'lobby',
          isPublic: Boolean(body.isPublic),
          updatedAt: Date.now(),
        });
      }
      this.prune();
      await this.persist();
      return Response.json({ ok: true });
    }

    return new Response('Not Found', { status: 404 });
  }
}
