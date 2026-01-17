#!/usr/bin/env node
/**
 * Terminal Roguelike (Node.js)
 * -----------------------------------------
 * Single-file game you can run with:
 *   node roguelike.js
 *
 * Controls:
 *   WASD / Arrow Keys  : Move
 *   .                 : Wait
 *   g                 : Pick up
 *   i                 : Inventory
 *   e                 : Equip / Use (from inventory menu)
 *   d                 : Drop (from inventory menu)
 *   l                 : Look (toggle cursor + examine tiles)
 *   m                 : Map legend
 *   ? / h             : Help
 *   s                 : Save
 *   o                 : Load
 *   q                 : Quit
 *
 * Goal:
 *   Descend floors, survive, find the "Crown of Static" on deeper levels.
 *
 * Notes:
 * - This is intentionally long and "overbuilt" for a terminal toy game.
 * - No external deps.
 */

"use strict";

const fs = require("fs");
const path = require("path");
const os = require("os");
const readline = require("readline");

// ------------------------------------------------------------
// Utils
// ------------------------------------------------------------

const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
const randInt = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const chance = (p) => Math.random() < p;
const pick = (arr) => arr[randInt(0, arr.length - 1)];
const nowISO = () => new Date().toISOString();

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function padRight(s, n) {
  s = String(s);
  if (s.length >= n) return s;
  return s + " ".repeat(n - s.length);
}

function padLeft(s, n) {
  s = String(s);
  if (s.length >= n) return s;
  return " ".repeat(n - s.length) + s;
}

function formatBar(current, max, width = 18, fill = "█", empty = "░") {
  const c = clamp(current, 0, max);
  const ratio = max <= 0 ? 0 : c / max;
  const filled = Math.round(ratio * width);
  return fill.repeat(filled) + empty.repeat(width - filled);
}

// Manhattan distance
function manhattan(ax, ay, bx, by) {
  return Math.abs(ax - bx) + Math.abs(ay - by);
}

function keyOf(x, y) {
  return `${x},${y}`;
}

// ------------------------------------------------------------
// Terminal rendering helpers
// ------------------------------------------------------------

const TERM = {
  clear() {
    process.stdout.write("\x1b[2J\x1b[H");
  },
  hideCursor() {
    process.stdout.write("\x1b[?25l");
  },
  showCursor() {
    process.stdout.write("\x1b[?25h");
  },
  moveTo(row, col) {
    process.stdout.write(`\x1b[${row};${col}H`);
  },
  reset() {
    process.stdout.write("\x1b[0m");
  },
  bold(s) {
    return `\x1b[1m${s}\x1b[22m`;
  },
  dim(s) {
    return `\x1b[2m${s}\x1b[22m`;
  },
  red(s) {
    return `\x1b[31m${s}\x1b[0m`;
  },
  green(s) {
    return `\x1b[32m${s}\x1b[0m`;
  },
  yellow(s) {
    return `\x1b[33m${s}\x1b[0m`;
  },
  blue(s) {
    return `\x1b[34m${s}\x1b[0m`;
  },
  magenta(s) {
    return `\x1b[35m${s}\x1b[0m`;
  },
  cyan(s) {
    return `\x1b[36m${s}\x1b[0m`;
  },
  gray(s) {
    return `\x1b[90m${s}\x1b[0m`;
  },
};

// ------------------------------------------------------------
// Game constants
// ------------------------------------------------------------

const GAME = {
  title: "STATIC CROWN",
  version: "1.0.0",
  author: "ChatGPT",
  saveDir: path.join(os.homedir(), ".static-crown"),
  saveFile: () => path.join(GAME.saveDir, "save.json"),

  mapWidth: 60,
  mapHeight: 24,
  uiHeight: 10,

  maxRooms: 12,
  roomMin: 5,
  roomMax: 12,

  fovRadius: 10,

  maxLogLines: 8,

  // progress
  crownDepth: 7, // deeper = harder; crown appears at this depth

  // symbols
  tiles: {
    WALL: "#",
    FLOOR: ".",
    DOOR: "+",
    STAIRS_DOWN: ">",
    STAIRS_UP: "<",
    UNKNOWN: " ",
  },

  // entity symbols
  symbols: {
    PLAYER: "@",
    RAT: "r",
    GOBLIN: "g",
    SKELETON: "s",
    SLIME: "j",
    WISP: "w",
    BOSS: "B",
  },

  // item symbols
  itemSymbols: {
    POTION: "!",
    SCROLL: "?",
    WEAPON: ")",
    ARMOR: "[",
    FOOD: "%",
    TREASURE: "$",
  },
};

// ------------------------------------------------------------
// Data: items, monsters, generation tables
// ------------------------------------------------------------

const Items = {
  weaponTemplates: [
    { name: "Rusty Dagger", minDmg: 1, maxDmg: 4, hit: 5, value: 4 },
    { name: "Short Sword", minDmg: 2, maxDmg: 6, hit: 7, value: 10 },
    { name: "Hooked Spear", minDmg: 2, maxDmg: 7, hit: 6, value: 12 },
    { name: "Cracked Mace", minDmg: 3, maxDmg: 8, hit: 6, value: 14 },
    { name: "Edge of Static", minDmg: 5, maxDmg: 11, hit: 8, value: 40 },
  ],
  armorTemplates: [
    { name: "Torn Cloak", ac: 1, value: 4 },
    { name: "Leather Vest", ac: 2, value: 9 },
    { name: "Chain Shirt", ac: 3, value: 18 },
    { name: "Iron Cuirass", ac: 4, value: 28 },
    { name: "Mirror Plate", ac: 6, value: 55 },
  ],
  foodTemplates: [
    { name: "Stale Bread", heal: 3, value: 2 },
    { name: "Dried Meat", heal: 6, value: 5 },
    { name: "Glowing Mushroom", heal: 4, value: 4, effect: "regen" },
  ],
  potionTemplates: [
    { name: "Potion of Mending", heal: 12, value: 12 },
    { name: "Potion of Might", heal: 0, value: 14, buff: { str: +2, turns: 20 } },
    { name: "Potion of Speed", heal: 0, value: 15, buff: { agi: +2, turns: 20 } },
  ],
  scrollTemplates: [
    { name: "Scroll of Sparks", value: 10, spell: "sparks" },
    { name: "Scroll of Frost", value: 12, spell: "frost" },
    { name: "Scroll of Blink", value: 14, spell: "blink" },
  ],
  treasureTemplates: [
    { name: "Tarnished Coin", value: 3 },
    { name: "Silver Locket", value: 9 },
    { name: "Gem Fragment", value: 18 },
    { name: "Crown of Static", value: 9999, special: "crown" },
  ],
};

const Monsters = {
  // hp, ac, min/max dmg, hit, ai, xp
  rat: { name: "Rat", sym: GAME.symbols.RAT, hp: 6, ac: 0, minDmg: 1, maxDmg: 2, hit: 4, ai: "swarm", xp: 4 },
  goblin: { name: "Goblin", sym: GAME.symbols.GOBLIN, hp: 12, ac: 1, minDmg: 2, maxDmg: 5, hit: 6, ai: "skirmish", xp: 9 },
  skeleton: { name: "Skeleton", sym: GAME.symbols.SKELETON, hp: 16, ac: 2, minDmg: 2, maxDmg: 6, hit: 6, ai: "guard", xp: 12 },
  slime: { name: "Slime", sym: GAME.symbols.SLIME, hp: 18, ac: 1, minDmg: 1, maxDmg: 7, hit: 5, ai: "ooze", xp: 14 },
  wisp: { name: "Wisp", sym: GAME.symbols.WISP, hp: 10, ac: 3, minDmg: 2, maxDmg: 6, hit: 7, ai: "kite", xp: 15 },

  boss: { name: "Static Guardian", sym: GAME.symbols.BOSS, hp: 60, ac: 4, minDmg: 5, maxDmg: 12, hit: 9, ai: "boss", xp: 120 },
};

const GenTables = {
  monsterByDepth(depth) {
    // depth scaling: more advanced enemies
    const pools = [
      ["rat", "rat", "rat", "goblin"],
      ["rat", "goblin", "goblin", "skeleton"],
      ["goblin", "skeleton", "slime"],
      ["skeleton", "slime", "wisp"],
      ["slime", "wisp", "wisp"],
    ];
    const idx = clamp(Math.floor((depth - 1) / 2), 0, pools.length - 1);
    return pools[idx];
  },

  itemByDepth(depth) {
    // Weighted
    const base = [
      { type: "food", w: 25 },
      { type: "potion", w: 22 },
      { type: "scroll", w: 18 },
      { type: "weapon", w: 18 },
      { type: "armor", w: 12 },
      { type: "treasure", w: 15 },
    ];
    // more treasure later
    if (depth >= 5) base.find((x) => x.type === "treasure").w += 10;
    if (depth >= 6) base.find((x) => x.type === "scroll").w += 5;
    return base;
  },
};

function weightedPick(entries) {
  const total = entries.reduce((s, e) => s + e.w, 0);
  let r = Math.random() * total;
  for (const e of entries) {
    r -= e.w;
    if (r <= 0) return e;
  }
  return entries[entries.length - 1];
}

// ------------------------------------------------------------
// Core game state classes (plain objects for easy save/load)
// ------------------------------------------------------------

function newPlayer() {
  return {
    id: "player",
    type: "player",
    name: "Jay",
    sym: GAME.symbols.PLAYER,
    x: 0,
    y: 0,
    hp: 30,
    maxHp: 30,
    ac: 1,
    str: 5,
    agi: 5,
    hit: 7,

    level: 1,
    xp: 0,
    nextXp: 20,

    gold: 0,

    // equipment slots
    equip: {
      weapon: null,
      armor: null,
    },

    // inventory
    inv: [],

    // statuses
    buffs: [], // {name, turns, ...}
    regen: 0, // regen per turn from effects
  };
}

function newMonster(id, key, x, y, depth) {
  const base = Monsters[key];
  const scale = 1 + (depth - 1) * 0.12;
  const hp = Math.round(base.hp * scale);
  return {
    id,
    type: "monster",
    key,
    name: base.name,
    sym: base.sym,
    x,
    y,
    hp,
    maxHp: hp,
    ac: base.ac + Math.floor((depth - 1) / 3),
    minDmg: base.minDmg + Math.floor((depth - 1) / 4),
    maxDmg: base.maxDmg + Math.floor((depth - 1) / 4),
    hit: base.hit + Math.floor((depth - 1) / 5),
    ai: base.ai,
    seen: false,
    asleep: chance(0.2),
    xp: Math.round(base.xp * (1 + (depth - 1) * 0.08)),
    lastKnownPlayer: null,
  };
}

function newItem(id, def, x, y) {
  return {
    id,
    type: "item",
    name: def.name,
    kind: def.kind, // potion/scroll/weapon/armor/food/treasure
    sym: def.sym,
    x,
    y,
    // stats payload
    stats: def.stats || {},
    value: def.value || 0,
    special: def.special || null,
  };
}

function makeItemFromTemplate(kind, depth) {
  if (kind === "weapon") {
    const t = Items.weaponTemplates[clamp(depth - 1, 0, Items.weaponTemplates.length - 1)];
    return { kind, name: t.name, sym: GAME.itemSymbols.WEAPON, value: t.value, stats: { minDmg: t.minDmg, maxDmg: t.maxDmg, hit: t.hit } };
  }
  if (kind === "armor") {
    const t = Items.armorTemplates[clamp(Math.floor((depth - 1) / 2), 0, Items.armorTemplates.length - 1)];
    return { kind, name: t.name, sym: GAME.itemSymbols.ARMOR, value: t.value, stats: { ac: t.ac } };
  }
  if (kind === "food") {
    const t = pick(Items.foodTemplates);
    return { kind, name: t.name, sym: GAME.itemSymbols.FOOD, value: t.value, stats: { heal: t.heal, effect: t.effect || null } };
  }
  if (kind === "potion") {
    const t = pick(Items.potionTemplates);
    return { kind, name: t.name, sym: GAME.itemSymbols.POTION, value: t.value, stats: { heal: t.heal, buff: t.buff || null } };
  }
  if (kind === "scroll") {
    const t = pick(Items.scrollTemplates);
    return { kind, name: t.name, sym: GAME.itemSymbols.SCROLL, value: t.value, stats: { spell: t.spell } };
  }
  if (kind === "treasure") {
    const t = pick(Items.treasureTemplates.slice(0, clamp(2 + depth, 2, Items.treasureTemplates.length)));
    return { kind, name: t.name, sym: GAME.itemSymbols.TREASURE, value: t.value, special: t.special || null, stats: {} };
  }
  return { kind: "treasure", name: "Mysterious Trinket", sym: "$", value: 1, stats: {} };
}

// ------------------------------------------------------------
// Map generation
// ------------------------------------------------------------

function blankMap(w, h, fill = GAME.tiles.WALL) {
  const tiles = [];
  for (let y = 0; y < h; y++) {
    const row = [];
    for (let x = 0; x < w; x++) row.push(fill);
    tiles.push(row);
  }
  return tiles;
}

function inBounds(x, y, w, h) {
  return x >= 0 && y >= 0 && x < w && y < h;
}

function rectsIntersect(a, b) {
  return !(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);
}

function carveRoom(tiles, room) {
  for (let y = room.y; y < room.y + room.h; y++) {
    for (let x = room.x; x < room.x + room.w; x++) {
      tiles[y][x] = GAME.tiles.FLOOR;
    }
  }
}

function carveH(tiles, y, x1, x2) {
  const [a, b] = x1 <= x2 ? [x1, x2] : [x2, x1];
  for (let x = a; x <= b; x++) tiles[y][x] = GAME.tiles.FLOOR;
}

function carveV(tiles, x, y1, y2) {
  const [a, b] = y1 <= y2 ? [y1, y2] : [y2, y1];
  for (let y = a; y <= b; y++) tiles[y][x] = GAME.tiles.FLOOR;
}

function roomCenter(room) {
  return { x: Math.floor(room.x + room.w / 2), y: Math.floor(room.y + room.h / 2) };
}

function generateDungeon(depth) {
  const w = GAME.mapWidth;
  const h = GAME.mapHeight;

  const tiles = blankMap(w, h, GAME.tiles.WALL);
  const rooms = [];

  for (let i = 0; i < GAME.maxRooms; i++) {
    const rw = randInt(GAME.roomMin, GAME.roomMax);
    const rh = randInt(GAME.roomMin, GAME.roomMax);
    const rx = randInt(1, w - rw - 2);
    const ry = randInt(1, h - rh - 2);

    const room = { x: rx, y: ry, w: rw, h: rh };

    let ok = true;
    for (const r of rooms) {
      // Add padding between rooms
      const pad = { x: room.x - 1, y: room.y - 1, w: room.w + 2, h: room.h + 2 };
      const rpad = { x: r.x - 1, y: r.y - 1, w: r.w + 2, h: r.h + 2 };
      if (rectsIntersect(pad, rpad)) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;

    carveRoom(tiles, room);

    if (rooms.length > 0) {
      const prev = roomCenter(rooms[rooms.length - 1]);
      const cur = roomCenter(room);

      if (chance(0.5)) {
        carveH(tiles, prev.y, prev.x, cur.x);
        carveV(tiles, cur.x, prev.y, cur.y);
      } else {
        carveV(tiles, prev.x, prev.y, cur.y);
        carveH(tiles, cur.y, prev.x, cur.x);
      }
    }

    rooms.push(room);
  }

  // Add stairs
  const start = roomCenter(rooms[0] || { x: 2, y: 2, w: 5, h: 5 });
  const end = roomCenter(rooms[rooms.length - 1] || { x: w - 7, y: h - 7, w: 5, h: 5 });

  tiles[start.y][start.x] = GAME.tiles.STAIRS_UP;
  tiles[end.y][end.x] = GAME.tiles.STAIRS_DOWN;

  // Put doors (cosmetic): where corridor meets room edge
  addDoors(tiles);

  // Guarantee outer walls
  for (let x = 0; x < w; x++) {
    tiles[0][x] = GAME.tiles.WALL;
    tiles[h - 1][x] = GAME.tiles.WALL;
  }
  for (let y = 0; y < h; y++) {
    tiles[y][0] = GAME.tiles.WALL;
    tiles[y][w - 1] = GAME.tiles.WALL;
  }

  return { tiles, rooms, start, end };
}

function addDoors(tiles) {
  const h = tiles.length;
  const w = tiles[0].length;
  const isFloor = (x, y) => inBounds(x, y, w, h) && tiles[y][x] === GAME.tiles.FLOOR;

  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      if (tiles[y][x] !== GAME.tiles.WALL) continue;

      // Door candidate: wall tile with floor on opposite sides and walls around
      const lf = isFloor(x - 1, y);
      const rf = isFloor(x + 1, y);
      const uf = isFloor(x, y - 1);
      const df = isFloor(x, y + 1);

      // horizontal corridor crossing wall
      if (lf && rf && !uf && !df && chance(0.12)) tiles[y][x] = GAME.tiles.DOOR;
      // vertical corridor
      if (uf && df && !lf && !rf && chance(0.12)) tiles[y][x] = GAME.tiles.DOOR;
    }
  }
}

// ------------------------------------------------------------
// Field of view (simple ray casting)
// ------------------------------------------------------------

function computeFOV(tiles, originX, originY, radius) {
  const h = tiles.length;
  const w = tiles[0].length;

  const visible = new Set();
  visible.add(keyOf(originX, originY));

  const blocks = (x, y) => {
    if (!inBounds(x, y, w, h)) return true;
    const t = tiles[y][x];
    return t === GAME.tiles.WALL;
  };

  // Bresenham line-of-sight
  function los(x0, y0, x1, y1) {
    let dx = Math.abs(x1 - x0);
    let dy = Math.abs(y1 - y0);
    let sx = x0 < x1 ? 1 : -1;
    let sy = y0 < y1 ? 1 : -1;
    let err = dx - dy;

    let x = x0;
    let y = y0;

    while (!(x === x1 && y === y1)) {
      // skip origin tile
      if (!(x === x0 && y === y0) && blocks(x, y)) return false;
      const e2 = 2 * err;
      if (e2 > -dy) {
        err -= dy;
        x += sx;
      }
      if (e2 < dx) {
        err += dx;
        y += sy;
      }
    }
    return true;
  }

  for (let y = originY - radius; y <= originY + radius; y++) {
    for (let x = originX - radius; x <= originX + radius; x++) {
      if (!inBounds(x, y, w, h)) continue;
      if (manhattan(originX, originY, x, y) > radius) continue;
      if (los(originX, originY, x, y)) visible.add(keyOf(x, y));
    }
  }

  return visible;
}

// ------------------------------------------------------------
// Pathfinding (A* light) for some monster AI
// ------------------------------------------------------------

function astar(tiles, start, goal, maxNodes = 800) {
  const h = tiles.length;
  const w = tiles[0].length;

  const isWalkable = (x, y) => {
    if (!inBounds(x, y, w, h)) return false;
    const t = tiles[y][x];
    return t !== GAME.tiles.WALL;
  };

  const open = new Map(); // key -> node
  const closed = new Set();

  function node(k, x, y, g, f, prev) {
    return { k, x, y, g, f, prev };
  }

  const sk = keyOf(start.x, start.y);
  const gk = keyOf(goal.x, goal.y);

  open.set(sk, node(sk, start.x, start.y, 0, manhattan(start.x, start.y, goal.x, goal.y), null));

  let iter = 0;

  while (open.size > 0 && iter < maxNodes) {
    iter++;

    // pick lowest f
    let current = null;
    for (const n of open.values()) {
      if (!current || n.f < current.f) current = n;
    }
    if (!current) break;

    open.delete(current.k);
    closed.add(current.k);

    if (current.k === gk) {
      // reconstruct
      const path = [];
      let n = current;
      while (n) {
        path.push({ x: n.x, y: n.y });
        n = n.prev;
      }
      path.reverse();
      return path;
    }

    const dirs = [
      { dx: 1, dy: 0 },
      { dx: -1, dy: 0 },
      { dx: 0, dy: 1 },
      { dx: 0, dy: -1 },
    ];

    for (const d of dirs) {
      const nx = current.x + d.dx;
      const ny = current.y + d.dy;
      const nk = keyOf(nx, ny);

      if (!isWalkable(nx, ny)) continue;
      if (closed.has(nk)) continue;

      const g = current.g + 1;
      const hScore = manhattan(nx, ny, goal.x, goal.y);
      const f = g + hScore;

      const existing = open.get(nk);
      if (!existing || g < existing.g) {
        open.set(nk, node(nk, nx, ny, g, f, current));
      }
    }
  }

  return null;
}

// ------------------------------------------------------------
// Game engine
// ------------------------------------------------------------

function newGameState() {
  const player = newPlayer();
  const depth = 1;
  const dungeon = generateDungeon(depth);

  player.x = dungeon.start.x;
  player.y = dungeon.start.y;

  const state = {
    meta: {
      title: GAME.title,
      version: GAME.version,
      createdAt: nowISO(),
      lastSavedAt: null,
    },

    depth,
    seedHint: Math.random().toString(16).slice(2),

    tiles: dungeon.tiles,
    explored: makeExplored(dungeon.tiles),
    visible: new Set(),

    entities: [],
    items: [],
    log: [],
    msg: "",

    lookMode: false,
    lookX: player.x,
    lookY: player.y,

    running: true,
    won: false,
    turn: 0,
  };

  state.entities.push(player);

  // starter gear
  state.items.push(newItem(uid(), { kind: "weapon", name: "Rusty Dagger", sym: GAME.itemSymbols.WEAPON, value: 4, stats: { minDmg: 1, maxDmg: 4, hit: 5 } }, player.x, player.y));
  state.items.push(newItem(uid(), { kind: "food", name: "Stale Bread", sym: GAME.itemSymbols.FOOD, value: 2, stats: { heal: 3 } }, player.x, player.y));

  // populate
  populateLevel(state);

  pushLog(state, `Welcome to ${TERM.bold(GAME.title)} v${GAME.version}. Find the Crown, leave alive.`);
  pushLog(state, TERM.dim("Tip: press ? for help."));

  return state;
}

function uid() {
  return Math.random().toString(36).slice(2) + "-" + Math.random().toString(36).slice(2);
}

function makeExplored(tiles) {
  const h = tiles.length;
  const w = tiles[0].length;
  const explored = [];
  for (let y = 0; y < h; y++) {
    const row = [];
    for (let x = 0; x < w; x++) row.push(false);
    explored.push(row);
  }
  return explored;
}

function getPlayer(state) {
  return state.entities.find((e) => e.type === "player");
}

function entityAt(state, x, y) {
  return state.entities.find((e) => e.x === x && e.y === y && e.hp > 0);
}

function itemAt(state, x, y) {
  return state.items.find((it) => it.x === x && it.y === y);
}

function isWalkableTile(t) {
  return t !== GAME.tiles.WALL;
}

function tileAt(state, x, y) {
  if (!inBounds(x, y, GAME.mapWidth, GAME.mapHeight)) return GAME.tiles.WALL;
  return state.tiles[y][x];
}

function pushLog(state, text) {
  state.log.push(text);
  if (state.log.length > GAME.maxLogLines) state.log.shift();
}

function setMsg(state, text) {
  state.msg = text;
}

function recalcFOV(state) {
  const p = getPlayer(state);
  const vis = computeFOV(state.tiles, p.x, p.y, GAME.fovRadius);
  state.visible = vis;
  for (const k of vis) {
    const [xs, ys] = k.split(",");
    const x = Number(xs);
    const y = Number(ys);
    state.explored[y][x] = true;
  }
}

function populateLevel(state) {
  const depth = state.depth;
  const p = getPlayer(state);

  // monsters
  const rooms = estimateRooms(state.tiles);
  const numMonsters = randInt(6, 10) + Math.floor(depth * 1.2);
  for (let i = 0; i < numMonsters; i++) {
    const pos = randomFloorAwayFrom(state, p.x, p.y, 8);
    if (!pos) continue;
    const pool = GenTables.monsterByDepth(depth);
    const key = pick(pool);
    const m = newMonster(uid(), key, pos.x, pos.y, depth);
    state.entities.push(m);
  }

  // items
  const numItems = randInt(6, 10);
  for (let i = 0; i < numItems; i++) {
    const pos = randomFloorAwayFrom(state, p.x, p.y, 5);
    if (!pos) continue;
    const kind = weightedPick(GenTables.itemByDepth(depth)).type;
    const def = makeItemFromTemplate(kind, depth);
    state.items.push(newItem(uid(), def, pos.x, pos.y));
  }

  // Boss/crown placement
  if (depth === GAME.crownDepth) {
    // Place boss near down stairs and crown behind it
    const down = findTile(state.tiles, GAME.tiles.STAIRS_DOWN) || { x: p.x + 10, y: p.y + 5 };
    const bossPos = findNearbyFloor(state, down.x, down.y, 4) || down;

    state.entities.push(newMonster(uid(), "boss", bossPos.x, bossPos.y, depth));

    const crownPos = findNearbyFloor(state, down.x, down.y, 2) || down;
    const crownDef = { kind: "treasure", name: "Crown of Static", sym: GAME.itemSymbols.TREASURE, value: 9999, special: "crown", stats: {} };
    state.items.push(newItem(uid(), crownDef, crownPos.x, crownPos.y));
  }
}

function estimateRooms(tiles) {
  // Not needed; placeholder in case you want to track rooms.
  return [];
}

function findTile(tiles, symbol) {
  for (let y = 0; y < tiles.length; y++) {
    for (let x = 0; x < tiles[0].length; x++) {
      if (tiles[y][x] === symbol) return { x, y };
    }
  }
  return null;
}

function findNearbyFloor(state, x, y, radius) {
  for (let r = 1; r <= radius; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const nx = x + dx;
        const ny = y + dy;
        if (!inBounds(nx, ny, GAME.mapWidth, GAME.mapHeight)) continue;
        if (tileAt(state, nx, ny) === GAME.tiles.FLOOR && !entityAt(state, nx, ny)) return { x: nx, y: ny };
      }
    }
  }
  return null;
}

function randomFloorAwayFrom(state, ox, oy, minDist) {
  const tries = 250;
  for (let i = 0; i < tries; i++) {
    const x = randInt(1, GAME.mapWidth - 2);
    const y = randInt(1, GAME.mapHeight - 2);
    const t = tileAt(state, x, y);
    if (t === GAME.tiles.WALL) continue;
    if (entityAt(state, x, y)) continue;
    if (manhattan(ox, oy, x, y) < minDist) continue;
    return { x, y };
  }
  return null;
}

// ------------------------------------------------------------
// Combat + leveling
// ------------------------------------------------------------

function computePlayerStats(state) {
  const p = getPlayer(state);

  let ac = 1;
  let hit = p.hit;
  let minDmg = 1;
  let maxDmg = 2;

  let str = p.str;
  let agi = p.agi;

  // buffs
  let buffStr = 0;
  let buffAgi = 0;
  let regen = 0;

  for (const b of p.buffs) {
    if (b.str) buffStr += b.str;
    if (b.agi) buffAgi += b.agi;
    if (b.regen) regen += b.regen;
  }

  str += buffStr;
  agi += buffAgi;
  p.regen = regen;

  if (p.equip.weapon) {
    minDmg = p.equip.weapon.stats.minDmg;
    maxDmg = p.equip.weapon.stats.maxDmg;
    hit += p.equip.weapon.stats.hit || 0;
  } else {
    minDmg = 1;
    maxDmg = 3;
  }

  if (p.equip.armor) {
    ac += p.equip.armor.stats.ac || 0;
  }

  // agility adds dodge and a bit of hit
  ac += Math.floor(agi / 6);
  hit += Math.floor(agi / 8);

  return { ac, hit, minDmg, maxDmg, str, agi, regen };
}

function rollToHit(attHit, defAc) {
  // D20-ish
  const roll = randInt(1, 20);
  return roll + attHit >= 10 + defAc;
}

function rollDamage(minDmg, maxDmg, str = 0) {
  const base = randInt(minDmg, maxDmg);
  const bonus = Math.floor(str / 5);
  return Math.max(0, base + bonus);
}

function attack(state, attacker, defender) {
  const p = getPlayer(state);

  let attHit = attacker.hit || 0;
  let defAc = defender.ac || 0;
  let minDmg = attacker.minDmg || 1;
  let maxDmg = attacker.maxDmg || 2;
  let str = attacker.str || 0;

  if (attacker.type === "player") {
    const stats = computePlayerStats(state);
    attHit = stats.hit;
    defAc = defender.ac;
    minDmg = stats.minDmg;
    maxDmg = stats.maxDmg;
    str = stats.str;
  }

  const hit = rollToHit(attHit, defAc);

  if (!hit) {
    pushLog(state, `${attacker.name} misses ${defender.name}.`);
    return;
  }

  const dmg = rollDamage(minDmg, maxDmg, str);

  defender.hp -= dmg;

  if (attacker.type === "player") {
    pushLog(state, `${TERM.green(attacker.name)} hits ${defender.name} for ${TERM.bold(dmg)}.`);
  } else {
    pushLog(state, `${TERM.red(attacker.name)} hits ${defender.name} for ${TERM.bold(dmg)}.`);
  }

  if (defender.hp <= 0) {
    defender.hp = 0;
    onDeath(state, attacker, defender);
  }
}

function onDeath(state, killer, dead) {
  if (dead.type === "player") {
    pushLog(state, TERM.red("You died. The dungeon keeps humming."));
    state.running = false;
    return;
  }

  pushLog(state, `${dead.name} dies.`);

  // drop chance
  if (chance(0.35)) {
    const kind = weightedPick(GenTables.itemByDepth(state.depth)).type;
    const def = makeItemFromTemplate(kind, state.depth);
    state.items.push(newItem(uid(), def, dead.x, dead.y));
  }

  // XP to player
  const p = getPlayer(state);
  p.xp += dead.xp || 0;
  pushLog(state, `You gain ${dead.xp || 0} XP.`);

  // level up loop
  while (p.xp >= p.nextXp) {
    p.xp -= p.nextXp;
    p.level += 1;
    p.nextXp = Math.round(p.nextXp * 1.45);

    p.maxHp += randInt(4, 8);
    p.hp = p.maxHp;

    p.str += 1;
    if (chance(0.7)) p.agi += 1;
    p.hit += 1;
    p.ac += chance(0.5) ? 1 : 0;

    pushLog(state, TERM.yellow(`LEVEL UP! You are now level ${p.level}.`));
  }
}

// ------------------------------------------------------------
// Inventory, items, spells
// ------------------------------------------------------------

function addToInventory(state, item) {
  const p = getPlayer(state);
  // Remove from ground
  state.items = state.items.filter((it) => it.id !== item.id);

  if (item.kind === "treasure") {
    if (item.special === "crown") {
      p.inv.push(item);
      pushLog(state, TERM.yellow("You picked up the Crown of Static. Now escape upward."));
    } else {
      p.gold += item.value || 0;
      pushLog(state, `You pick up ${item.name} (+${item.value} gold).`);
    }
    return;
  }

  p.inv.push(item);
  pushLog(state, `You pick up ${item.name}.`);
}

function removeFromInventory(p, itemId) {
  const idx = p.inv.findIndex((it) => it.id === itemId);
  if (idx < 0) return null;
  return p.inv.splice(idx, 1)[0];
}

function equipItem(state, item) {
  const p = getPlayer(state);
  if (item.kind === "weapon") {
    if (p.equip.weapon && p.equip.weapon.id === item.id) {
      pushLog(state, `You already wield ${item.name}.`);
      return;
    }
    // swap
    const prev = p.equip.weapon;
    p.equip.weapon = item;
    pushLog(state, TERM.cyan(`You wield ${item.name}.`));
    if (prev) pushLog(state, TERM.dim(`(Previous weapon: ${prev.name})`));
  } else if (item.kind === "armor") {
    const prev = p.equip.armor;
    p.equip.armor = item;
    pushLog(state, TERM.cyan(`You wear ${item.name}.`));
    if (prev) pushLog(state, TERM.dim(`(Previous armor: ${prev.name})`));
  } else {
    pushLog(state, "You can't equip that.");
  }
}

function useItem(state, item) {
  const p = getPlayer(state);

  if (item.kind === "food") {
    const heal = item.stats.heal || 0;
    p.hp = clamp(p.hp + heal, 0, p.maxHp);
    pushLog(state, `You eat ${item.name} (+${heal} HP).`);

    if (item.stats.effect === "regen") {
      p.buffs.push({ name: "Regen", turns: 25, regen: 1 });
      pushLog(state, TERM.green("You feel a gentle glow under your skin."));
    }

    removeFromInventory(p, item.id);
    return true;
  }

  if (item.kind === "potion") {
    const heal = item.stats.heal || 0;
    if (heal > 0) {
      p.hp = clamp(p.hp + heal, 0, p.maxHp);
      pushLog(state, `You drink ${item.name} (+${heal} HP).`);
    } else {
      pushLog(state, `You drink ${item.name}.`);
    }

    if (item.stats.buff) {
      const b = item.stats.buff;
      const buff = { name: item.name, turns: b.turns || 20 };
      if (b.str) buff.str = b.str;
      if (b.agi) buff.agi = b.agi;
      p.buffs.push(buff);
      pushLog(state, TERM.green("Power shifts through your muscles."));
    }

    removeFromInventory(p, item.id);
    return true;
  }

  if (item.kind === "scroll") {
    const spell = item.stats.spell;
    castSpell(state, spell);
    removeFromInventory(p, item.id);
    return true;
  }

  pushLog(state, "That item can't be used.");
  return false;
}

function castSpell(state, spell) {
  const p = getPlayer(state);
  const vis = state.visible;

  if (spell === "sparks") {
    // zap nearest monster in FOV
    const target = nearestVisibleMonster(state);
    if (!target) {
      pushLog(state, "Sparks fizz with nothing to bite.");
      return;
    }
    const dmg = randInt(6, 14) + Math.floor(state.depth / 2);
    target.hp -= dmg;
    pushLog(state, TERM.magenta(`Lightning snaps into ${target.name} for ${dmg}.`));
    if (target.hp <= 0) onDeath(state, p, target);
    return;
  }

  if (spell === "frost") {
    const targets = visibleMonsters(state).slice(0, 3);
    if (targets.length === 0) {
      pushLog(state, "Cold air circles your ankles and fades.");
      return;
    }
    for (const t of targets) {
      const dmg = randInt(3, 9);
      t.hp -= dmg;
      t.asleep = false;
      t.lastKnownPlayer = { x: p.x, y: p.y };
      pushLog(state, TERM.cyan(`Frost bites ${t.name} for ${dmg}.`));
      if (t.hp <= 0) onDeath(state, p, t);
    }
    return;
  }

  if (spell === "blink") {
    const pos = randomFloorAwayFrom(state, p.x, p.y, 6);
    if (!pos) {
      pushLog(state, "Reality refuses to bend.");
      return;
    }
    p.x = pos.x;
    p.y = pos.y;
    pushLog(state, TERM.yellow("You blink through the static."));
    return;
  }

  pushLog(state, "The scroll is blank. Weird.");
}

function visibleMonsters(state) {
  const p = getPlayer(state);
  return state.entities.filter((e) => e.type === "monster" && e.hp > 0 && state.visible.has(keyOf(e.x, e.y)));
}

function nearestVisibleMonster(state) {
  const p = getPlayer(state);
  let best = null;
  let bestD = Infinity;
  for (const m of visibleMonsters(state)) {
    const d = manhattan(p.x, p.y, m.x, m.y);
    if (d < bestD) {
      bestD = d;
      best = m;
    }
  }
  return best;
}

// ------------------------------------------------------------
// Movement + interaction
// ------------------------------------------------------------

function tryMove(state, dx, dy) {
  const p = getPlayer(state);

  const nx = p.x + dx;
  const ny = p.y + dy;

  if (!inBounds(nx, ny, GAME.mapWidth, GAME.mapHeight)) return false;

  // look mode cursor movement
  if (state.lookMode) {
    state.lookX = clamp(state.lookX + dx, 0, GAME.mapWidth - 1);
    state.lookY = clamp(state.lookY + dy, 0, GAME.mapHeight - 1);
    return true;
  }

  const t = tileAt(state, nx, ny);
  if (!isWalkableTile(t) && t !== GAME.tiles.DOOR) {
    pushLog(state, "You bump into a wall.");
    return false;
  }

  // door = floor after stepping (simple)
  if (t === GAME.tiles.DOOR) {
    state.tiles[ny][nx] = GAME.tiles.FLOOR;
    pushLog(state, "You push the door open.");
  }

  const target = entityAt(state, nx, ny);
  if (target && target.type === "monster") {
    attack(state, p, target);
    return true; // consumes turn
  }

  p.x = nx;
  p.y = ny;
  return true;
}

function waitTurn(state) {
  if (state.lookMode) {
    // in look mode '.' recenters cursor
    const p = getPlayer(state);
    state.lookX = p.x;
    state.lookY = p.y;
    return false;
  }
  pushLog(state, "You wait.");
  return true;
}

function pickup(state) {
  const p = getPlayer(state);
  const it = itemAt(state, p.x, p.y);
  if (!it) {
    pushLog(state, "Nothing here.");
    return false;
  }
  addToInventory(state, it);
  return true;
}

function stairsDown(state) {
  const p = getPlayer(state);
  const t = tileAt(state, p.x, p.y);
  if (t !== GAME.tiles.STAIRS_DOWN) {
    pushLog(state, "No stairs down here.");
    return false;
  }

  // If holding crown and going down is pointless, but allow.
  state.depth += 1;

  const dungeon = generateDungeon(state.depth);
  state.tiles = dungeon.tiles;
  state.explored = makeExplored(dungeon.tiles);
  state.items = [];
  state.entities = [p];

  p.x = dungeon.start.x;
  p.y = dungeon.start.y;

  populateLevel(state);
  pushLog(state, TERM.yellow(`You descend to depth ${state.depth}.`));
  return true;
}

function stairsUp(state) {
  const p = getPlayer(state);
  const t = tileAt(state, p.x, p.y);
  if (t !== GAME.tiles.STAIRS_UP) {
    pushLog(state, "No stairs up here.");
    return false;
  }

  const hasCrown = p.inv.some((it) => it.special === "crown");
  if (state.depth === 1) {
    if (hasCrown) {
      pushLog(state, TERM.green("You climb out with the Crown of Static. You win."));
      state.running = false;
      state.won = true;
    } else {
      pushLog(state, "You can leave… but you came for something.");
    }
    return true;
  }

  state.depth -= 1;

  const dungeon = generateDungeon(state.depth);
  state.tiles = dungeon.tiles;
  state.explored = makeExplored(dungeon.tiles);
  state.items = [];
  state.entities = [p];

  p.x = dungeon.end.x;
  p.y = dungeon.end.y;

  populateLevel(state);
  pushLog(state, TERM.yellow(`You climb to depth ${state.depth}.`));
  return true;
}

// ------------------------------------------------------------
// Monster AI
// ------------------------------------------------------------

function monstersAct(state) {
  const p = getPlayer(state);

  for (const m of state.entities) {
    if (m.type !== "monster") continue;
    if (m.hp <= 0) continue;

    // if player dead, stop
    if (!state.running) return;

    // wakes if visible
    const seesPlayer = state.visible.has(keyOf(m.x, m.y)) && manhattan(m.x, m.y, p.x, p.y) <= GAME.fovRadius;
    if (seesPlayer) {
      m.asleep = false;
      m.seen = true;
      m.lastKnownPlayer = { x: p.x, y: p.y };
    }

    if (m.asleep) continue;

    const dist = manhattan(m.x, m.y, p.x, p.y);

    // attack if adjacent
    if (dist === 1) {
      // compute player AC properly
      const stats = computePlayerStats(state);
      const savedAc = p.ac;
      p.ac = stats.ac;
      attack(state, m, p);
      p.ac = savedAc;
      continue;
    }

    // movement decisions
    const move = decideMonsterMove(state, m);
    if (!move) continue;

    const nx = m.x + move.dx;
    const ny = m.y + move.dy;

    // blocked by walls or entities
    const t = tileAt(state, nx, ny);
    if (!isWalkableTile(t) && t !== GAME.tiles.DOOR) continue;
    if (entityAt(state, nx, ny)) continue;

    if (t === GAME.tiles.DOOR) {
      state.tiles[ny][nx] = GAME.tiles.FLOOR;
    }

    m.x = nx;
    m.y = ny;
  }
}

function decideMonsterMove(state, m) {
  const p = getPlayer(state);
  const dist = manhattan(m.x, m.y, p.x, p.y);

  const dirs = [
    { dx: 1, dy: 0 },
    { dx: -1, dy: 0 },
    { dx: 0, dy: 1 },
    { dx: 0, dy: -1 },
  ];

  // Simple behaviors:
  // swarm: go straight to player
  // skirmish: approach but wander if far
  // guard: stays near its spawn-ish area unless attacked/seen
  // ooze: slow, random-ish
  // kite: tries to keep distance 3-5, uses A* occasionally
  // boss: always chases and breaks doors

  if (m.ai === "ooze") {
    return chance(0.55) ? pick(dirs) : null;
  }

  if (m.ai === "guard") {
    if (!m.seen) return chance(0.3) ? pick(dirs) : null;
    // chase if seen
  }

  if (m.ai === "kite") {
    // if too close, step away
    if (dist <= 2) {
      // maximize distance
      let best = null;
      let bestD = dist;
      for (const d of dirs) {
        const nx = m.x + d.dx;
        const ny = m.y + d.dy;
        if (!isWalkableTile(tileAt(state, nx, ny))) continue;
        if (entityAt(state, nx, ny)) continue;
        const nd = manhattan(nx, ny, p.x, p.y);
        if (nd > bestD) {
          bestD = nd;
          best = d;
        }
      }
      return best || (chance(0.3) ? pick(dirs) : null);
    }
    // if too far, approach using pathfinding
    if (dist >= 6) {
      return stepTowardWithAstar(state, m, p);
    }
    // otherwise jitter
    return chance(0.45) ? pick(dirs) : null;
  }

  if (m.ai === "skirmish") {
    if (dist >= 9 && chance(0.6)) return pick(dirs);
    return stepTowardGreedy(state, m, p);
  }

  if (m.ai === "swarm") {
    return stepTowardGreedy(state, m, p);
  }

  if (m.ai === "boss") {
    // always A* if far
    if (dist >= 4) return stepTowardWithAstar(state, m, p) || stepTowardGreedy(state, m, p);
    return stepTowardGreedy(state, m, p);
  }

  return stepTowardGreedy(state, m, p);
}

function stepTowardGreedy(state, m, p) {
  const dirs = [
    { dx: 1, dy: 0 },
    { dx: -1, dy: 0 },
    { dx: 0, dy: 1 },
    { dx: 0, dy: -1 },
  ];

  let best = null;
  let bestD = manhattan(m.x, m.y, p.x, p.y);

  for (const d of dirs) {
    const nx = m.x + d.dx;
    const ny = m.y + d.dy;
    const t = tileAt(state, nx, ny);
    if (!isWalkableTile(t) && t !== GAME.tiles.DOOR) continue;
    if (entityAt(state, nx, ny)) continue;
    const nd = manhattan(nx, ny, p.x, p.y);
    if (nd < bestD) {
      bestD = nd;
      best = d;
    }
  }

  // if cannot improve, random wiggle
  if (!best && chance(0.25)) best = pick(dirs);
  return best;
}

function stepTowardWithAstar(state, m, p) {
  const path = astar(state.tiles, { x: m.x, y: m.y }, { x: p.x, y: p.y }, 700);
  if (!path || path.length < 2) return null;
  const next = path[1];
  const dx = clamp(next.x - m.x, -1, 1);
  const dy = clamp(next.y - m.y, -1, 1);
  return { dx, dy };
}

// ------------------------------------------------------------
// Turn processing
// ------------------------------------------------------------

function tickPlayerEffects(state) {
  const p = getPlayer(state);

  // decrement buffs
  for (const b of p.buffs) {
    b.turns -= 1;
  }
  p.buffs = p.buffs.filter((b) => b.turns > 0);

  // regen
  const stats = computePlayerStats(state);
  if (stats.regen > 0) {
    p.hp = clamp(p.hp + stats.regen, 0, p.maxHp);
  }
}

function stepTurn(state) {
  state.turn += 1;

  tickPlayerEffects(state);

  recalcFOV(state);

  // monster act after player
  monstersAct(state);

  recalcFOV(state);
}

// ------------------------------------------------------------
// Rendering
// ------------------------------------------------------------

function render(state) {
  TERM.clear();
  TERM.hideCursor();

  recalcFOV(state);

  const p = getPlayer(state);
  const stats = computePlayerStats(state);

  const mapLines = renderMap(state);
  const uiLines = renderUI(state, p, stats);

  const all = [...mapLines, ...uiLines];
  process.stdout.write(all.join("\n") + "\n");
}

function renderMap(state) {
  const lines = [];
  const p = getPlayer(state);

  for (let y = 0; y < GAME.mapHeight; y++) {
    let line = "";
    for (let x = 0; x < GAME.mapWidth; x++) {
      const k = keyOf(x, y);

      // look cursor overlay
      const isCursor = state.lookMode && x === state.lookX && y === state.lookY;

      if (!state.explored[y][x]) {
        line += GAME.tiles.UNKNOWN;
        continue;
      }

      const seen = state.visible.has(k);

      // base tile
      let ch = state.tiles[y][x];

      // items (only if visible)
      if (seen) {
        const it = itemAt(state, x, y);
        if (it) ch = it.sym;
      }

      // entities (only if visible)
      if (seen) {
        const e = entityAt(state, x, y);
        if (e) ch = e.sym;
      }

      // shading
      if (!seen) {
        ch = TERM.gray(ch);
      }

      if (isCursor) {
        ch = TERM.bold(TERM.yellow(ch));
      }

      line += ch;
    }
    lines.push(line);
  }

  return lines;
}

function renderUI(state, p, stats) {
  const lines = [];
  const title = `${GAME.title}  Depth:${state.depth}  Turn:${state.turn}`;
  const hpLine = `HP ${padLeft(p.hp, 3)}/${padLeft(p.maxHp, 3)} ${formatBar(p.hp, p.maxHp)}  `;
  const xpLine = `LV ${padLeft(p.level, 2)}  XP ${padLeft(p.xp, 3)}/${padLeft(p.nextXp, 3)} ${formatBar(p.xp, p.nextXp)}  `;
  const gearLine =
    `Wpn: ${p.equip.weapon ? p.equip.weapon.name : "None"}  |  Arm: ${p.equip.armor ? p.equip.armor.name : "None"}  |  Gold: ${p.gold}`;

  const statLine =
    `STR:${padLeft(stats.str, 2)} AGI:${padLeft(stats.agi, 2)} HIT:${padLeft(stats.hit, 2)} AC:${padLeft(stats.ac, 2)} DMG:${stats.minDmg}-${stats.maxDmg}`;

  lines.push(TERM.bold(title));
  lines.push(hpLine + xpLine);
  lines.push(statLine);
  lines.push(TERM.dim(gearLine));

  // buffs
  if (p.buffs.length > 0) {
    const b = p.buffs.map((x) => `${x.name}(${x.turns})`).join(", ");
    lines.push(TERM.dim(`Buffs: ${b}`));
  } else {
    lines.push(TERM.dim("Buffs: none"));
  }

  // message line
  if (state.lookMode) {
    const info = describeCell(state, state.lookX, state.lookY);
    lines.push(TERM.yellow(`LOOK: (${state.lookX},${state.lookY}) ${info}`));
  } else {
    lines.push(state.msg ? state.msg : TERM.dim(" "));
  }

  // log
  lines.push(TERM.bold("Log:"));
  const log = state.log.slice(-GAME.maxLogLines);
  for (let i = 0; i < GAME.maxLogLines; i++) {
    lines.push(log[i] ? log[i] : TERM.dim(" "));
  }

  // footer help hint
  lines.push(TERM.dim("WASD/arrows move | g get | i inv | </> stairs | s save | o load | ? help | q quit"));

  return lines;
}

function describeCell(state, x, y) {
  const t = tileAt(state, x, y);

  const parts = [];

  // tile description
  if (t === GAME.tiles.WALL) parts.push("Wall");
  else if (t === GAME.tiles.FLOOR) parts.push("Floor");
  else if (t === GAME.tiles.DOOR) parts.push("Door");
  else if (t === GAME.tiles.STAIRS_DOWN) parts.push("Stairs down");
  else if (t === GAME.tiles.STAIRS_UP) parts.push("Stairs up");
  else parts.push("Unknown");

  // entity
  const e = entityAt(state, x, y);
  if (e && e.type === "monster") {
    parts.push(`${e.name} (HP ${e.hp}/${e.maxHp})`);
  } else if (e && e.type === "player") {
    parts.push("You");
  }

  // item
  const it = itemAt(state, x, y);
  if (it) parts.push(`Item: ${it.name}`);

  // explored/visible
  const exp = state.explored[y]?.[x] ? "explored" : "unseen";
  const vis = state.visible.has(keyOf(x, y)) ? "visible" : "not visible";
  parts.push(`${exp}, ${vis}`);

  return parts.join(" | ");
}

// ------------------------------------------------------------
// Menus (inventory, help, legend)
// ------------------------------------------------------------

function showHelp(state) {
  pushLog(state, TERM.bold("HELP"));
  pushLog(state, "Move: WASD or arrows. '.' wait. 'g' pick up.");
  pushLog(state, "Inventory: 'i' then (e)quip/(u)se/(d)rop by index.");
  pushLog(state, "Stairs: '<' up, '>' down (stand on the tile).");
  pushLog(state, "Look mode: 'l' toggle; move cursor, '.' to recenter.");
  pushLog(state, "Save: 's'  Load: 'o'  Quit: 'q'");
}

function showLegend(state) {
  pushLog(state, TERM.bold("LEGEND"));
  pushLog(state, `${GAME.symbols.PLAYER} You  ${GAME.symbols.RAT} Rat  ${GAME.symbols.GOBLIN} Goblin  ${GAME.symbols.SKELETON} Skeleton  ${GAME.symbols.SLIME} Slime  ${GAME.symbols.WISP} Wisp  ${GAME.symbols.BOSS} Boss`);
  pushLog(state, `${GAME.tiles.WALL} Wall  ${GAME.tiles.FLOOR} Floor  ${GAME.tiles.DOOR} Door  ${GAME.tiles.STAIRS_UP} Up  ${GAME.tiles.STAIRS_DOWN} Down`);
  pushLog(state, `${GAME.itemSymbols.POTION} Potion  ${GAME.itemSymbols.SCROLL} Scroll  ${GAME.itemSymbols.WEAPON} Weapon  ${GAME.itemSymbols.ARMOR} Armor  ${GAME.itemSymbols.FOOD} Food  ${GAME.itemSymbols.TREASURE} Treasure`);
}

function showInventory(state) {
  const p = getPlayer(state);
  if (p.inv.length === 0) {
    pushLog(state, "Inventory empty.");
    return;
  }

  pushLog(state, TERM.bold("INVENTORY"));
  p.inv.forEach((it, i) => {
    const tag = it.kind.toUpperCase();
    const eq =
      (p.equip.weapon && p.equip.weapon.id === it.id) ? TERM.cyan(" (equipped)") :
      (p.equip.armor && p.equip.armor.id === it.id) ? TERM.cyan(" (equipped)") :
      "";
    pushLog(state, `${padLeft(i, 2)}: ${padRight(it.name, 22)} [${tag}]${eq}`);
  });

  pushLog(state, TERM.dim("Use: e <index> (equip) | u <index> (use) | d <index> (drop)"));
}

function handleInventoryCommand(state, cmd) {
  const p = getPlayer(state);
  const parts = cmd.trim().split(/\s+/);
  if (parts.length < 2) {
    pushLog(state, "Inventory command needs an index. Example: u 0");
    return false;
  }

  const action = parts[0].toLowerCase();
  const idx = Number(parts[1]);
  if (!Number.isFinite(idx) || idx < 0 || idx >= p.inv.length) {
    pushLog(state, "Invalid inventory index.");
    return false;
  }

  const it = p.inv[idx];

  if (action === "e") {
    equipItem(state, it);
    return true;
  }
  if (action === "u") {
    return useItem(state, it);
  }
  if (action === "d") {
    const dropped = removeFromInventory(p, it.id);
    if (dropped) {
      dropped.x = p.x;
      dropped.y = p.y;
      state.items.push(dropped);
      pushLog(state, `You drop ${dropped.name}.`);
      return true;
    }
    return false;
  }

  pushLog(state, "Unknown inventory action. Use e/u/d.");
  return false;
}

// ------------------------------------------------------------
// Save/load
// ------------------------------------------------------------

function saveGame(state) {
  try {
    fs.mkdirSync(GAME.saveDir, { recursive: true });

    // Convert Set to array
    const serial = deepClone(state);
    serial.visible = Array.from(state.visible);

    serial.meta.lastSavedAt = nowISO();

    fs.writeFileSync(GAME.saveFile(), JSON.stringify(serial, null, 2), "utf8");
    pushLog(state, TERM.green("Game saved."));
    return true;
  } catch (e) {
    pushLog(state, TERM.red(`Save failed: ${e.message}`));
    return false;
  }
}

function loadGame(state) {
  try {
    const file = GAME.saveFile();
    if (!fs.existsSync(file)) {
      pushLog(state, "No save file found.");
      return false;
    }
    const raw = fs.readFileSync(file, "utf8");
    const loaded = JSON.parse(raw);

    // Validate basic shape
    if (!loaded || !loaded.tiles || !loaded.entities) {
      pushLog(state, "Save file is corrupted.");
      return false;
    }

    // Restore Set
    loaded.visible = new Set(loaded.visible || []);

    // Replace state in-place
    for (const k of Object.keys(state)) delete state[k];
    for (const k of Object.keys(loaded)) state[k] = loaded[k];

    pushLog(state, TERM.green("Game loaded."));
    return true;
  } catch (e) {
    pushLog(state, TERM.red(`Load failed: ${e.message}`));
    return false;
  }
}

// ------------------------------------------------------------
// Input handling
// ------------------------------------------------------------

function setupInput(onKey) {
  readline.emitKeypressEvents(process.stdin);
  if (process.stdin.isTTY) process.stdin.setRawMode(true);

  process.stdin.on("keypress", (str, key) => {
    // ctrl-c exits
    if (key && key.ctrl && key.name === "c") {
      cleanupAndExit();
      return;
    }
    onKey(str, key);
  });
}

function cleanupAndExit(code = 0) {
  TERM.showCursor();
  TERM.reset();
  TERM.clear();
  process.exit(code);
}

// ------------------------------------------------------------
// Command parsing
// ------------------------------------------------------------

function handleKey(state, str, key) {
  if (!state.running) {
    cleanupAndExit(state.won ? 0 : 1);
    return;
  }

  // clear message each input
  state.msg = "";

  const p = getPlayer(state);

  // inventory inline commands
  if (state._invPrompt) {
    // we are collecting a line
    return;
  }

  let consumedTurn = false;

  // Arrow keys
  if (key && key.name) {
    if (key.name === "up") consumedTurn = tryMove(state, 0, -1);
    if (key.name === "down") consumedTurn = tryMove(state, 0, 1);
    if (key.name === "left") consumedTurn = tryMove(state, -1, 0);
    if (key.name === "right") consumedTurn = tryMove(state, 1, 0);
  }

  // WASD
  if (!consumedTurn && typeof str === "string" && str.length === 1) {
    const c = str.toLowerCase();

    if (c === "w") consumedTurn = tryMove(state, 0, -1);
    else if (c === "s") {
      // save OR move down? move is 's' but save also 's' - pick one:
      // Opinionated choice: save is uppercase S or ctrl+S? But user asked s save.
      // We'll keep: 's' save, and use 'x' for down.
      saveGame(state);
      consumedTurn = false;
    }
    else if (c === "a") consumedTurn = tryMove(state, -1, 0);
    else if (c === "d") consumedTurn = tryMove(state, 1, 0);
    else if (c === "x") consumedTurn = tryMove(state, 0, 1); // down
    else if (c === ".") consumedTurn = waitTurn(state);
    else if (c === "g") consumedTurn = pickup(state);
    else if (c === "i") {
      showInventory(state);
      promptInventory(state);
      consumedTurn = false;
    }
    else if (c === "l") {
      state.lookMode = !state.lookMode;
      if (state.lookMode) {
        state.lookX = p.x;
        state.lookY = p.y;
        pushLog(state, "Look mode ON.");
      } else {
        pushLog(state, "Look mode OFF.");
      }
      consumedTurn = false;
    }
    else if (c === "m") {
      showLegend(state);
      consumedTurn = false;
    }
    else if (c === "o") {
      loadGame(state);
      consumedTurn = false;
    }
    else if (c === "q") {
      pushLog(state, "Quit.");
      state.running = false;
      consumedTurn = false;
    }
    else if (c === ">" ) consumedTurn = stairsDown(state);
    else if (c === "<" ) consumedTurn = stairsUp(state);
    else if (c === "h" || c === "?") {
      showHelp(state);
      consumedTurn = false;
    }
    else if (c === " ") {
      // no-op
      consumedTurn = false;
    }
  }

  // Special: if player stands on stairs, show hint sometimes
  const t = tileAt(state, p.x, p.y);
  if (t === GAME.tiles.STAIRS_DOWN) setMsg(state, "Press '>' to descend.");
  if (t === GAME.tiles.STAIRS_UP) setMsg(state, "Press '<' to ascend.");

  if (consumedTurn) {
    stepTurn(state);
  }

  // Check crown win condition hint
  const hasCrown = p.inv.some((it) => it.special === "crown");
  if (hasCrown && state.depth === 1 && tileAt(state, p.x, p.y) === GAME.tiles.STAIRS_UP) {
    setMsg(state, TERM.green("Press '<' to escape with the Crown."));
  }

  render(state);
}

function promptInventory(state) {
  // Inventory uses line mode (temporarily disable raw keypress)
  const p = getPlayer(state);

  state._invPrompt = true;
  TERM.showCursor();
  process.stdin.setRawMode(false);

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.question("inv> ", (answer) => {
    rl.close();

    state._invPrompt = false;
    if (process.stdin.isTTY) process.stdin.setRawMode(true);
    TERM.hideCursor();

    const a = answer.trim();
    if (a.length === 0) {
      pushLog(state, "Inventory closed.");
      render(state);
      return;
    }

    // allow commands: e 0, u 1, d 2
    const acted = handleInventoryCommand(state, a);

    // using inventory should consume a turn if you used something
    if (acted) stepTurn(state);

    render(state);
  });
}

// ------------------------------------------------------------
// Boot
// ------------------------------------------------------------

function main() {
  let state = newGameState();

  // Small input note: since we used 's' for save, move down is 'x' in WASD mode.
  pushLog(state, TERM.dim("Note: 's' = save, 'x' = move down (WASD). Arrows work normally."));

  render(state);

  setupInput((str, key) => handleKey(state, str, key));

  process.on("exit", () => {
    TERM.showCursor();
    TERM.reset();
  });
}

main();
