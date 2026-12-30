// WebSocket client for Wusper Letter multiplayer rooms

export class MultiplayerClient {
  constructor(handlers = {}) {
    this.handlers = handlers;
    this.ws = null;
    this.roomCode = null;
    this.playerId = null;
    this.pingTimer = null;
  }

  async fetchPublicRooms() {
    const res = await fetch('/api/rooms', { cache: 'no-store' });
    if (!res.ok) return [];
    const data = await res.json();
    return data.rooms || [];
  }

  async createRoomCode() {
    const res = await fetch('/api/create-room', { method: 'POST' });
    if (!res.ok) throw new Error('Could not create room');
    const data = await res.json();
    return data.code;
  }

  connect(roomCode, profile) {
    this.disconnect();
    this.roomCode = roomCode.toUpperCase();
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${location.host}/ws/room/${encodeURIComponent(this.roomCode)}`;
    this.ws = new WebSocket(wsUrl);

    this.ws.addEventListener('open', () => {
      this.send({
        type: 'join',
        name: profile.name,
        avatar: profile.avatar,
        isPublic: profile.isPublic,
        ruleMode: profile.ruleMode,
      });
      this.pingTimer = setInterval(() => {
        this.send({ type: 'ping' });
      }, 20000);
    });

    this.ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (msg.type === 'welcome') {
        this.playerId = msg.playerId;
      }
      if (this.handlers.onMessage) {
        this.handlers.onMessage(msg);
      }
    });

    this.ws.addEventListener('close', () => {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
      if (this.handlers.onClose) {
        this.handlers.onClose();
      }
    });

    this.ws.addEventListener('error', () => {
      if (this.handlers.onError) {
        this.handlers.onError('Connection interrupted.');
      }
    });
  }

  send(payload) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  disconnect() {
    clearInterval(this.pingTimer);
    this.pingTimer = null;
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore
      }
      this.ws = null;
    }
    this.roomCode = null;
    this.playerId = null;
  }
}
