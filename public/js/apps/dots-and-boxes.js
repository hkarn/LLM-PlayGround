/* LLM PlayGround: Game: Dots and Boxes, with a person or a model in each seat (ui/game-table.js). */
import { el } from '../ui/dom.js';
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
    // Some models took drawn lines for a player's own, or played to "control" part of the board.
    '- Lines belong to no one. A box goes to the player who draws its fourth side, whoever drew the other three, and drawing lines in one part of the board gives you no claim to it. Only boxes score.',
    '- When every line is drawn, the game ends. The player with the most boxes wins; equal counts share the win.',
    '',
    'Notation',
    '- A dot is its column letter and row number, such as b3.',
    '- A line is the two dots it joins: "a1-b1" goes across, "a1-a2" goes down.',
    '- A box is named by its top-left dot: box a1 has the corners a1, b1, a2 and b2, so its sides are a1-b1, a2-b2, a1-a2 and b1-b2.',
    '- Each line is a side of the one or two boxes next to it. A line across is the bottom side of the box above it and the top side of the box below it: b2-c2 is the bottom side of box b1 and the top side of box b2. A line down is the right side of the box to its left and the left side of the box to its right: b2-b3 is the right side of box a2 and the left side of box b2. A line on the edge of the board is a side of one box only.',
    '',
    'Each turn you get the board drawn as text, then the game state as JSON.',
    '- In the drawing, + is a dot, --- a line across and | a line down; a space where a line could be is a line not drawn yet. A letter inside a box is the player who took it; the line under the drawing says which letter is whose. Column letters run along the top and row numbers down the left.',
    '- In the JSON, "you" is your name. It is your turn.',
    '- "players": everyone in turn order, with the boxes each has.',
    '- "moves": every move so far, in order: who made it ("by"), the line drawn, and the boxes it completed ("took"). "skipped" means that player\'s turn was passed.',
    '- "open": the lines not drawn yet. Your move must be one of them.',
    '',
    // Weaker models were so set on not drawing a third side that they left boxes they could close.
    'Your turn',
    '- First find every box that has three sides drawn. Its open fourth side completes it: the box is yours and you draw again. Taking a box never ends your turn, so it gives nothing away by itself.',
    '- Your turn ends only with a line that completes no box. That last line is the one that can leave a box open for the next player.',
  ].join('\n');
}

// The state as the player sees it: the board drawn as text, then JSON with the top-level keys and
// each player and move on a line of its own, so it reads easily in "Sent and answered" and costs
// few tokens. The drawing gives a model the board's shape; the JSON gives it the exact lines.
function stateText(m, seat) {
  return `The board now:\n${boardText(m)}\n\nThe game state:\n${stateJson(m, seat)}`;
}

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

// A letter per player for the text board: the first letter of the name not taken by an earlier
// player (Ada and Adam: A and D), or the player's number.
function marks(m) {
  const used = new Set();
  return m.seats.map((p, i) => {
    const mark = [...String(p.name || '').toUpperCase().replace(/[^A-Z]/g, '')].find((ch) => !used.has(ch)) || String(i + 1);
    used.add(mark);
    return mark;
  });
}

// The board in text, for the models and the export: + dots, --- and | the lines drawn, in each box
// the letter of the player who took it, and under it which letter is whose.
function boardText(m) {
  const { g, drawn, owner } = derive(m);
  const mk = marks(m);
  const n = g.n;
  const out = [`    ${Array.from({ length: n + 1 }, (_, c) => letter(c)).join('   ')}`];
  for (let r = 0; r <= n; r++) {
    let row = String(r + 1).padEnd(4);
    for (let c = 0; c <= n; c++) row += `+${c < n ? (drawn.has(across(c, r)) ? '---' : '   ') : ''}`;
    out.push(row.trimEnd());
    if (r === n) break;
    let mid = '    ';
    for (let c = 0; c <= n; c++) {
      mid += drawn.has(down(c, r)) ? '|' : ' ';
      if (c < n) mid += owner.has(dot(c, r)) ? ` ${mk[owner.get(dot(c, r))]} ` : '   ';
    }
    out.push(mid.trimEnd());
  }
  out.push(`Boxes taken: ${m.seats.map((p, i) => `${mk[i]} = ${p.name}`).join(', ')}`);
  return out.join('\n');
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
  // An image while nothing on it can be clicked; on a person's turn a labelled group, since an image
  // role would hide the line buttons inside it from screen readers.
  const root = svg('svg', { class: 'dab-board', viewBox: `0 0 ${size} ${size}`, role: playable ? 'group' : 'img', 'aria-label': `Dots and Boxes board, ${drawn.size} of ${g.lines.length} lines drawn${playable ? '. Each line you can draw is a button.' : ''}` });
  const mk = marks(m); // the same letters as the text board the models get (Ada A, Adam D)
  for (const b of g.boxes) {
    if (!owner.has(b.id)) continue;
    const p = m.seats[owner.get(b.id)];
    root.append(svg('rect', { x: x(b.c) + 3, y: y(b.r) + 3, width: CELL - 6, height: CELL - 6, rx: 4, fill: p.color, 'fill-opacity': 0.25 }),
      svg('text', { x: x(b.c) + CELL / 2, y: y(b.r) + CELL / 2, class: 'dab-initial', fill: p.color }, mk[owner.get(b.id)]));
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

// How to play, for someone who has never played it: the rules with a small picture each, a tip,
// and how to play on this page. Shown in the "How to play" box above the game.
function mini(lines, { taken = false } = {}) {
  const P = [[15, 15], [65, 15], [15, 65], [65, 65]]; // top-left, top-right, bottom-left, bottom-right
  const SIDES = { top: [0, 1], bottom: [2, 3], left: [0, 2], right: [1, 3] };
  const root = svg('svg', { viewBox: '0 0 80 80', 'aria-hidden': 'true' });
  if (taken) root.append(svg('rect', { x: 19, y: 19, width: 42, height: 42, rx: 3, class: 'dab-mini-box' }), svg('text', { x: 40, y: 40, class: 'dab-initial dab-mini-initial' }, 'Y'));
  for (const [side, kind] of Object.entries(lines)) {
    const [a, b] = SIDES[side];
    root.append(svg('line', { x1: P[a][0], y1: P[a][1], x2: P[b][0], y2: P[b][1], class: kind === 'new' ? 'dab-line dab-mini-new' : 'dab-line' }));
  }
  for (const [x, y] of P) root.append(svg('circle', { cx: x, cy: y, r: 5, class: 'dab-dot' }));
  return root;
}

function howTo() {
  const step = (picture, text) => el('figure', {}, picture, el('figcaption', {}, text));
  return [
    el('p', { text: 'Dots and Boxes is an old pencil-and-paper game for two or more players. The models here play it too, and every move they make comes with their reason, so you can see how they think.' }),
    el('div', { class: 'dab-howto' },
      step(mini({ top: 'new' }), 'On your turn, draw one line between two dots next to each other, across or down.'),
      step(mini({ top: 'old', left: 'old', right: 'old', bottom: 'new' }), 'Draw the fourth side of a box and the box is yours. Then you draw again.'),
      step(mini({ top: 'old', left: 'old', right: 'old', bottom: 'old' }, { taken: true }), 'When every line is drawn, the game ends. The player with the most boxes wins.')),
    el('p', {}, el('strong', { text: 'Tip: ' }), "try not to draw a box's third side, or the next player simply closes it. Late in the game every line gives something away; then give away as few boxes as you can."),
    el('p', {}, el('strong', { text: 'On this page: ' }), 'when it is your turn, the lines you can draw show dotted in your colour. Click one to draw it. The models take their turns on their own, and their reasons show under Moves.'),
  ];
}

export const DOTS_AND_BOXES = {
  id: 'dots-and-boxes',
  noun: 'line',
  // A first game: you against one model, on a 3 × 3 board (24 lines), you first.
  seats: { min: 2, max: 4, defaults: [{ name: 'Human', kind: 'person' }, { name: 'Ada', kind: 'chat' }] },
  options: [{ key: 'size', label: 'Board', title: 'Boxes across and down. A 3 × 3 board has 24 lines, a 4 × 4 board 40.', def: 3,
    values: [[2, '2 × 2 boxes (quick)'], [3, '3 × 3 boxes'], [4, '4 × 4 boxes'], [5, '5 × 5 boxes'], [6, '6 × 6 boxes']] }],
  turn: (m) => derive(m).turn,
  legal,
  play,
  normalize,
  prompt: (m, seat) => ({ rules: rules(m, seat), state: stateText(m, seat) }),
  answer: 'Answer with only a JSON object: {"reason": "…", "move": "…"}. Write "reason" first: start with the boxes you can complete now (or "none"), then a sentence or two on why you pick this line. "move" is the line, written exactly as in "open".',
  reasonHint: 'The boxes you can complete now (or "none"), then why you draw this line, in a sentence or two.',
  moveHint: 'The line you draw: one from "open".',
  retryHint: 'Pick "move" from "open".',
  question: (m, seat) => `Which line should ${m.seats[seat].name} draw now to win the game?`,
  scores,
  result,
  describe: (e) => `${e.move}${e.took?.length ? `, took ${andList(e.took)}` : ''}`,
  again: (e) => (e.took?.length ? `took ${andList(e.took)}` : ''),
  scoreLabel: (n) => (n === 1 ? 'box' : 'boxes'),
  howTo,
  boardText,
  board,
};

export function renderDotsAndBoxes(root) {
  gameTable(root, DOTS_AND_BOXES);
}
