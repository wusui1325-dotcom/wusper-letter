import { GRID_SIZE, MAX_WORD_LEN } from './board-gen.js?v=20261230.2';
import { sound } from './sound.js?v=20261230.2';

const BASE_CELL = 46; // Logical pixels per cell at zoom = 1.0
const RULER_SIZE = 24;
const MIN_ZOOM = 0.28;
const MAX_ZOOM = 1.85;

function hexToRgba(hex, alpha) {
  const h = (hex || '#B84A39').replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const num = parseInt(full, 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export class CanvasBoard {
  constructor(canvas, minimapCanvas, callbacks = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.minimap = minimapCanvas;
    this.miniCtx = minimapCanvas ? minimapCanvas.getContext('2d') : null;
    this.callbacks = callbacks;

    this.grid = null;
    this.active = false; // Whether swiping is allowed right now
    this.toolMode = 'select'; // 'select' | 'pan' (for single-finger touch toggle)
    this.myColor = '#B84A39';

    // Camera state (world center at board center initially)
    this.zoom = 1.0;
    this.camX = (GRID_SIZE * BASE_CELL) / 2;
    this.camY = (GRID_SIZE * BASE_CELL) / 2;

    // Claimed words rendered on board: array of { r0, c0, r1, c1, color, word, playerId }
    this.claimed = [];
    // Floating score animations: { x, y, text, color, bornAt }
    this.floaters = [];
    // Opponent cursors on minimap: Map<playerId, { r, c, color, name, ts }>
    this.opponents = new Map();

    // Pointer / gesture state
    this.pointers = new Map();
    this.isSwiping = false;
    this.isPanning = false;
    this.spaceDown = false;
    this.panStartX = 0;
    this.panStartY = 0;
    this.panCamStartX = 0;
    this.panCamStartY = 0;
    this.pinchDistStart = 0;
    this.pinchZoomStart = 1;
    this.pinchMidStart = null;

    // Current swipe selection
    this.selStart = null; // { r, c }
    this.selEnd = null;   // { r, c }
    this.selCells = [];
    this.selWord = '';
    this.selIsDiag = false;
    this.lastPointerScreen = null;

    // Keyboard pan state
    this.keysDown = new Set();
    this.lastViewportPing = 0;

    // Paper texture pattern (optional loaded image)
    this.paperImg = null;
    const img = new Image();
    img.src = '/assets/desk-texture.webp?v=20261230.2';
    img.onload = () => {
      this.paperImg = img;
    };

    this.rafId = null;
    this.bindEvents();
    this.resize();
    this.startLoop();
  }

  setGrid(grid) {
    this.grid = grid;
    this.claimed = [];
    this.floaters = [];
    this.opponents.clear();
    this.clearSelection();
    this.centerCamera(1.0);
  }

  setActive(isActive) {
    this.active = Boolean(isActive);
    if (!this.active) {
      this.clearSelection();
    }
  }

  setMyColor(color) {
    this.myColor = color || '#B84A39';
  }

  setToolMode(mode) {
    this.toolMode = mode === 'pan' ? 'pan' : 'select';
    this.canvas.style.cursor = this.toolMode === 'pan' ? 'grab' : 'crosshair';
  }

  addClaim(claim) {
    this.claimed.push(claim);
    if (claim.points) {
      const midR = (claim.r0 + claim.r1) / 2 + 0.5;
      const midC = (claim.c0 + claim.c1) / 2 + 0.5;
      this.floaters.push({
        wx: midC * BASE_CELL,
        wy: midR * BASE_CELL,
        text: `${claim.word} +${claim.points}`,
        color: claim.color || this.myColor,
        bornAt: performance.now(),
      });
    }
  }

  setClaims(claims) {
    this.claimed = Array.isArray(claims) ? claims.slice() : [];
  }

  updateOpponentCursor(playerId, r, c, color, name) {
    this.opponents.set(playerId, { r, c, color, name, ts: performance.now() });
  }

  centerCamera(targetZoom = 1.0) {
    this.zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, targetZoom));
    this.camX = (GRID_SIZE * BASE_CELL) / 2;
    this.camY = (GRID_SIZE * BASE_CELL) / 2;
    this.clampCamera();
  }

  adjustZoom(factor, screenX = null, screenY = null) {
    const rect = this.canvas.getBoundingClientRect();
    const sx = screenX !== null ? screenX : rect.width / 2;
    const sy = screenY !== null ? screenY : rect.height / 2;

    const before = this.screenToWorld(sx, sy);
    const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, this.zoom * factor));
    this.zoom = nextZoom;

    const cx = rect.width / 2;
    const cy = rect.height / 2;
    this.camX = before.wx - (sx - cx) / this.zoom;
    this.camY = before.wy - (sy - cy) / this.zoom;
    this.clampCamera();
  }

  clampCamera() {
    const boardPx = GRID_SIZE * BASE_CELL;
    const margin = BASE_CELL * 3;
    this.camX = Math.max(-margin, Math.min(boardPx + margin, this.camX));
    this.camY = Math.max(-margin, Math.min(boardPx + margin, this.camY));
  }

  screenToWorld(sx, sy) {
    const rect = this.canvas.getBoundingClientRect();
    const cx = rect.width / 2;
    const cy = rect.height / 2;
    return {
      wx: this.camX + (sx - cx) / this.zoom,
      wy: this.camY + (sy - cy) / this.zoom,
    };
  }

  worldToScreen(wx, wy) {
    const rect = this.canvas.getBoundingClientRect();
    const cx = rect.width / 2;
    const cy = rect.height / 2;
    return {
      sx: cx + (wx - this.camX) * this.zoom,
      sy: cy + (wy - this.camY) * this.zoom,
    };
  }

  screenToCell(sx, sy) {
    const { wx, wy } = this.screenToWorld(sx, sy);
    const c = Math.floor(wx / BASE_CELL);
    const r = Math.floor(wy / BASE_CELL);
    if (r < 0 || r >= GRID_SIZE || c < 0 || c >= GRID_SIZE) return null;
    return { r, c };
  }

  clearSelection() {
    this.isSwiping = false;
    this.selStart = null;
    this.selEnd = null;
    this.selCells = [];
    this.selWord = '';
    this.selIsDiag = false;
    this.lastPointerScreen = null;
    if (this.callbacks.onSelectionChange) {
      this.callbacks.onSelectionChange('', false, 0);
    }
  }

  updateSwipeToScreen(sx, sy) {
    if (!this.selStart || !this.grid) return;
    const { wx, wy } = this.screenToWorld(sx, sy);
    const startWx = (this.selStart.c + 0.5) * BASE_CELL;
    const startWy = (this.selStart.r + 0.5) * BASE_CELL;
    const dx = wx - startWx;
    const dy = wy - startWy;
    const dist = Math.hypot(dx, dy);

    let dr = 0;
    let dc = 0;
    let steps = 0;

    if (dist > BASE_CELL * 0.38) {
      // Snap angle to nearest 45-degree octant
      const angle = Math.atan2(dy, dx);
      const octant = Math.round(angle / (Math.PI / 4));
      const normOct = ((octant % 8) + 8) % 8;
      const dirs = [
        [0, 1],   // 0: E
        [1, 1],   // 1: SE
        [1, 0],   // 2: S
        [1, -1],  // 3: SW
        [0, -1],  // 4: W
        [-1, -1], // 5: NW
        [-1, 0],  // 6: N
        [-1, 1],  // 7: NE
      ];
      [dr, dc] = dirs[normOct];

      // Project vector onto unit direction vector
      const ux = dc / Math.hypot(dr, dc);
      const uy = dr / Math.hypot(dr, dc);
      const proj = dx * ux + dy * uy;
      const stepPx = BASE_CELL * Math.hypot(dr, dc);
      steps = Math.max(0, Math.min(MAX_WORD_LEN - 1, Math.round(proj / stepPx)));
    }

    // Clamp steps to grid boundaries
    while (steps > 0) {
      const rr = this.selStart.r + dr * steps;
      const cc = this.selStart.c + dc * steps;
      if (rr >= 0 && rr < GRID_SIZE && cc >= 0 && cc < GRID_SIZE) break;
      steps--;
    }

    const endR = this.selStart.r + dr * steps;
    const endC = this.selStart.c + dc * steps;

    if (this.selEnd && this.selEnd.r === endR && this.selEnd.c === endC) {
      return;
    }

    this.selEnd = { r: endR, c: endC };
    const cells = [];
    let word = '';
    for (let k = 0; k <= steps; k++) {
      const r = this.selStart.r + dr * k;
      const c = this.selStart.c + dc * k;
      cells.push([r, c]);
      word += this.grid[r][c];
    }

    const prevLen = this.selCells.length;
    this.selCells = cells;
    this.selWord = word;
    this.selIsDiag = dr !== 0 && dc !== 0 && steps > 0;

    if (cells.length !== prevLen) {
      sound.tick(cells.length);
    }

    if (this.callbacks.onSelectionChange) {
      this.callbacks.onSelectionChange(word, this.selIsDiag, cells.length);
    }
  }

  resize() {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const rect = parent.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.max(1, Math.floor(rect.width * dpr));
    this.canvas.height = Math.max(1, Math.floor(rect.height * dpr));
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    if (this.minimap && this.miniCtx) {
      const mSize = 148;
      this.minimap.width = Math.floor(mSize * dpr);
      this.minimap.height = Math.floor(mSize * dpr);
      this.miniCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  bindEvents() {
    window.addEventListener('resize', () => this.resize());

    // Prevent context menu on right-click pan
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    // Wheel zoom
    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const rect = this.canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        const factor = e.deltaY < 0 ? 1.12 : 0.89;
        this.adjustZoom(factor, sx, sy);
      },
      { passive: false }
    );

    // Pointer events (unified mouse + touch)
    this.canvas.addEventListener('pointerdown', (e) => {
      this.canvas.setPointerCapture(e.pointerId);
      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      this.pointers.set(e.pointerId, { sx, sy });

      // Two-finger pinch/pan gesture
      if (this.pointers.size === 2) {
        this.clearSelection();
        this.isPanning = false;
        const pts = Array.from(this.pointers.values());
        this.pinchDistStart = Math.hypot(pts[0].sx - pts[1].sx, pts[0].sy - pts[1].sy);
        this.pinchZoomStart = this.zoom;
        this.pinchMidStart = {
          sx: (pts[0].sx + pts[1].sx) / 2,
          sy: (pts[0].sy + pts[1].sy) / 2,
        };
        this.panCamStartX = this.camX;
        this.panCamStartY = this.camY;
        return;
      }

      const wantPan =
        e.button === 1 ||
        e.button === 2 ||
        this.spaceDown ||
        this.toolMode === 'pan' ||
        !this.active;

      if (wantPan) {
        this.isPanning = true;
        this.panStartX = sx;
        this.panStartY = sy;
        this.panCamStartX = this.camX;
        this.panCamStartY = this.camY;
        this.canvas.style.cursor = 'grabbing';
        return;
      }

      // Swipe selection start
      const cell = this.screenToCell(sx, sy);
      if (!cell || !this.grid) return;
      this.isSwiping = true;
      this.selStart = cell;
      this.selEnd = cell;
      this.selCells = [[cell.r, cell.c]];
      this.selWord = this.grid[cell.r][cell.c];
      this.selIsDiag = false;
      this.lastPointerScreen = { sx, sy };
      sound.tick(1);
      if (this.callbacks.onSelectionChange) {
        this.callbacks.onSelectionChange(this.selWord, false, 1);
      }
    });

    this.canvas.addEventListener('pointermove', (e) => {
      if (!this.pointers.has(e.pointerId)) return;
      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      this.pointers.set(e.pointerId, { sx, sy });

      // Pinch zoom + 2-finger pan
      if (this.pointers.size === 2 && this.pinchDistStart > 0) {
        const pts = Array.from(this.pointers.values());
        const dist = Math.hypot(pts[0].sx - pts[1].sx, pts[0].sy - pts[1].sy);
        const mid = {
          sx: (pts[0].sx + pts[1].sx) / 2,
          sy: (pts[0].sy + pts[1].sy) / 2,
        };
        const ratio = dist / this.pinchDistStart;
        this.zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, this.pinchZoomStart * ratio));
        this.camX = this.panCamStartX - (mid.sx - this.pinchMidStart.sx) / this.zoom;
        this.camY = this.panCamStartY - (mid.sy - this.pinchMidStart.sy) / this.zoom;
        this.clampCamera();
        return;
      }

      if (this.isPanning) {
        this.camX = this.panCamStartX - (sx - this.panStartX) / this.zoom;
        this.camY = this.panCamStartY - (sy - this.panStartY) / this.zoom;
        this.clampCamera();
        return;
      }

      if (this.isSwiping) {
        this.lastPointerScreen = { sx, sy };
        this.updateSwipeToScreen(sx, sy);
      }
    });

    const handlePointerEnd = (e) => {
      this.pointers.delete(e.pointerId);
      if (this.pointers.size < 2) {
        this.pinchDistStart = 0;
      }
      if (this.isPanning && this.pointers.size === 0) {
        this.isPanning = false;
        this.canvas.style.cursor = this.toolMode === 'pan' || this.spaceDown ? 'grab' : 'crosshair';
      }
      if (this.isSwiping && this.pointers.size === 0) {
        const start = this.selStart;
        const end = this.selEnd;
        const word = this.selWord;
        const isDiag = this.selIsDiag;
        this.clearSelection();
        if (start && end && this.active && this.callbacks.onCommitSelection) {
          this.callbacks.onCommitSelection({
            r0: start.r,
            c0: start.c,
            r1: end.r,
            c1: end.c,
            word,
            isDiagonal: isDiag,
          });
        }
      }
    };

    this.canvas.addEventListener('pointerup', handlePointerEnd);
    this.canvas.addEventListener('pointercancel', handlePointerEnd);

    // Keyboard pan + spacebar drag
    window.addEventListener('keydown', (e) => {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
      if (e.code === 'Space') {
        this.spaceDown = true;
        if (!this.isPanning) this.canvas.style.cursor = 'grab';
      }
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'KeyW', 'KeyA', 'KeyS', 'KeyD'].includes(e.code)) {
        this.keysDown.add(e.code);
      }
      if (e.code === 'KeyC') {
        this.centerCamera(1.0);
      }
    });

    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') {
        this.spaceDown = false;
        if (!this.isPanning) {
          this.canvas.style.cursor = this.toolMode === 'pan' ? 'grab' : 'crosshair';
        }
      }
      this.keysDown.delete(e.code);
    });

    // Mini-map click / drag navigation
    if (this.minimap) {
      let miniDragging = false;
      const moveCameraFromMini = (e) => {
        const rect = this.minimap.getBoundingClientRect();
        const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
        this.camX = nx * GRID_SIZE * BASE_CELL;
        this.camY = ny * GRID_SIZE * BASE_CELL;
        this.clampCamera();
      };
      this.minimap.addEventListener('pointerdown', (e) => {
        miniDragging = true;
        this.minimap.setPointerCapture(e.pointerId);
        moveCameraFromMini(e);
      });
      this.minimap.addEventListener('pointermove', (e) => {
        if (miniDragging) moveCameraFromMini(e);
      });
      this.minimap.addEventListener('pointerup', () => {
        miniDragging = false;
      });
      this.minimap.addEventListener('pointercancel', () => {
        miniDragging = false;
      });
    }
  }

  startLoop() {
    let lastTs = performance.now();
    const step = (ts) => {
      const dt = Math.min(0.05, (ts - lastTs) / 1000);
      lastTs = ts;
      this.tickCamera(dt, ts);
      this.render(ts);
      this.renderMinimap(ts);
      this.rafId = requestAnimationFrame(step);
    };
    this.rafId = requestAnimationFrame(step);
  }

  tickCamera(dt, ts) {
    // Keyboard smooth panning
    const speed = (520 / this.zoom) * dt;
    let moved = false;
    if (this.keysDown.has('ArrowLeft') || this.keysDown.has('KeyA')) {
      this.camX -= speed;
      moved = true;
    }
    if (this.keysDown.has('ArrowRight') || this.keysDown.has('KeyD')) {
      this.camX += speed;
      moved = true;
    }
    if (this.keysDown.has('ArrowUp') || this.keysDown.has('KeyW')) {
      this.camY -= speed;
      moved = true;
    }
    if (this.keysDown.has('ArrowDown') || this.keysDown.has('KeyS')) {
      this.camY += speed;
      moved = true;
    }

    // Gentle edge auto-pan while swiping a long word near viewport edge
    if (this.isSwiping && this.lastPointerScreen) {
      const rect = this.canvas.getBoundingClientRect();
      const edge = 46;
      const panRate = (260 / this.zoom) * dt;
      if (this.lastPointerScreen.sx < edge) {
        this.camX -= panRate;
        moved = true;
      } else if (this.lastPointerScreen.sx > rect.width - edge) {
        this.camX += panRate;
        moved = true;
      }
      if (this.lastPointerScreen.sy < edge) {
        this.camY -= panRate;
        moved = true;
      } else if (this.lastPointerScreen.sy > rect.height - edge) {
        this.camY += panRate;
        moved = true;
      }
      if (moved) {
        this.clampCamera();
        this.updateSwipeToScreen(this.lastPointerScreen.sx, this.lastPointerScreen.sy);
      }
    } else if (moved) {
      this.clampCamera();
    }

    // Periodic viewport sector ping for multiplayer minimap presence
    if (this.active && this.callbacks.onViewportMove && ts - this.lastViewportPing > 650) {
      this.lastViewportPing = ts;
      const centerR = Math.max(0, Math.min(63, Math.floor(this.camY / BASE_CELL)));
      const centerC = Math.max(0, Math.min(63, Math.floor(this.camX / BASE_CELL)));
      this.callbacks.onViewportMove(centerR, centerC);
    }
  }

  render(ts) {
    const ctx = this.ctx;
    const rect = this.canvas.getBoundingClientRect();
    const w = rect.width;
    const h = rect.height;

    // Warm desk surface backdrop
    ctx.fillStyle = '#E8DFCF';
    ctx.fillRect(0, 0, w, h);

    if (!this.grid) return;

    const boardPx = GRID_SIZE * BASE_CELL;
    const cx = w / 2;
    const cy = h / 2;

    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(this.zoom, this.zoom);
    ctx.translate(-this.camX, -this.camY);

    // Paper sheet shadow & warm ivory surface
    ctx.shadowColor = 'rgba(30, 24, 18, 0.16)';
    ctx.shadowBlur = 24 / this.zoom;
    ctx.shadowOffsetY = 6 / this.zoom;
    ctx.fillStyle = '#FAF6EE';
    ctx.fillRect(0, 0, boardPx, boardPx);
    ctx.shadowColor = 'transparent';

    // Outer engraved double border
    ctx.strokeStyle = '#8C7A64';
    ctx.lineWidth = 2.5 / this.zoom;
    ctx.strokeRect(-4, -4, boardPx + 8, boardPx + 8);
    ctx.strokeStyle = '#2B241D';
    ctx.lineWidth = 1.5 / this.zoom;
    ctx.strokeRect(0, 0, boardPx, boardPx);

    // Compute visible cell bounds for 60fps culling
    const topLeft = this.screenToWorld(0, 0);
    const botRight = this.screenToWorld(w, h);
    const minC = Math.max(0, Math.floor(topLeft.wx / BASE_CELL) - 1);
    const maxC = Math.min(GRID_SIZE - 1, Math.ceil(botRight.wx / BASE_CELL) + 1);
    const minR = Math.max(0, Math.floor(topLeft.wy / BASE_CELL) - 1);
    const maxR = Math.min(GRID_SIZE - 1, Math.ceil(botRight.wy / BASE_CELL) + 1);

    // Subtle 8x8 sector shading for spatial orientation on the 64x64 grid
    ctx.fillStyle = 'rgba(176, 125, 59, 0.045)';
    for (let sr = 0; sr < 8; sr++) {
      for (let sc = 0; sc < 8; sc++) {
        if ((sr + sc) % 2 === 1) {
          ctx.fillRect(sc * 8 * BASE_CELL, sr * 8 * BASE_CELL, 8 * BASE_CELL, 8 * BASE_CELL);
        }
      }
    }

    // Hairline cell grid
    ctx.beginPath();
    ctx.strokeStyle = '#DDD2C0';
    ctx.lineWidth = 1 / this.zoom;
    for (let c = minC; c <= maxC + 1; c++) {
      const x = c * BASE_CELL;
      ctx.moveTo(x, minR * BASE_CELL);
      ctx.lineTo(x, (maxR + 1) * BASE_CELL);
    }
    for (let r = minR; r <= maxR + 1; r++) {
      const y = r * BASE_CELL;
      ctx.moveTo(minC * BASE_CELL, y);
      ctx.lineTo((maxC + 1) * BASE_CELL, y);
    }
    ctx.stroke();

    // Slightly stronger 8-cell sector divider lines
    ctx.beginPath();
    ctx.strokeStyle = '#C5B69E';
    ctx.lineWidth = 1.4 / this.zoom;
    for (let s = 8; s < GRID_SIZE; s += 8) {
      const p = s * BASE_CELL;
      ctx.moveTo(p, 0);
      ctx.lineTo(p, boardPx);
      ctx.moveTo(0, p);
      ctx.lineTo(boardPx, p);
    }
    ctx.stroke();

    // Draw claimed word highlighter bands
    ctx.lineCap = 'round';
    for (let i = 0; i < this.claimed.length; i++) {
      const cl = this.claimed[i];
      const x0 = (cl.c0 + 0.5) * BASE_CELL;
      const y0 = (cl.r0 + 0.5) * BASE_CELL;
      const x1 = (cl.c1 + 0.5) * BASE_CELL;
      const y1 = (cl.r1 + 0.5) * BASE_CELL;

      ctx.beginPath();
      ctx.strokeStyle = hexToRgba(cl.color, 0.28);
      ctx.lineWidth = BASE_CELL * 0.68;
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();

      ctx.beginPath();
      ctx.strokeStyle = hexToRgba(cl.color, 0.65);
      ctx.lineWidth = 2 / this.zoom;
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }

    // Draw active swipe selection band
    if (this.isSwiping && this.selStart && this.selEnd) {
      const x0 = (this.selStart.c + 0.5) * BASE_CELL;
      const y0 = (this.selStart.r + 0.5) * BASE_CELL;
      const x1 = (this.selEnd.c + 0.5) * BASE_CELL;
      const y1 = (this.selEnd.r + 0.5) * BASE_CELL;

      ctx.beginPath();
      ctx.strokeStyle = hexToRgba(this.myColor, 0.34);
      ctx.lineWidth = BASE_CELL * 0.78;
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();

      // Subtle cell frame highlights along selected path
      ctx.strokeStyle = hexToRgba(this.myColor, 0.85);
      ctx.lineWidth = 2 / this.zoom;
      for (const [r, c] of this.selCells) {
        ctx.strokeRect(c * BASE_CELL + 2, r * BASE_CELL + 2, BASE_CELL - 4, BASE_CELL - 4);
      }
    }

    // Draw uppercase letters (only when cells are legible; fade cleanly if zoomed far out)
    const screenCellPx = BASE_CELL * this.zoom;
    if (screenCellPx >= 11) {
      const fontSize = Math.round(BASE_CELL * 0.54);
      ctx.font = `600 ${fontSize}px "IBM Plex Mono", "Georgia", monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      const selectedSet = new Set(this.selCells.map(([r, c]) => r * 64 + c));

      for (let r = minR; r <= maxR; r++) {
        const y = (r + 0.52) * BASE_CELL;
        for (let c = minC; c <= maxC; c++) {
          const x = (c + 0.5) * BASE_CELL;
          const isSel = selectedSet.has(r * 64 + c);
          ctx.fillStyle = isSel ? '#14100C' : '#26201A';
          ctx.fillText(this.grid[r][c], x, y);
        }
      }
    }

    // Floating score badges
    const aliveFloaters = [];
    for (const fl of this.floaters) {
      const age = (ts - fl.bornAt) / 1000;
      if (age > 1.35) continue;
      aliveFloaters.push(fl);
      const alpha = Math.max(0, 1 - age / 1.35);
      const lift = age * 42;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.font = `700 ${Math.round(16 / Math.min(this.zoom, 1.1))}px "DM Sans", sans-serif`;
      const metrics = ctx.measureText(fl.text);
      const padX = 10 / this.zoom;
      const boxW = metrics.width + padX * 2;
      const boxH = 26 / this.zoom;
      const bx = fl.wx - boxW / 2;
      const by = fl.wy - lift - boxH / 2;

      ctx.fillStyle = '#FAF6EE';
      ctx.strokeStyle = fl.color;
      ctx.lineWidth = 1.6 / this.zoom;
      ctx.beginPath();
      ctx.roundRect(bx, by, boxW, boxH, 4 / this.zoom);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = fl.color;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(fl.text, fl.wx, fl.wy - lift);
      ctx.restore();
    }
    this.floaters = aliveFloaters;

    ctx.restore();

    // Draw crisp fixed coordinate rulers along top and left edge
    this.renderRulers(ctx, w, h, minR, maxR, minC, maxC);
  }

  renderRulers(ctx, w, h, minR, maxR, minC, maxC) {
    ctx.save();
    ctx.fillStyle = 'rgba(244, 238, 226, 0.92)';
    ctx.fillRect(0, 0, w, RULER_SIZE);
    ctx.fillRect(0, 0, RULER_SIZE, h);

    ctx.strokeStyle = '#CFC3AE';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, RULER_SIZE);
    ctx.lineTo(w, RULER_SIZE);
    ctx.moveTo(RULER_SIZE, 0);
    ctx.lineTo(RULER_SIZE, h);
    ctx.stroke();

    ctx.fillStyle = '#6E6254';
    ctx.font = '500 10px "IBM Plex Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const step = this.zoom < 0.55 ? 4 : this.zoom < 0.85 ? 2 : 1;

    for (let c = minC; c <= maxC; c++) {
      if (c % step !== 0) continue;
      const { sx } = this.worldToScreen((c + 0.5) * BASE_CELL, 0);
      if (sx > RULER_SIZE + 8 && sx < w - 8) {
        ctx.fillText(String(c + 1), sx, RULER_SIZE / 2);
      }
    }

    for (let r = minR; r <= maxR; r++) {
      if (r % step !== 0) continue;
      const { sy } = this.worldToScreen(0, (r + 0.5) * BASE_CELL);
      if (sy > RULER_SIZE + 8 && sy < h - 8) {
        ctx.fillText(String(r + 1), RULER_SIZE / 2, sy);
      }
    }

    // Corner square
    ctx.fillStyle = '#EDE4D3';
    ctx.fillRect(0, 0, RULER_SIZE, RULER_SIZE);
    ctx.fillStyle = '#5C4F40';
    ctx.font = '600 9px "IBM Plex Mono", monospace';
    ctx.fillText('64', RULER_SIZE / 2, RULER_SIZE / 2);
    ctx.restore();
  }

  renderMinimap(ts) {
    if (!this.miniCtx || !this.grid) return;
    const ctx = this.miniCtx;
    const size = 148;
    const cell = size / GRID_SIZE;

    ctx.fillStyle = '#F7F1E4';
    ctx.fillRect(0, 0, size, size);

    // 8x8 sector grid on minimap
    ctx.strokeStyle = 'rgba(140, 122, 100, 0.25)';
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    for (let s = 8; s < GRID_SIZE; s += 8) {
      const p = s * cell;
      ctx.moveTo(p, 0);
      ctx.lineTo(p, size);
      ctx.moveTo(0, p);
      ctx.lineTo(size, p);
    }
    ctx.stroke();

    // Claimed words on minimap
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(2, cell * 1.1);
    for (const cl of this.claimed) {
      ctx.beginPath();
      ctx.strokeStyle = cl.color || '#B84A39';
      ctx.moveTo((cl.c0 + 0.5) * cell, (cl.r0 + 0.5) * cell);
      ctx.lineTo((cl.c1 + 0.5) * cell, (cl.r1 + 0.5) * cell);
      ctx.stroke();
    }

    // Opponent live presence dots
    for (const [pid, opp] of this.opponents.entries()) {
      if (ts - opp.ts > 12000) {
        this.opponents.delete(pid);
        continue;
      }
      ctx.beginPath();
      ctx.fillStyle = opp.color || '#2E5266';
      ctx.arc((opp.c + 0.5) * cell, (opp.r + 0.5) * cell, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#FAF6EE';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // Current viewport frame
    const rect = this.canvas.getBoundingClientRect();
    const tl = this.screenToWorld(0, 0);
    const br = this.screenToWorld(rect.width, rect.height);
    const vx = (tl.wx / (GRID_SIZE * BASE_CELL)) * size;
    const vy = (tl.wy / (GRID_SIZE * BASE_CELL)) * size;
    const vw = ((br.wx - tl.wx) / (GRID_SIZE * BASE_CELL)) * size;
    const vh = ((br.wy - tl.wy) / (GRID_SIZE * BASE_CELL)) * size;

    ctx.strokeStyle = '#1E1A16';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(vx, vy, vw, vh);
    ctx.fillStyle = 'rgba(30, 26, 22, 0.08)';
    ctx.fillRect(vx, vy, vw, vh);
  }
}
