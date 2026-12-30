import { GameRoom } from './game-room.js';
import { RoomDirectory } from './room-directory.js';

export { GameRoom, RoomDirectory };

const ROOM_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function randomRoomCode() {
  let code = '';
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  for (let i = 0; i < 6; i++) {
    code += ROOM_CHARS[bytes[i] % ROOM_CHARS.length];
  }
  return code;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Public room list API
    if (url.pathname === '/api/rooms' && request.method === 'GET') {
      const id = env.ROOM_DIRECTORY.idFromName('global');
      const stub = env.ROOM_DIRECTORY.get(id);
      return stub.fetch('https://directory/list');
    }

    // Create a fresh 6-char room code
    if (url.pathname === '/api/create-room' && request.method === 'POST') {
      const code = randomRoomCode();
      return Response.json({ code });
    }

    // Health check
    if (url.pathname === '/api/health') {
      return Response.json({ ok: true, service: 'wusper-letter', grid: '64x64' });
    }

    // WebSocket room connection: /ws/room/:code
    if (url.pathname.startsWith('/ws/room/')) {
      const rawCode = url.pathname.slice('/ws/room/'.length).replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      if (rawCode.length < 4 || rawCode.length > 10) {
        return new Response('Invalid room code', { status: 400 });
      }
      const id = env.GAME_ROOM.idFromName(rawCode);
      const stub = env.GAME_ROOM.get(id);
      const forwardUrl = new URL(request.url);
      forwardUrl.searchParams.set('code', rawCode);
      return stub.fetch(new Request(forwardUrl.toString(), request));
    }

    // Static assets (index.html, css, js, webp assets, dictionary)
    return env.ASSETS.fetch(request);
  },
};
