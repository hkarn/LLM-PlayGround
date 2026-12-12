/* LLM PlayGround: Game: Dots and Boxes, with a person or a model in each seat (ui/game-table.js). */
import { gameTable } from '../ui/game-table.js';

// The board: n × n boxes between (n + 1) × (n + 1) dots. Dots are named like a chessboard, column
// letter and row number, with row 1 at the top (b3). A line is the two dots it joins, left one first
// across and top one first down ("a1-b1", "a1-a2"). A box is named by its top-left dot.
const letter = (i) => String.fromCharCode(97 + i);
const dot = (c, r) => `${letter(c)}${r + 1}`;
const across = (c, r) => `${dot(c, r)}-${dot(c + 1, r)}`;
const down = (c, r) => `${dot(c, r)}-${dot(c, r + 1)}`;

const geometries = new Map();
function geometry(n) {
  if (geometries.has(n)) return geometries.get(n);
  const lines = []; // in reading order: a row's lines across, then the lines down from it
  for (let r = 0; r <= n; r++) {
    for (let c = 0; c < n; c++) lines.push({ id: across(c, r), c, r, across: true });
    if (r < n) for (let c = 0; c <= n; c++) lines.push({ id: down(c, r), c, r, across: false });
  }
  const boxes = [];
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) boxes.push({ id: dot(c, r), c, r, sides: [across(c, r), across(c, r + 1), down(c, r), down(c + 1, r)] });
  const g = { n, lines, boxes, ids: new Set(lines.map((l) => l.id)) };
  geometries.set(n, g);
  return g;
}

// Everything follows from the moves: the lines drawn, who owns each box, and whose turn it is. A
// line that takes a box gives the same player another turn; a skipped turn passes to the next.
function derive(m) {
  const g = geometry(m.options.size);
  const drawn = new Set();
  const owner = new Map();
  let turn = 0;
  for (const e of m.moves) {
    if (e.skipped) { turn = (e.seat + 1) % m.seats.length; continue; }
    drawn.add(e.move);
    for (const b of e.took || []) owner.set(b, e.seat);
    turn = e.took?.length ? e.seat : (e.seat + 1) % m.seats.length;
  }
  return { g, drawn, owner, turn: drawn.size === g.lines.length ? -1 : turn };
}

const scores = (m) => {
  const { owner } = derive(m);
  const out = m.seats.map(() => 0);
  for (const seat of owner.values()) out[seat]++;
  return out;
};
const andList = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

function rules(m, seat) {
  const n = m.options.size;
  const names = m.seats.map((p) => p.name);
  return [
    `You are ${names[seat]}, a player in a game of Dots and Boxes against ${andList(names.filter((_, i) => i !== seat))}. Play to win: finish with more boxes than anyone else.`,
    '',
    'Rules',
    `- The board is a grid of ${n + 1} × ${n + 1} dots, in columns a to ${letter(n)} and rows 1 to ${n + 1}, with ${n * n} boxes between them. Row 1 is at the top.`,
    `- The players take turns in this order: ${names.join(', ')}.`,
    '- On your turn you draw one line between two dots next to each other, across or down (never diagonally), where no line is drawn yet.',
    '- If your line completes the fourth side of a box, the box is yours and you draw another line. One line can complete two boxes at once. A line that completes no box ends your turn.',
    '- When every line is drawn, the game ends. The player with the most boxes wins; equal counts share the win.',
    '',
    'Notation',
    '- A dot is its column letter and row number, such as b3.',
    '- A line is the two dots it joins: "a1-b1" goes across, "a1-a2" goes down.',
    '- A box is named by its top-left dot: box a1 has the corners a1, b1, a2 and b2, so its sides are a1-b1, a2-b2, a1-a2 and b1-b2.',
    '',
    'Each turn you get the game state as JSON:',
    '- "you": your name. It is your turn.',
    '- "players": everyone in turn order, with the boxes each has.',
    '- "moves": every move so far, in order: who made it ("by"), the line drawn, and the boxes it completed ("took"). "skipped" means that player\'s turn was passed.',
    '- "open": the lines not drawn yet. Your move must be one of them.',
  ].join('\n');
}

// The state as the player sees it: JSON with the top-level keys and each player and move on a line
// of its own, so it reads easily in "Sent and answered" and costs few tokens.
function stateJson(m, seat) {
  const n = m.options.size;
  const sc = scores(m);
  const j = JSON.stringify;
  const list = (a) => (a.length ? `[\n    ${a.map((x) => j(x)).join(',\n    ')}\n  ]` : '[]');
  const moves = m.moves.map((e) => (e.skipped ? { by: m.seats[e.seat].name, skipped: true }
    : { by: m.seats[e.seat].name, line: e.move, ...(e.took?.length ? { took: e.took } : {}) }));
  return [
    '{',
    `  "you": ${j(m.seats[seat].name)},`,
    `  "dots": ${j({ columns: `a-${letter(n)}`, rows: `1-${n + 1}` })},`,
    `  "players": ${list(m.seats.map((p, i) => ({ name: p.name, boxes: sc[i] })))},`,
    `  "moves": ${list(moves)},`,
    `  "open": ${j(legal(m))}`,
    '}',
  ].join('\n');
}

function legal(m) {
  const { g, drawn } = derive(m);
  return g.lines.map((l) => l.id).filter((id) => !drawn.has(id));
}

function play(m, seat, move) {
  const { g, drawn } = derive(m);
  drawn.add(move);
  const took = g.boxes.filter((b) => b.sides.includes(move) && b.sides.every((x) => drawn.has(x))).map((b) => b.id);
  return { move, took };
}

// What a model wrote as a move, in the board's own form: case, spaces, quotes, dashes and the order
// of the two dots don't matter ("B2 – a2" is a2-b2). Not a line on this board: null.
function normalize(text, m) {
  const t = String(text).toLowerCase().replace(/\s+to\s+/g, '-').replace(/[\s"'`]/g, '').replace(/[–—−]/g, '-');
  const x = t.match(/^([a-z])(\d{1,2})-?([a-z])(\d{1,2})$/);
  if (!x) return null;
  let a = [x[1].charCodeAt(0) - 97, Number(x[2]) - 1];
  let b = [x[3].charCodeAt(0) - 97, Number(x[4]) - 1];
  if (b[1] < a[1] || (b[1] === a[1] && b[0] < a[0])) [a, b] = [b, a];
  const id = `${dot(...a)}-${dot(...b)}`;
  return geometry(m.options.size).ids.has(id) ? id : null;
}

function result(m) {
  const sc = scores(m);
  const best = Math.max(...sc);
  const winners = m.seats.filter((_, i) => sc[i] === best).map((p) => p.name);
  const boxes = `${best} box${best === 1 ? '' : 'es'}`;
  return winners.length === 1 ? `${winners[0]} wins with ${boxes}.` : `${andList(winners)} share the win with ${boxes} each.`;
}

/* ---- The board (SVG) ---- */
const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}, ...kids) => {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null && v !== false) node.setAttribute(k, v);
  node.append(...kids.filter((k) => k != null));
  return node;
};
const CELL = 60;
const PAD = 34;

// Boxes in their owner's colour with the owner's initial, the lines drawn (the last one in its
// player's colour), the dots, and the column and row names. On a person's turn every open line is
// a button: hover or focus shows it in that player's colour, a click or Enter draws it.
function board(m, { playable, color, onPlay, last }) {
  const { g, drawn, owner } = derive(m);
  const n = g.n;
  const size = PAD * 2 + n * CELL;
  const x = (c) => PAD + c * CELL;
  const y = (r) => PAD + r * CELL;
  const ends = (l) => ({ x1: x(l.c), y1: y(l.r), x2: x(l.c + (l.across ? 1 : 0)), y2: y(l.r + (l.across ? 0 : 1)) });
  const root = svg('svg', { class: 'dab-board', viewBox: `0 0 ${size} ${size}`, role: 'img', 'aria-label': `Dots and Boxes board, ${drawn.size} of ${g.lines.length} lines drawn` });
  for (const b of g.boxes) {
    if (!owner.has(b.id)) continue;
    const p = m.seats[owner.get(b.id)];
    root.append(svg('rect', { x: x(b.c) + 3, y: y(b.r) + 3, width: CELL - 6, height: CELL - 6, rx: 4, fill: p.color, 'fill-opacity': 0.25 }),
      svg('text', { x: x(b.c) + CELL / 2, y: y(b.r) + CELL / 2, class: 'dab-initial', fill: p.color }, (p.name || '?')[0].toUpperCase()));
  }
  for (const l of g.lines) {
    if (drawn.has(l.id)) {
      const isLast = last?.move === l.id;
      root.append(svg('line', { ...ends(l), class: `dab-line${isLast ? ' last' : ''}`, style: isLast ? `stroke:${last.color}` : null, 'data-move': l.id }));
    } else if (playable) {
      const btn = svg('g', { class: 'dab-open', tabindex: 0, role: 'button', 'aria-label': `Draw ${l.id}`, 'data-move': l.id },
        svg('title', {}, l.id),
        svg('line', { ...ends(l), class: 'preview', style: `stroke:${color}` }),
        svg('line', { ...ends(l), class: 'hit' }));
      btn.addEventListener('click', () => onPlay(l.id));
      btn.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPlay(l.id); } });
      root.append(btn);
    } else root.append(svg('line', { ...ends(l), class: 'dab-ghost', 'data-move': l.id }));
  }
  for (let r = 0; r <= n; r++) for (let c = 0; c <= n; c++) root.append(svg('circle', { cx: x(c), cy: y(r), r: 5, class: 'dab-dot' }));
  for (let c = 0; c <= n; c++) root.append(svg('text', { x: x(c), y: PAD - 18, class: 'dab-label' }, letter(c)));
  for (let r = 0; r <= n; r++) root.append(svg('text', { x: PAD - 20, y: y(r), class: 'dab-label' }, String(r + 1)));
  return root;
}

export const DOTS_AND_BOXES = {
  id: 'dots-and-boxes',
  noun: 'line',
  seats: { min: 2, max: 4, defaults: [{ name: 'Ada', kind: 'chat' }, { name: 'Bram', kind: 'chat' }, { name: 'Human', kind: 'person' }] },
  options: [{ key: 'size', label: 'Board', title: 'Boxes across and down. A 4 × 4 board has 40 lines, so about 40 moves.', def: 4,
    values: [[2, '2 × 2 boxes (quick)'], [3, '3 × 3 boxes'], [4, '4 × 4 boxes'], [5, '5 × 5 boxes'], [6, '6 × 6 boxes']] }],
  turn: (m) => derive(m).turn,
  legal,
  play,
  normalize,
  prompt: (m, seat) => ({ rules: rules(m, seat), state: stateJson(m, seat) }),
  answer: 'Answer with only a JSON object: {"reason": "…", "move": "…"}. Write "reason" first: a sentence or two on why you pick this line. "move" is the line, written exactly as in "open".',
  moveHint: 'The line you draw: one from "open".',
  retryHint: 'Pick "move" from "open".',
  question: (m, seat) => `Which line should ${m.seats[seat].name} draw now to win the game?`,
  scores,
  result,
  describe: (e) => `${e.move}${e.took?.length ? `, took ${andList(e.took)}` : ''}`,
  board,
};

export function renderDotsAndBoxes(root) {
  gameTable(root, DOTS_AND_BOXES);
}
