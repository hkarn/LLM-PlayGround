/* LLM PlayGround: UI component: the game table for board games (Dots and Boxes). Seats for a
   person or a model, the turn loop, asking a model for a move, the move log with each model's
   reason and reasoning, the cost per seat, and the game kept in this browser. */
import { read, send } from '../adapter.js';
import { errorMessage } from '../core/api.js';
import { provider } from '../core/providers.js';
import { state, store } from '../core/state.js';
import { el } from './dom.js';
import { rememberFold } from './fold.js';
import { modelField } from './model-field.js';
import { curatedOnKey } from './model-picker.js';
import { wait } from './run-step.js';
import { infoBox } from './tool-layout.js';

// A game gives the table its rules; the table does everything around them. A game is an object:
//   id            the app id: the link (#games/<id>) and the storage key (game_<id>)
//   noun          what a move is called ("line"), for messages
//   seats         { min, max, defaults: [{ name, kind }] }, kind 'person', 'chat' or 'decision'
//   options       game settings that apply from the next game: [{ key, label, title, def, values: [[value, text]] }]
//   turn(match)   the index of the seat to move next, or -1 when the game is over
//   legal(match)  the moves open now (strings)
//   play(match, seat, move)   the fields the move adds to its log entry ({ move, took })
//   normalize(text, match)    the move a model's text means, or null
//   prompt(match, seat)       { rules, state }: what the model is (a player out to win), the rules
//                             and the notation, and the game state (JSON) as that seat sees it
//   answer        how to answer, added after the rules for a chat model
//   moveHint      the schema's description of "move"; retryHint: added when a model is asked again
//   question(match, seat)     a decision model's question ("Which line should Ada draw now?")
//   scores(match), result(match), describe(entry), board(match, { playable, color, onPlay, last })
//   again(entry)  why a player moves again ('took b2'), or ''; scoreLabel(n): 'boxes'; howTo(): the
//                 rules for people, shown in the How to play box (open on the first visit)
// A match is plain JSON, kept in localStorage with the players and settings: { options, seats
// (a copy, with the names used in this game), moves, cost (per seat), provider }. Each move entry has
// the seat, the game's fields, and for a model its reason, reasoning, model, usage and raw answer.

export const SEAT_COLORS = ['#7c5cd6', '#d6705c', '#3f9e7a', '#c79a1e', '#3a86c8', '#c2477f'];
const KINDS = { person: 'Person', chat: 'Chat model', decision: 'Decision model' };
const DELAYS = [[0, 'None'], [500, '0.5 s'], [1000, '1 s'], [2000, '2 s'], [4000, '4 s']];
const REASONING_CHARS = 20000; // kept per move; longer reasoning is cut, to keep the saved game small

const uid = () => Math.random().toString(36).slice(2, 10);
const short = (id) => String(id || '').replace(/^~/, '').split('/').pop();
const money = (x) => `${+Number(x).toFixed(6)}`;
const andList = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
const sumUsage = (list) => {
  const out = {};
  for (const u of list) for (const [k, v] of Object.entries(u || {})) if (typeof v === 'number') out[k] = (out[k] || 0) + v;
  return out;
};

// A model's answer as an object: the JSON itself, JSON in a code block, or the first {…} in the text.
export function parseAnswer(text) {
  const t = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const tryParse = (x) => { try { const v = JSON.parse(x); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; } };
  const whole = tryParse(t);
  if (whole) return whole;
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  return a >= 0 && b > a ? tryParse(t.slice(a, b + 1)) : null;
}

// The answer a chat model must give: the reason first, so a model that doesn't think before it
// answers reasons before it commits to a move, then the move, one of the legal ones.
const answerSchema = (legal, moveHint) => ({
  type: 'object',
  properties: {
    reason: { type: 'string', description: 'Why you make this move, in a sentence or two.' },
    move: { type: 'string', enum: legal, description: moveHint },
  },
  required: ['reason', 'move'],
  additionalProperties: false,
});

// A refusal of structured output itself (a 400 or 422 that names it), as opposed to a bad key or
// any other error: the request is then sent again without it, and that model is remembered.
const refusedSchema = (r) => [400, 422].includes(r.status)
  && /response_format|json_schema|structured|schema|not support|unsupported|unrecognized|unknown (field|param)|extra (inputs|fields)|no available provider/i.test(JSON.stringify(r.data || ''));

function defaults(game) {
  return {
    seats: game.seats.defaults.map((x, i) => ({ id: uid(), name: x.name, kind: x.kind, color: SEAT_COLORS[i % SEAT_COLORS.length], chat: {}, decision: {} })),
    options: Object.fromEntries((game.options || []).map((o) => [o.key, o.def])),
    delay: 1000,
    maxTokens: null,
    temperature: null,
    noSchema: {}, // `provider|model` → true: that model refused structured output
    match: null,
  };
}

function load(game) {
  const d = defaults(game);
  try {
    const x = JSON.parse(store.get(`game_${game.id}`) || 'null');
    if (x && Array.isArray(x.seats) && x.seats.length >= game.seats.min) {
      const s = { ...d, ...x, options: { ...d.options, ...x.options }, noSchema: { ...x.noSchema } };
      s.seats = s.seats.map((c, i) => ({ id: c.id || uid(), name: String(c.name || `Player ${i + 1}`), kind: KINDS[c.kind] ? c.kind : 'chat',
        color: /^#[0-9a-f]{6}$/i.test(c.color) ? c.color : SEAT_COLORS[i % SEAT_COLORS.length], chat: { ...c.chat }, decision: { ...c.decision } }));
      if (s.match && !(Array.isArray(s.match.moves) && Array.isArray(s.match.seats) && s.match.options)) s.match = null;
      return s;
    }
  } catch { /* fall through */ }
  return d;
}

export function gameTable(root, game) {
  const s = load(game);
  const save = () => store.set(`game_${game.id}`, JSON.stringify(s));
  // paused: no model moves until Continue (also after a reload, so nothing is spent unasked).
  // problem: a model turn that failed; the game waits for Try again or Skip.
  const run = { busy: false, paused: true, step: false, abort: null, current: -1, since: 0, problem: null, note: null };
  const cfgOf = (seat) => s.seats.find((c) => c.id === seat.id);
  const modelOf = (cfg, kind) => (cfg?.[kind]?.[state.provider] || '').trim();
  const noDecisions = () => Boolean(provider()?.unsupported?.includes('decision'));
  const onScreen = () => root.isConnected && root.getClientRects().length > 0;
  const next = () => (s.match ? game.turn(s.match) : -1);

  // A chat seat with no model on this provider gets one of the tested chat models on the key
  // (providers/curated-models.json, cheapest first; drafts left out), a different one per seat
  // where there are enough, so a first game can start at once. It shows in the seat like a model
  // the user picked, and can be changed the same way.
  function fillModels() {
    const found = Object.entries(curatedOnKey('chat') || {}).filter(([, e]) => !e.draft).map(([id]) => id);
    if (!found.length) return false;
    let changed = false;
    let k = 0;
    for (const c of s.seats) {
      if (c.kind !== 'chat') continue;
      const id = found[k++ % found.length];
      if (modelOf(c, 'chat')) continue;
      c.chat = { ...c.chat, [state.provider]: id };
      changed = true;
    }
    if (changed) save();
    return changed;
  }

  /* ---- Asking a model ---- */
  const addCost = (seat, usage) => {
    const c = Number(usage?.cost);
    if (!Number.isFinite(c) || !c) return;
    s.match.cost = { ...s.match.cost, [seat]: (s.match.cost?.[seat] || 0) + c };
  };

  // One chat request, streamed (a long think keeps the connection busy, so a VPN that drops silent
  // connections can't cut it), with structured output unless this model has refused it before.
  async function chat(model, messages, schema, signal) {
    const base = { model, messages, max_tokens: s.maxTokens || undefined, temperature: s.temperature ?? undefined };
    const key = `${state.provider}|${model}`;
    let structured = !s.noSchema[key];
    const format = { response_format: { type: 'json_schema', json_schema: { name: 'move', strict: true, schema } } };
    let { resp } = await send('chat', { ...base, extra: structured ? format : undefined }, { signal, stream: true });
    if (structured && !resp.ok && refusedSchema(resp)) {
      s.noSchema[key] = true;
      structured = false;
      ({ resp } = await send('chat', base, { signal, stream: true }));
    }
    if (!resp.ok) throw new Error(errorMessage(resp));
    const a = read('chat', resp);
    return { text: a.text || '', reasoning: typeof a.reasoning === 'string' ? a.reasoning : '', model: a.model || model, usage: a.usage, structured };
  }

  // A chat model gets the rules (with what it is and that it plays to win) and the state, and
  // answers { reason, move }. An answer that can't be played is sent back once with what was wrong;
  // a second one leaves the choice to the user (Try again or Skip).
  async function askChat(m, seat, signal) {
    const who = m.seats[seat];
    const model = modelOf(cfgOf(who), 'chat');
    if (!model) throw new Error(`${who.name} has no chat model. Pick one under Players and settings.`);
    const legal = game.legal(m);
    const p = game.prompt(m, seat);
    const messages = [{ role: 'system', content: `${p.rules}\n\n${game.answer}` }, { role: 'user', content: p.state }];
    const usages = [];
    let problem = '';
    let r = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      r = await chat(model, messages, answerSchema(legal, game.moveHint), signal);
      usages.push(r.usage);
      addCost(seat, r.usage);
      const ans = parseAnswer(r.text);
      const said = typeof ans?.move === 'string' ? ans.move.trim() : '';
      const move = said ? game.normalize(said, m) : null;
      if (move && legal.includes(move)) {
        return { move, reason: typeof ans.reason === 'string' ? ans.reason.trim() : '', reasoning: r.reasoning.slice(0, REASONING_CHARS),
          raw: r.text, model: r.model, usage: sumUsage(usages), structured: r.structured, retried: attempt ? problem : undefined };
      }
      problem = !ans ? 'the answer was not a JSON object with "reason" and "move"'
        : !said ? 'the answer had no "move"'
          : `"${said}" is not one of the open ${game.noun}s`;
      messages.push({ role: 'assistant', content: r.text || '(empty answer)' },
        { role: 'user', content: `That can't be played: ${problem}. Answer again with only the JSON object. ${game.retryHint}` });
    }
    return { problem: `Twice an answer that can't be played: ${problem}.`, raw: r?.text, reasoning: r?.reasoning };
  }

  // A decision model gets the same rules and state, and one choice question whose options are the
  // legal moves; it answers with a probability per move, and the most likely one is played.
  async function askDecision(m, seat, signal) {
    const who = m.seats[seat];
    if (noDecisions()) throw new Error(`${provider()?.label || 'This provider'} has no decisions endpoint. Give ${who.name} a chat model, or switch provider.`);
    const model = modelOf(cfgOf(who), 'decision');
    if (!model) throw new Error(`${who.name} has no decision model. Pick one under Players and settings.`);
    const legal = game.legal(m);
    const p = game.prompt(m, seat);
    const questions = { move: { type: 'choice', instructions: game.question(m, seat), criteria: Object.fromEntries(legal.map((x) => [x, null])) } };
    const { resp } = await send('decision', { model, state: `${p.rules}\n\nThe game state:\n${p.state}`, questions }, { signal });
    if (!resp.ok) throw new Error(errorMessage(resp));
    const { answers, usage } = read('decision', resp);
    addCost(seat, usage);
    const a = answers?.move;
    const raw = JSON.stringify(a ?? resp.data, null, 1);
    if (!a || a.type === 'refusal') return { problem: `The decision model gave no answer${a?.refusal || a?.reason ? `: ${a.refusal || a.reason}` : ''}.`, raw };
    // Probabilities keyed by option, or by index with a legend, or a list of { value, probability }.
    const byName = {};
    const probs = a.probabilities;
    if (Array.isArray(probs)) for (const x of probs) byName[a.legend?.[x.value] ?? x.value] = Number(x.probability);
    else for (const [k, v] of Object.entries(probs || {})) byName[a.legend?.[k] ?? k] = Number(v);
    if (!Object.keys(byName).length && a.choice) byName[a.choice] = 1;
    const odds = legal.map((x) => [x, Number.isFinite(byName[x]) ? byName[x] : 0]).sort((x, y) => y[1] - x[1]);
    if (!(odds[0]?.[1] > 0)) return { problem: `The decision model named none of the open ${game.noun}s.`, raw };
    return { move: odds[0][0], odds: odds.filter((x) => x[1] > 0).slice(0, 5), raw, model, usage };
  }

  /* ---- Turns ---- */
  async function modelTurn(seat) {
    const m = s.match;
    const who = m.seats[seat];
    run.current = seat; run.since = Date.now(); run.note = null;
    run.abort = new AbortController();
    render();
    try {
      const r = who.kind === 'decision' ? await askDecision(m, seat, run.abort.signal) : await askChat(m, seat, run.abort.signal);
      if (s.match !== m) return; // a new game started meanwhile
      if (r.problem) run.problem = { seat, text: r.problem, raw: r.raw, reasoning: r.reasoning };
      else m.moves.push({ seat, kind: who.kind, ...r, ...game.play(m, seat, r.move), ms: Date.now() - run.since });
    } catch (err) {
      if (err?.name === 'AbortError') { run.paused = true; run.note = { text: `Stopped: ${who.name}'s answer was cancelled. Continue asks again.` }; } else if (s.match === m) run.problem = { seat, text: err.message };
    } finally {
      run.abort = null; run.current = -1;
      save();
    }
  }

  // The game goes on while it is a model's turn and nothing stops it: Pause, a problem, a person's
  // turn, the end, or the game no longer on screen (another app or tab), so nothing is spent unseen.
  async function loop() {
    if (run.busy || !s.match) return;
    run.busy = true;
    render();
    try {
      for (;;) {
        const seat = next();
        if (seat < 0 || run.problem || s.match.seats[seat].kind === 'person') break;
        if (run.paused && !run.step) break;
        if (!onScreen()) { run.paused = true; run.note = { text: 'Paused while the game was not on screen.' }; break; }
        const stepping = run.step;
        run.step = false;
        await modelTurn(seat);
        if (stepping) { run.paused = true; break; }
        if (run.problem || run.paused) break;
        render();
        const after = next();
        if (s.delay && after >= 0 && s.match.seats[after].kind !== 'person') {
          run.abort = new AbortController();
          try { await wait(s.delay, run.abort.signal); } catch { run.paused = true; break; } finally { run.abort = null; }
        }
      }
    } finally {
      run.busy = false;
      render();
    }
  }

  function personMove(move) {
    const m = s.match;
    const seat = next();
    if (!m || run.busy || seat < 0 || m.seats[seat].kind !== 'person' || !game.legal(m).includes(move)) return;
    m.moves.push({ seat, ...game.play(m, seat, move), kind: 'person' });
    run.paused = false; run.note = null;
    save();
    render();
    loop();
  }

  function newGame() {
    if (run.busy) return;
    if (s.match && next() >= 0 && s.match.moves.length && !confirm('End this game and start a new one?')) return;
    // Every model seat needs its model on this provider; names must differ (the prompt uses them).
    const missing = s.seats.filter((c) => c.kind !== 'person' && !modelOf(c, c.kind)).map((c) => c.name || 'a player');
    if (missing.length) { run.note = { text: `Pick a model for ${andList(missing)} under Players and settings.`, warn: true }; settings.open = true; render(); return; }
    if (noDecisions() && s.seats.some((c) => c.kind === 'decision')) { run.note = { text: `${provider()?.label} has no decisions endpoint: give every decision seat a chat model.`, warn: true }; settings.open = true; render(); return; }
    const used = new Set();
    const seats = s.seats.map((c, i) => {
      const base = c.name.trim() || `Player ${i + 1}`;
      let name = base;
      for (let k = 2; used.has(name.toLowerCase()); k++) name = `${base} ${k}`;
      used.add(name.toLowerCase());
      return { id: c.id, name, color: c.color, kind: c.kind };
    });
    s.match = { id: uid(), started: new Date().toISOString(), provider: state.provider, options: { ...s.options }, seats, moves: [], cost: {} };
    run.problem = null; run.note = null; run.paused = false;
    save();
    render();
    loop();
  }

  /* ---- Drawing ---- */
  const avatar = (name, color) => el('span', { class: 'gc-avatar gt-avatar', style: `background:${color}`, text: (name || '?')[0].toUpperCase() });
  const statusBox = el('div', { class: 'gt-status' });
  const boardBox = el('div', { class: 'gt-board' });
  const seatsBox = el('div', { class: 'gt-seats' });
  const logBox = el('div', { class: 'gt-log' });

  const newBtn = el('button', { type: 'button', text: 'New game', onclick: newGame });
  const continueBtn = el('button', { type: 'button', class: 'primary', text: 'Continue', onclick: () => { run.paused = false; run.note = null; loop(); } });
  const stepBtn = el('button', { type: 'button', class: 'secondary', text: 'One move', title: 'Let the next model make one move, then pause', onclick: () => { run.step = true; run.note = null; loop(); } });
  const pauseBtn = el('button', { type: 'button', class: 'secondary', text: 'Pause', title: 'Pause after the move being made', onclick: () => { run.paused = true; render(); } });
  const stopBtn = el('button', { type: 'button', class: 'secondary', text: 'Stop', title: 'Cancel the answer being written and pause', onclick: () => { run.paused = true; run.abort?.abort(); } });

  let ticker = null;
  function renderStatus() {
    const m = s.match;
    const seat = next();
    const who = m && seat >= 0 ? m.seats[seat] : null;
    const parts = [];
    if (run.problem && m) {
      const p = m.seats[run.problem.seat];
      parts.push(el('div', { class: 'gt-problem' },
        el('div', {}, el('strong', { text: `${p.name}: ` }), run.problem.text),
        el('div', { class: 'row' },
          el('button', { type: 'button', class: 'primary', text: 'Try again', title: `Ask ${p.name} again`, onclick: () => { run.problem = null; run.paused = false; loop(); } }),
          el('button', { type: 'button', class: 'secondary', text: `Skip ${p.name}'s turn`, title: 'Pass this turn to the next player', onclick: () => {
            m.moves.push({ seat: run.problem.seat, skipped: true, kind: p.kind, problem: run.problem.text });
            run.problem = null; run.paused = false; save(); render(); loop();
          } })),
        run.problem.raw ? el('details', {}, el('summary', { text: 'Its last answer' }), el('pre', { class: 'gt-pre', text: run.problem.raw })) : null,
        run.problem.reasoning ? el('details', {}, el('summary', { text: 'Its reasoning' }), el('pre', { class: 'gt-pre', text: run.problem.reasoning })) : null));
    } else if (!m) {
      const who = s.seats.map((c) => (c.kind === 'person' ? `${c.name} (you)` : `${c.name} (${short(modelOf(c, c.kind)) || 'no model yet'})`));
      parts.push(el('span', {}, el('strong', { text: 'Ready to play: ' }), `${andList(who)}. Press `, el('strong', { text: 'New game' }), ' to start, or change the players under Players and settings.'));
    } else if (seat < 0) parts.push(el('strong', { text: game.result(m) }), el('span', { class: 'muted', text: 'Press New game to play again.' }));
    else if (run.current >= 0) {
      const sec = Math.round((Date.now() - run.since) / 1000);
      parts.push(avatar(who.name, who.color), el('span', {}, el('strong', { text: who.name }), ` is thinking… ${sec} s`));
    } else if (who.kind === 'person') {
      // After a box, the same player goes again: say why.
      const last = m.moves.at(-1);
      const again = last && !last.skipped && last.seat === seat ? game.again?.(last) : '';
      parts.push(avatar(who.name, who.color), el('span', {}, el('strong', { text: who.name }),
        again ? ` ${again} and goes again: click another dotted ${game.noun}.` : `'s turn: click one of the dotted ${game.noun}s on the board.`));
    }
    else if (run.paused) parts.push(el('span', {}, 'Paused. ', el('strong', { text: who.name }), ' is next.'));
    else parts.push(el('span', {}, el('strong', { text: who.name }), ' is next.'));
    if (run.note) parts.push(el('div', { class: `small ${run.note.warn ? 'gt-warn' : 'muted'}`, text: run.note.text }));
    statusBox.replaceChildren(...parts);
    // While a model thinks, its seconds count up.
    if (run.current >= 0 && !ticker) ticker = setInterval(() => (run.current >= 0 ? renderStatus() : (clearInterval(ticker), ticker = null)), 1000);
  }

  function renderBoard() {
    const m = s.match;
    if (!m) { boardBox.replaceChildren(game.board({ options: { ...s.options }, seats: s.seats, moves: [] }, { playable: false })); return; }
    const seat = next();
    const playable = !run.busy && seat >= 0 && !run.problem && m.seats[seat].kind === 'person';
    const last = [...m.moves].reverse().find((e) => !e.skipped);
    boardBox.replaceChildren(game.board(m, { playable, color: seat >= 0 ? m.seats[seat].color : null, onPlay: personMove, last: last ? { move: last.move, color: m.seats[last.seat].color } : null }));
  }

  function renderControls() {
    const m = s.match;
    const seat = next();
    const over = !m || seat < 0;
    const modelNext = !over && m.seats[seat].kind !== 'person';
    newBtn.className = over ? 'primary' : 'secondary';
    continueBtn.hidden = over || !run.paused || run.busy || Boolean(run.problem) || !modelNext;
    stepBtn.hidden = continueBtn.hidden;
    pauseBtn.hidden = over || run.paused || !run.busy;
    stopBtn.hidden = !run.busy || run.current < 0;
    newBtn.disabled = run.busy;
  }

  function renderSeats() {
    const m = s.match;
    const seats = m ? m.seats : s.seats;
    const scores = m ? game.scores(m) : [];
    const seat = next();
    const total = m ? Object.values(m.cost || {}).reduce((a, b) => a + b, 0) : 0;
    seatsBox.replaceChildren(...seats.map((p, i) => {
      const cfg = cfgOf(p);
      const model = p.kind === 'person' ? '' : modelOf(cfg, p.kind);
      const what = p.kind === 'person' ? 'you' : `${p.kind === 'decision' ? 'decision · ' : ''}${short(model) || 'no model'}`;
      return el('div', { class: `gt-seat${m && i === seat ? ' turn' : ''}${run.current === i ? ' thinking' : ''}`, title: model || undefined },
        avatar(p.name, p.color),
        el('div', { class: 'gt-seat-text' }, el('strong', { text: p.name }), el('div', { class: 'muted small ellip', text: what })),
        m ? el('div', { class: 'gt-score' }, String(scores[i] ?? 0), game.scoreLabel ? el('span', { class: 'muted small', text: ` ${game.scoreLabel(scores[i] ?? 0)}` }) : null) : null,
        m && m.cost?.[i] ? el('div', { class: 'muted small gt-cost', text: money(m.cost[i]) }) : null);
    }), total ? el('div', { class: 'muted small', text: `This game has cost ${money(total)}.` }) : '');
  }

  // Newest first. Each model move shows its reason; the reasoning text, the decision model's top
  // choices and what was sent and answered are folded under it. Hovering a move marks it on the board.
  function renderLog() {
    const m = s.match;
    if (!m || !m.moves.length) { logBox.replaceChildren(el('div', { class: 'muted gt-empty', text: 'Every move shows here. A model\'s move comes with its reason, so you can follow how it thinks.' })); return; }
    const items = m.moves.map((e, i) => {
      const who = m.seats[e.seat] || { name: '?', color: '#888' };
      const meta = [e.model ? short(e.model) : '', e.usage?.cost ? money(e.usage.cost) : '', e.ms ? `${(e.ms / 1000).toFixed(1)} s` : ''].filter(Boolean).join(' · ');
      const sent = () => {
        const p = game.prompt({ ...m, moves: m.moves.slice(0, i) }, e.seat);
        return `${p.rules}${e.kind === 'chat' ? `\n\n${game.answer}` : ''}\n\n--- state ---\n${p.state}`;
      };
      const details = el('details', { class: 'gt-more' }, el('summary', { text: 'Sent and answered' }));
      // Built when opened: the prompt is rebuilt from the moves before this one.
      details.addEventListener('toggle', () => {
        if (!details.open || details.dataset.filled) return;
        details.dataset.filled = '1';
        details.append(el('div', { class: 'muted small', text: 'Sent:' }), el('pre', { class: 'gt-pre', text: sent() }),
          el('div', { class: 'muted small', text: 'Answered:' }), el('pre', { class: 'gt-pre', text: e.raw || '' }));
      });
      const node = el('div', { class: `gt-entry${e.skipped ? ' skipped' : ''}`, 'data-move': e.move || undefined },
        el('span', { class: 'gt-num muted small', text: String(i + 1) }),
        avatar(who.name, who.color),
        el('div', { class: 'gt-entry-text' },
          el('div', {}, el('strong', { text: who.name }), ' ', e.skipped ? el('span', { class: 'muted', text: 'turn skipped' }) : el('code', { text: game.describe(e) }),
            e.retried ? el('span', { class: 'tag gt-tag-warn', title: `First answer: ${e.retried}`, text: 'asked twice' }) : null,
            e.kind === 'chat' && e.structured === false ? el('span', { class: 'tag', title: 'This model refused structured output, so it was asked for the JSON in words', text: 'no schema' }) : null,
            meta ? el('span', { class: 'muted small', text: ` ${meta}` }) : null),
          e.skipped && e.problem ? el('div', { class: 'muted small', text: e.problem }) : null,
          e.reason ? el('div', { class: 'gt-reason', text: e.reason }) : null,
          e.odds?.length ? el('div', { class: 'gt-odds small' }, ...e.odds.map(([x, p]) => el('span', { class: 'gc-chip', text: `${x} ${Math.round(p * 100)} %` }))) : null,
          e.reasoning ? el('details', { class: 'gt-more' }, el('summary', { text: 'Reasoning' }), el('pre', { class: 'gt-pre', text: e.reasoning })) : null,
          e.kind === 'person' || e.skipped ? null : details));
      if (e.move) {
        const mark = (on) => boardBox.querySelector(`[data-move="${e.move}"]`)?.classList.toggle('gt-hl', on);
        node.addEventListener('mouseenter', () => mark(true));
        node.addEventListener('mouseleave', () => mark(false));
      }
      return node;
    });
    logBox.replaceChildren(...items.reverse());
  }

  function render() {
    renderStatus(); renderBoard(); renderControls(); renderSeats(); renderLog(); updateSettingsLine();
  }

  /* ---- Players and settings ---- */
  const seatList = el('div', { class: 'gt-seat-list' });
  function renderSeatEditor() {
    const decisionsOff = noDecisions();
    seatList.replaceChildren(...s.seats.map((c, i) => {
      const kind = el('select', { 'aria-label': `What plays ${c.name}` }, ...Object.entries(KINDS).map(([k, label]) => el('option', {
        value: k, selected: c.kind === k || undefined,
        disabled: (k === 'decision' && decisionsOff && c.kind !== 'decision') || undefined,
        text: k === 'decision' && decisionsOff ? `${label} (not on this provider)` : label,
      })));
      kind.addEventListener('change', () => { c.kind = kind.value; if (run.note?.warn) run.note = null; fillModels(); save(); renderSeatEditor(); render(); });
      const name = el('input', { value: c.name, 'aria-label': 'Name', placeholder: 'Name' });
      name.addEventListener('change', () => { c.name = name.value.trim() || c.name; name.value = c.name; save(); render(); });
      const color = el('input', { type: 'color', value: c.color, 'aria-label': `${c.name}'s colour` });
      color.addEventListener('change', () => { c.color = color.value; save(); render(); });
      let model = null;
      if (c.kind !== 'person') {
        const f = modelField({ value: modelOf(c, c.kind), placeholder: c.kind === 'decision' ? 'a decision model' : 'a chat model', 'aria-label': `${c.name}'s model` }, c.kind);
        f.input.addEventListener('change', () => { c[c.kind] = { ...c[c.kind], [state.provider]: f.input.value.trim() }; if (run.note?.warn) run.note = null; save(); render(); });
        model = f.wrap;
      }
      return el('div', { class: 'gt-seat-edit' },
        el('span', { class: 'muted small gt-num', text: String(i + 1) }), color, name, kind, model || el('span', { class: 'muted small', text: 'plays on the board' }),
        el('button', { type: 'button', class: 'icon-btn', title: `Remove ${c.name}`, 'aria-label': `Remove ${c.name}`, text: '×', disabled: s.seats.length <= game.seats.min || undefined,
          onclick: () => { s.seats.splice(i, 1); save(); renderSeatEditor(); render(); } }));
    }), el('button', {
      type: 'button', class: 'secondary', text: '+ Add player', disabled: s.seats.length >= game.seats.max || undefined,
      onclick: () => {
        const last = s.seats.at(-1);
        s.seats.push({ id: uid(), name: `Player ${s.seats.length + 1}`, kind: 'chat', color: SEAT_COLORS.find((x) => !s.seats.some((c) => c.color === x)) || SEAT_COLORS[0], chat: { ...last?.chat }, decision: { ...last?.decision } });
        fillModels(); save(); renderSeatEditor(); render();
      },
    }));
  }

  const field = (label, node, title) => el('label', { title }, label, node);
  const numberField = (key, attrs) => {
    const input = el('input', { type: 'number', value: s[key] ?? '', ...attrs });
    input.addEventListener('change', () => { const v = input.value.trim(); s[key] = v === '' || !Number.isFinite(Number(v)) ? null : Number(v); save(); });
    return input;
  };
  const optionFields = (game.options || []).map((o) => {
    const sel = el('select', {}, ...o.values.map(([v, text]) => el('option', { value: String(v), text, selected: String(s.options[o.key]) === String(v) || undefined })));
    sel.addEventListener('change', () => { const v = o.values.find(([x]) => String(x) === sel.value)?.[0]; s.options[o.key] = v; save(); updateSettingsLine(); });
    return field(o.label, sel, o.title);
  });
  const delaySel = el('select', {}, ...DELAYS.map(([v, text]) => el('option', { value: String(v), text, selected: s.delay === v || undefined })));
  delaySel.addEventListener('change', () => { s.delay = Number(delaySel.value); save(); });

  const settingsLine = el('span', { class: 'gc-settings-line muted' });
  function updateSettingsLine() {
    const opts = (game.options || []).map((o) => o.values.find(([v]) => v === s.options[o.key])?.[1]).filter(Boolean);
    settingsLine.textContent = [...s.seats.map((c) => `${c.name} (${c.kind === 'person' ? 'you' : short(modelOf(c, c.kind)) || 'no model'})`), ...opts].join(' · ');
  }
  const settings = el('details', { class: 'gc-settings gt-settings' },
    el('summary', {}, el('strong', { text: '⚙ Players and settings' }), settingsLine),
    el('div', { class: 'muted small', text: 'Players take turns in this order. Each is a person (you, or a friend at the same screen) or a model. With no person, the models play each other and you watch. A new model player starts on a cheap model we have tested. Changes apply from the next game, except a model, which can change at any time.' }),
    seatList,
    el('div', { class: 'grid3' },
      ...optionFields,
      field('Pause between model moves', delaySel, 'So you can follow the game'),
      field('Max tokens per answer', numberField('maxTokens', { min: 1, placeholder: 'provider default' }), 'Empty: the provider\'s default. Reasoning models need room to think.'),
      field('Temperature', numberField('temperature', { min: 0, max: 2, step: 0.1, placeholder: 'default' }), 'Empty: the model\'s default')));
  rememberFold(settings, `game_${game.id}_settings`, false);

  // The provider may change while the game is open: show that provider's models.
  document.getElementById('provider')?.addEventListener('change', () => { fillModels(); renderSeatEditor(); render(); });
  document.addEventListener('models-changed', () => { if (fillModels()) { renderSeatEditor(); render(); } });

  root.append(el('div', { class: 'game-table' },
    game.howTo ? infoBox(`game_${game.id}`, 'How to play · Privacy', ...game.howTo(), el('p', { class: 'muted small', text: 'Privacy: the game runs in your browser and is kept there. Nothing is sent anywhere except the models\' turns, which go with your key to your provider.' })) : null,
    settings,
    el('div', { class: 'gt-play' },
      el('div', { class: 'gt-main' }, statusBox, el('div', { class: 'row gt-controls' }, continueBtn, stepBtn, pauseBtn, stopBtn, newBtn), boardBox, seatsBox),
      el('div', { class: 'gt-side' }, el('strong', { text: 'Moves' }), logBox))));
  fillModels();
  renderSeatEditor();
  render();
}
