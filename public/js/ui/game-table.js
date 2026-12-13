/* LLM PlayGround: UI component: the game table for board games (Dots and Boxes). Seats for a
   person or a model, the turn loop, asking a model for a move, the move log with each model's
   reason and reasoning, the cost per seat, and the game kept in this browser. */
import { chatDelta, read, send, spec } from '../adapter.js';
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
//   boardText(match)  the board drawn in text, for the export
// The players and settings are set up first (s.seats, s.options), then Start game copies them into a
// match and locks them until Reset. A match is plain JSON, kept in localStorage with the setup:
// { options, seats (a copy: the names used in this game, and for a model player the model on the
// game's provider, its reasoning level and its play hints), moves, cost (per seat), provider }. Each
// move entry has the seat, the game's fields, and for a model its reason, reasoning, model, usage and
// raw answer.

export const SEAT_COLORS = ['#7c5cd6', '#d6705c', '#3f9e7a', '#c79a1e', '#3a86c8', '#c2477f', '#1f9fb3', '#8a6240', '#7d9a1f', '#b8323f'];
const KINDS = { person: 'Person', chat: 'Chat model', decision: 'Decision model' };
// How much a chat model reasons, per player. The request fields for each level come from the
// provider file (endpoints.chat.reasoningLevels; false where the provider can't set it).
const REASONING = { default: 'Model default', none: 'Off', low: 'Low', medium: 'Medium', high: 'High' };
const DELAYS = [[0, 'None'], [500, '0.5 s'], [1000, '1 s'], [2000, '2 s'], [4000, '4 s']];
const REASONING_CHARS = 20000; // kept per move; longer reasoning is cut, to keep the saved game small
// Play hints: advice the person setting up a game gives one player's model, and no other. The rules
// stay the same for every player, so a game still compares models fairly; hints come after them,
// before the answer format, and every move made with hints is marked and exported with them.
const HINTS_MAX = 2000;
const hintsOf = (cfg) => (typeof cfg?.hints === 'string' ? cfg.hints.trim().slice(0, HINTS_MAX) : '');
const withHints = (rules, hints) => (hints ? `${rules}\n\nPlay hints for you, from the person who set up this game:\n${hints}` : rules);
// What a model player plays a game with, copied from its setup into the match when the game starts:
// its model on the game's provider, its reasoning level (a chat model) and its play hints.
const playWith = (c, kind, prov) => (kind === 'person' ? {} : {
  model: (c?.[kind]?.[prov] || '').trim(),
  reasoning: kind === 'chat' && REASONING[c?.reasoning] && c.reasoning !== 'default' ? c.reasoning : undefined,
  hints: hintsOf(c) || undefined,
});

const uid = () => Math.random().toString(36).slice(2, 10);
const short = (id) => String(id || '').replace(/^~/, '').split('/').pop();
const money = (x) => `$${+Number(x).toFixed(6)}`;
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

// A string field of a JSON answer that is still arriving: what has come of it so far ("reason"
// while the model writes it), or '' before the field starts.
export function partialField(text, key) {
  const m = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)`).exec(String(text || ''));
  if (!m) return '';
  return m[1].replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\(.)/g, '$1');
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
    noReasoning: {}, // `provider|model|level` → true: that model refused that reasoning level
    match: null,
  };
}

function load(game) {
  const d = defaults(game);
  try {
    const x = JSON.parse(store.get(`game_${game.id}`) || 'null');
    if (x && Array.isArray(x.seats) && x.seats.length >= game.seats.min) {
      const s = { ...d, ...x, options: { ...d.options, ...x.options }, noSchema: { ...x.noSchema }, noReasoning: { ...x.noReasoning } };
      s.seats = s.seats.map((c, i) => ({ id: c.id || uid(), name: String(c.name || `Player ${i + 1}`), kind: KINDS[c.kind] ? c.kind : 'chat',
        color: /^#[0-9a-f]{6}$/i.test(c.color) ? c.color : SEAT_COLORS[i % SEAT_COLORS.length], chat: { ...c.chat }, decision: { ...c.decision },
        reasoning: REASONING[c.reasoning] ? c.reasoning : 'default', hints: hintsOf(c) }));
      if (s.match && !(Array.isArray(s.match.moves) && Array.isArray(s.match.seats) && s.match.options)) s.match = null;
      if (s.match) {
        // A game saved before matches kept what each model player plays with: copied in now from the
        // setup (or, for a player removed during it, from the settings it had then).
        const setupOf = (p) => s.seats.find((c) => c.id === p.id) || s.match.gone?.[p.id];
        s.match.seats = s.match.seats.map((p) => {
          const x = p.kind === 'person' || typeof p.model === 'string' ? p : { ...p, ...playWith(setupOf(p), p.kind, s.match.provider || state.provider) };
          return { ...x, reasoning: REASONING[x.reasoning] ? x.reasoning : undefined, hints: hintsOf(x) || undefined };
        });
        delete s.match.gone;
      }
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
  const onScreen = () => root.isConnected && root.getClientRects().length > 0;
  const next = () => (s.match ? game.turn(s.match) : -1);
  const ongoing = () => Boolean(s.match) && next() >= 0;
  // While a game is on the board (being played or over), the players and settings are locked:
  // Reset ends the game and unlocks them. The pause between model moves can change at any time.
  const locked = () => Boolean(s.match);
  // A game stays on the provider it started on, like a video job: its requests, models and
  // structured-output memory are that provider's even if the page switches provider meanwhile.
  // With no game on the board it is the selected provider.
  const prov = () => s.match?.provider || state.provider;
  const modelOf = (cfg, kind, id = prov()) => (cfg?.[kind]?.[id] || '').trim();
  const noDecisions = (id = prov()) => Boolean(provider(id)?.unsupported?.includes('decision'));
  // What a model was sent for a move, as shown under it: the rules (with that player's hints, if it
  // had any) and the state, and for a decision model its question and the options (the open moves).
  const sentFor = (m, seat, kind, hints = '') => {
    const p = game.prompt(m, seat);
    const rules = withHints(p.rules, hints);
    return kind === 'decision'
      ? `${rules}\n\n${p.state}\n\n--- question ---\n${game.question(m, seat)}\nOptions: ${game.legal(m).join(', ')}`
      : `${rules}\n\n${game.answer}\n\n--- state ---\n${p.state}`;
  };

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
      if (modelOf(c, 'chat', state.provider)) continue;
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
  // onDelta({ text, reasoning }) gets each new piece of the answer while it streams in.
  // level: the player's reasoning level ('default' sends nothing). A refusal of the level (a 400 or
  // 422 that names reasoning, effort or thinking) sends the request again without it, and the model
  // is remembered for that level; a refusal of the schema the same way. Either is shown on the move.
  async function chat(model, messages, schema, signal, onDelta, level = 'default') {
    const base = { model, messages, max_tokens: s.maxTokens || undefined, temperature: s.temperature ?? undefined };
    const id = prov();
    const key = `${id}|${model}`;
    const levels = spec('chat', id).reasoningLevels;
    let structured = !s.noSchema[key];
    let reasoning = level !== 'default' && levels?.[level] && !s.noReasoning[`${key}|${level}`] ? level : '';
    let reasoningRefused = level !== 'default' && levels?.[level] && !reasoning ? level : '';
    const format = { response_format: { type: 'json_schema', json_schema: { name: 'move', strict: true, schema } } };
    const onEvent = onDelta ? (e) => { const d = chatDelta(e); if (d.text || d.reasoning) onDelta(d); } : undefined;
    let resp;
    for (let tries = 0; tries < 3; tries++) {
      const extra = { ...(structured ? format : {}), ...(reasoning ? levels[reasoning] : {}) };
      ({ resp } = await send('chat', { ...base, extra: Object.keys(extra).length ? extra : undefined }, { signal, stream: true, onEvent, provider: id }));
      if (resp.ok || ![400, 422].includes(resp.status)) break;
      const said = JSON.stringify(resp.data || '');
      if (reasoning && (/reasoning|effort|thinking/i.test(said) || (!structured && refusedSchema(resp)))) {
        s.noReasoning[`${key}|${reasoning}`] = true;
        reasoningRefused = reasoning;
        reasoning = '';
      } else if (structured && refusedSchema(resp)) {
        s.noSchema[key] = true;
        structured = false;
      } else break;
    }
    if (!resp.ok) throw new Error(errorMessage(resp));
    const a = read('chat', resp, id);
    return { text: a.text || '', reasoning: typeof a.reasoning === 'string' ? a.reasoning : '', model: a.model || model, usage: a.usage, structured,
      level: reasoning || undefined, levelRefused: reasoningRefused || undefined };
  }

  // A chat model gets the rules (with what it is and that it plays to win) and the state, and
  // answers { reason, move }. An answer that can't be played is sent back once with what was wrong;
  // a second one leaves the choice to the user (Try again or Skip).
  async function askChat(m, seat, signal) {
    const who = m.seats[seat];
    const model = who.model;
    if (!model) throw new Error(`${who.name} has no chat model. Reset, then pick one under Players and settings.`);
    const legal = game.legal(m);
    const p = game.prompt(m, seat);
    const hints = who.hints || '';
    const messages = [{ role: 'system', content: `${withHints(p.rules, hints)}\n\n${game.answer}` }, { role: 'user', content: p.state }];
    const usages = [];
    let problem = '';
    let r = null;
    // The Thinking box shows the move at once, with what was sent; the answer fills in as it streams.
    run.live = { seat, kind: 'chat', model, hints, sent: sentFor(m, seat, 'chat', hints), text: '', reasoning: '', firstAt: 0, lastAt: 0 };
    renderLive(); renderStatus();
    const onDelta = (d) => {
      const L = run.live;
      if (!L) return;
      L.text += d.text;
      L.reasoning += d.reasoning;
      L.firstAt ||= Date.now();
      L.lastAt = Date.now();
      liveSoon();
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) { Object.assign(run.live, { text: '', reasoning: '', firstAt: 0, lastAt: 0, problem }); renderLive(true); }
      r = await chat(model, messages, answerSchema(legal, game.moveHint), signal, onDelta, who.reasoning || 'default');
      usages.push(r.usage);
      addCost(seat, r.usage);
      const ans = parseAnswer(r.text);
      const said = typeof ans?.move === 'string' ? ans.move.trim() : '';
      const move = said ? game.normalize(said, m) : null;
      if (move && legal.includes(move)) {
        return { move, reason: typeof ans.reason === 'string' ? ans.reason.trim() : '', reasoning: r.reasoning.slice(0, REASONING_CHARS),
          raw: r.text, model: r.model, usage: sumUsage(usages), structured: r.structured, level: r.level, levelRefused: r.levelRefused, retried: attempt ? problem : undefined, hints: hints || undefined };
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
    const id = prov();
    if (noDecisions(id)) throw new Error(`${provider(id)?.label || 'This provider'} has no decisions endpoint. Reset, then give ${who.name} a chat model.`);
    const model = who.model;
    if (!model) throw new Error(`${who.name} has no decision model. Reset, then pick one under Players and settings.`);
    const legal = game.legal(m);
    const p = game.prompt(m, seat);
    const questions = { move: { type: 'choice', instructions: game.question(m, seat), criteria: Object.fromEntries(legal.map((x) => [x, null])) } };
    const hints = who.hints || '';
    const stateText = `${withHints(p.rules, hints)}\n\n${p.state}`;
    run.live = { seat, kind: 'decision', model, hints, sent: sentFor(m, seat, 'decision', hints), text: '', reasoning: '', firstAt: 0, lastAt: 0 };
    renderLive();
    const { resp } = await send('decision', { model, state: stateText, questions }, { signal, provider: id });
    if (!resp.ok) throw new Error(errorMessage(resp));
    const { answers, usage } = read('decision', resp, id);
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
    return { move: odds[0][0], odds: odds.filter((x) => x[1] > 0).slice(0, 5), raw, model, usage, hints: hints || undefined };
  }

  /* ---- Turns ---- */
  async function modelTurn(seat) {
    const m = s.match;
    const who = m.seats[seat];
    // A person's Undo while the model is asked takes moves off the list: then its answer is dropped.
    const asked = m.moves.length;
    const same = () => s.match === m && m.moves.length === asked;
    run.current = seat; run.since = Date.now(); run.note = null;
    run.abort = new AbortController();
    render();
    try {
      const r = who.kind === 'decision' ? await askDecision(m, seat, run.abort.signal) : await askChat(m, seat, run.abort.signal);
      if (!same()) return; // a new game started meanwhile, or the person took back their move
      if (r.problem) run.problem = { seat, text: r.problem, raw: r.raw, reasoning: r.reasoning };
      else m.moves.push({ seat, kind: who.kind, ...r, ...game.play(m, seat, r.move), ms: Date.now() - run.since });
    } catch (err) {
      if (err?.name === 'AbortError') { run.paused = true; if (same()) run.note = { text: `Stopped: ${who.name}'s answer was cancelled. Continue asks again.` }; } else if (same()) run.problem = { seat, text: err.message, raw: run.live?.text, reasoning: run.live?.reasoning };
    } finally {
      run.abort = null; run.current = -1; run.live = null; liveParts = null;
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

  // Undo: takes back the last move a person made, and every move after it, so it is that person's
  // turn again. A model already asked is cancelled (its answer dropped); model moves already made are
  // taken back after a confirmation, and what they cost stays in the game's total. Pressed again, it
  // goes back one person move at a time. Everything else (turn, board, scores) follows from the moves.
  const lastPersonMove = (m) => (m ? m.moves.findLastIndex((e) => e.kind === 'person' && !e.skipped) : -1);
  function undoInfo() {
    const m = s.match;
    const k = lastPersonMove(m);
    if (k < 0) return null;
    const e = m.moves[k];
    const after = m.moves.slice(k + 1).filter((x) => x.kind !== 'person').length;
    return { k, who: m.seats[e.seat]?.name || 'the player', what: game.describe(e), after };
  }
  function undo() {
    const m = s.match;
    const u = undoInfo();
    if (!u) return;
    const plural = u.after === 1 ? '' : 's';
    if (u.after && !confirm(`Take back ${u.who}'s ${u.what} and the ${u.after} model move${plural} after it? What they cost stays in this game's total.`)) return;
    const thinking = run.current >= 0 ? m.seats[run.current]?.name : '';
    m.moves.splice(u.k);
    run.problem = null; run.paused = true;
    run.note = { text: `Took back ${u.who}'s ${u.what}${u.after ? ` and ${u.after} model move${plural}` : ''}.${thinking ? ` ${thinking}'s answer was cancelled.` : ''}` };
    run.abort?.abort(); // the model being asked, or the pause between model moves
    save();
    render();
  }

  // Export: the whole game as JSON, to keep or to hand to a model for analysis. Each model move has
  // the state it was sent, its raw answer, its reason and its reasoning text; the rules are given once,
  // as the first model player got them. There is never a key in it.
  function exportGame() {
    const m = s.match;
    if (!m) return;
    const scores = game.scores(m);
    const first = m.seats.findIndex((p) => p.kind !== 'person');
    const modelsOf = (i) => [...new Set(m.moves.filter((e) => e.seat === i && e.model).map((e) => e.model))];
    const hintsUsed = (i) => { const h = [...new Set(m.moves.filter((e) => e.seat === i && e.hints).map((e) => e.hints))]; return h.length ? h : undefined; };
    const data = {
      format: 'llm-playground/game', version: 1, game: game.id, exported: new Date().toISOString(), started: m.started,
      _about: 'A board game played on LLM PlayGround. "rules" is the system prompt the first model player got (each model got it with its own name). For each model move, "state" is the game state it was sent, "answer" its raw reply, "reason" its stated reason, and "reasoning" its reasoning text when the provider returned it. "hints" are play hints that player\'s model alone got, after the rules; a player\'s "hints" lists every set it played with. A player\'s "model" and "reasoningLevel" are what it was set to play with, "models" the model ids the provider answered with. "board" draws the board at the end: + dots, --- and | lines, a player\'s initial in each box they took.',
      provider: m.provider,
      options: m.options,
      result: next() < 0 ? game.result(m) : 'Not finished',
      players: m.seats.map((p, i) => ({ name: p.name, plays: p.kind, model: p.model, models: p.kind === 'person' ? undefined : modelsOf(i), reasoningLevel: p.reasoning, hints: hintsUsed(i), score: scores[i], cost: +(m.cost?.[i] || 0).toFixed(6) })),
      rules: first >= 0 ? `${game.prompt({ ...m, moves: [] }, first).rules}${m.seats[first].kind === 'chat' ? `\n\n${game.answer}` : ''}` : undefined,
      moves: m.moves.map((e, i) => ({
        n: i + 1, by: m.seats[e.seat]?.name, plays: e.kind,
        ...(e.skipped ? { skipped: true, problem: e.problem } : { move: e.move, took: e.took?.length ? e.took : undefined }),
        model: e.model, reason: e.reason || undefined, odds: e.odds, retried: e.retried, structured: e.structured, reasoningLevel: e.level, reasoningLevelRefused: e.levelRefused, hints: e.hints,
        seconds: e.ms ? +(e.ms / 1000).toFixed(1) : undefined, cost: e.usage?.cost, usage: e.usage,
        state: e.kind !== 'person' && !e.skipped ? game.prompt({ ...m, moves: m.moves.slice(0, i) }, e.seat).state : undefined,
        question: e.kind === 'decision' && !e.skipped ? game.question({ ...m, moves: m.moves.slice(0, i) }, e.seat) : undefined,
        answer: e.raw, reasoning: e.reasoning || undefined,
      })),
      board: game.boardText?.(m),
    };
    const d = new Date();
    const p2 = (x) => String(x).padStart(2, '0');
    const name = `${game.id}-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}.json`;
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const a = el('a', { href: url, download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // Start game: the setup becomes the game, on the selected provider, and is locked until Reset.
  function startGame() {
    if (run.busy || s.match) return;
    // Every model seat needs its model on this provider; names must differ (the prompt uses them).
    const missing = s.seats.filter((c) => c.kind !== 'person' && !modelOf(c, c.kind, state.provider)).map((c) => c.name || 'a player');
    if (missing.length) { run.note = { text: `Pick a model for ${andList(missing)} under Players and settings.`, warn: true }; settings.open = true; render(); return; }
    if (noDecisions(state.provider) && s.seats.some((c) => c.kind === 'decision')) { run.note = { text: `${provider()?.label} has no decisions endpoint: give every decision seat a chat model.`, warn: true }; settings.open = true; render(); return; }
    const used = new Set();
    const seats = s.seats.map((c, i) => {
      const base = c.name.trim() || `Player ${i + 1}`;
      let name = base;
      for (let k = 2; used.has(name.toLowerCase()); k++) name = `${base} ${k}`;
      used.add(name.toLowerCase());
      return { id: c.id, name, color: c.color, kind: c.kind, ...playWith(c, c.kind, state.provider) };
    });
    s.match = { id: uid(), started: new Date().toISOString(), provider: state.provider, options: { ...s.options }, seats, moves: [], cost: {} };
    run.problem = null; run.note = null; run.paused = false;
    save();
    settings.open = false; // locked now; its line still says who plays
    renderSeatEditor();
    render();
    loop();
  }

  // Reset: ends the game on the board (asking first while it is being played and has moves), cancels
  // a model being asked, and unlocks the players and settings for the next game.
  function reset() {
    if (!s.match) return;
    if (ongoing() && s.match.moves.length && !confirm('End this game? Its moves are gone after this; Export saves them first.')) return;
    s.match = null;
    run.problem = null; run.note = null; run.paused = true; run.step = false;
    run.abort?.abort(); // the model being asked, or the pause between model moves
    save();
    settings.open = true;
    renderSeatEditor();
    render();
  }

  /* ---- Drawing ---- */
  const hintsTag = (hints) => el('span', { class: 'tag', title: `Play hints this model got: ${hints}`, text: 'hints' });
  const avatar =(name, color) => el('span', { class: 'gc-avatar gt-avatar', style: `background:${color}`, text: (name || '?')[0].toUpperCase() });
  const statusBox = el('div', { class: 'gt-status' });
  const boardBox = el('div', { class: 'gt-board' });
  const seatsBox = el('div', { class: 'gt-seats' });
  const logBox = el('div', { class: 'gt-log' });

  // One button for the game itself: Start game while setting up, Reset while a game is on the board.
  const gameBtn = el('button', { type: 'button', onclick: () => (s.match ? reset() : startGame()) });
  const continueBtn = el('button', { type: 'button', class: 'primary', text: 'Continue', onclick: () => { run.paused = false; run.note = null; loop(); } });
  const stepBtn = el('button', { type: 'button', class: 'secondary', text: 'One move', title: 'Let the next model make one move, then pause', onclick: () => { run.step = true; run.note = null; loop(); } });
  const pauseBtn = el('button', { type: 'button', class: 'secondary', text: 'Pause', title: 'Pause after the move being made', onclick: () => { run.paused = true; render(); } });
  const exportBtn = el('button', { type: 'button', class: 'secondary', text: 'Export', title: 'Save this game as a JSON file: every move, with what each model was sent, its answer, reason and reasoning', onclick: () => exportGame() });
  const undoBtn = el('button', { type: 'button', class: 'secondary', text: 'Undo', onclick: () => undo() });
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
      parts.push(el('span', {}, el('strong', { text: 'Ready to play: ' }), `${andList(who)}. Press `, el('strong', { text: 'Start game' }), ' to start, or change the players under Players and settings first.'));
    } else if (seat < 0) parts.push(el('strong', { text: game.result(m) }), el('span', { class: 'muted', text: 'Press Reset to set up the next game.' }));
    else if (run.current >= 0) {
      parts.push(avatar(who.name, who.color), el('span', {}, el('strong', { text: who.name }), ` is ${liveState()}`));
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
    // The page has switched provider since the game started: the game stays where it started.
    if (m?.provider && m.provider !== state.provider) {
      parts.push(el('div', { class: 'small gt-warn', text: `This game plays on ${provider(m.provider)?.label || m.provider}, where it started, with its models there. Reset sets up the next game on ${provider()?.label || state.provider}.` }));
    }
    statusBox.replaceChildren(...parts);
    // While a model thinks, its seconds count up.
    if (run.current >= 0 && !ticker) ticker = setInterval(() => { if (run.current >= 0) { renderStatus(); updateLive(); } else { clearInterval(ticker); ticker = null; } }, 1000);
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
    continueBtn.hidden = over || !run.paused || run.busy || Boolean(run.problem) || !modelNext;
    stepBtn.hidden = continueBtn.hidden;
    pauseBtn.hidden = over || run.paused || !run.busy;
    stopBtn.hidden = !run.busy || run.current < 0;
    // Start game waits while a reset game's last request winds down; Reset works at any time.
    gameBtn.textContent = m ? 'Reset' : 'Start game';
    gameBtn.className = over ? 'primary' : 'secondary';
    gameBtn.disabled = !m && run.busy;
    gameBtn.title = !m ? 'Start a game with these players and settings. They are locked until Reset.'
      : over ? 'Clear the board and set up the next game' : 'End this game and unlock the players and settings';
    exportBtn.hidden = !m || !m.moves.length;
    const u = undoInfo();
    undoBtn.hidden = !u;
    if (u) undoBtn.title = `Take back ${u.who}'s ${u.what}${u.after ? ` and the ${u.after} model move${u.after === 1 ? '' : 's'} after it` : ''}${run.current >= 0 ? `, and cancel ${m.seats[run.current]?.name}'s answer` : ''}`;
  }

  function renderSeats() {
    const m = s.match;
    const seats = m ? m.seats : s.seats;
    const scores = m ? game.scores(m) : [];
    const seat = next();
    const total = m ? Object.values(m.cost || {}).reduce((a, b) => a + b, 0) : 0;
    seatsBox.replaceChildren(...seats.map((p, i) => {
      // In a game, what it plays with; before one, what the setup says.
      const play = m ? p : playWith(p, p.kind, prov());
      const model = play.model || '';
      const level = play.reasoning && spec('chat', prov()).reasoningLevels ? ` · reasoning ${REASONING[play.reasoning].toLowerCase()}` : '';
      const hints = play.hints || '';
      const what = p.kind === 'person' ? 'you' : `${p.kind === 'decision' ? 'decision · ' : ''}${short(model) || 'no model'}${level}${hints ? ' · hints' : ''}`;
      return el('div', { class: `gt-seat${m && i === seat ? ' turn' : ''}${run.current === i ? ' thinking' : ''}`, title: [model, hints && `Play hints: ${hints}`].filter(Boolean).join('\n') || undefined },
        avatar(p.name, p.color),
        el('div', { class: 'gt-seat-text' }, el('strong', { text: p.name }), el('div', { class: 'muted small ellip', text: what })),
        m ? el('div', { class: 'gt-score' }, String(scores[i] ?? 0), game.scoreLabel ? el('span', { class: 'muted small', text: ` ${game.scoreLabel(scores[i] ?? 0)}` }) : null) : null,
        m && m.cost?.[i] ? el('div', { class: 'muted small gt-cost', text: money(m.cost[i]) }) : null);
    }), total ? el('div', { class: 'muted small', text: `This game has cost ${money(total)}.` }) : '');
  }

  // What the model is doing, from what its stream has brought so far: still waiting for the first
  // piece, reasoning, or writing its answer; and how long nothing new has come, so a stalled model
  // shows as one.
  function liveState() {
    const L = run.live;
    const now = Date.now();
    const sec = Math.round((now - run.since) / 1000);
    if (!L) return `thinking… ${sec} s`;
    if (L.kind === 'decision') return `waiting for the decision model… ${sec} s`;
    const quiet = L.lastAt && now - L.lastAt > 15000 ? ` · nothing new for ${Math.round((now - L.lastAt) / 1000)} s` : '';
    if (!L.firstAt) return `waiting for the model to start… ${sec} s`;
    return `${L.text ? 'writing its answer' : 'reasoning'}… ${sec} s${quiet}`;
  }

  // The answer being written, in a fixed box between the Moves heading and the list, so the list only
  // changes when a move is made. Folded (the default) it is one line: who is answering, what it is
  // doing and for how long. Open, a pane shows what was sent (folded), then the reasoning and the
  // answer as they stream in, kept at the end unless the user scrolls up; its height is set by
  // dragging its corner. Whether it is open, and its height, are kept in this browser. When the
  // answer is complete, the move goes into the list and the box waits for the next model.
  let liveParts = null;
  let liveShown = null; // the ask the box is drawn for (run.live), or null while no model answers
  let liveTimer = null;
  const liveSoon = () => { if (!liveTimer) liveTimer = setTimeout(() => { liveTimer = null; updateLive(); }, 60); };
  const liveLine = el('span', { class: 'gt-live-line' });
  const livePane = el('div', { class: 'gt-live-pane' });
  const liveBox = el('details', { class: 'gt-live', hidden: '' }, el('summary', {}, el('strong', { text: 'Thinking' }), liveLine), livePane);
  rememberFold(liveBox, `game_${game.id}_live`, false);
  const LIVE_HEIGHT = `game_${game.id}_liveHeight`;
  livePane.style.height = `${Number(store.get(LIVE_HEIGHT)) || 240}px`;
  // The height the user drags the corner to; a folded box (no height) is not a choice.
  new ResizeObserver(() => { if (liveBox.open && livePane.offsetHeight > 0) store.set(LIVE_HEIGHT, String(livePane.offsetHeight)); }).observe(livePane);
  liveBox.addEventListener('toggle', () => { if (liveBox.open) livePane.scrollTop = livePane.scrollHeight; });
  // Drawn when a model is asked (again with force: asked a second time) and when it is done; other
  // redraws only update its text, so the user's scroll and open folds in it stay.
  function renderLive(force = false) {
    const L = run.live || null;
    const m = s.match;
    liveBox.hidden = !m;
    if (!force && L === liveShown && livePane.childElementCount) { updateLive(); return; }
    liveShown = L;
    liveParts = null;
    if (!m || !L) {
      liveLine.replaceChildren(el('span', { class: 'muted', text: 'no model is answering' }));
      livePane.replaceChildren(el('div', { class: 'muted small', text: 'While a model answers, its reasoning and its answer stream in here. When it has answered, its move goes into the list below.' }));
      return;
    }
    const who = m.seats[L.seat];
    const p = {
      state: el('span', { class: 'muted small' }),
      nothing: el('div', { class: 'muted small', text: 'Nothing has come yet.' }),
      reasoningHead: el('div', { class: 'gt-live-head', text: 'Reasoning' }),
      reasoning: el('pre', { class: 'gt-pre' }),
      answerHead: el('div', { class: 'gt-live-head', text: 'Answer' }),
      move: el('code', {}),
      reason: el('div', { class: 'gt-reason' }),
      answer: el('pre', { class: 'gt-pre' }),
    };
    liveParts = p;
    liveLine.replaceChildren(avatar(who.name, who.color), el('strong', { text: who.name }), p.state);
    livePane.replaceChildren(...[
      el('div', { class: 'muted small' }, `Move ${m.moves.length + 1} · ${short(L.model)}`, L.hints ? hintsTag(L.hints) : null),
      L.problem ? el('div', { class: 'small gt-warn', text: `Asked again: ${L.problem}.` }) : null,
      el('details', { class: 'gt-more' }, el('summary', { text: 'Sent' }), el('pre', { class: 'gt-pre', text: L.sent })),
      p.nothing, p.reasoningHead, p.reasoning, p.answerHead, p.move, p.reason, p.answer].filter(Boolean));
    livePane.scrollTop = 0;
    updateLive();
  }
  function updateLive() {
    const L = run.live;
    const p = liveParts;
    if (!L || !p) return;
    p.state.textContent = liveState();
    const atEnd = livePane.scrollHeight - livePane.scrollTop - livePane.clientHeight < 30;
    const move = partialField(L.text, 'move');
    const reason = partialField(L.text, 'reason');
    p.nothing.hidden = Boolean(L.reasoning || L.text);
    p.reasoningHead.hidden = p.reasoning.hidden = !L.reasoning;
    if (p.reasoning.textContent !== L.reasoning) p.reasoning.textContent = L.reasoning;
    p.answerHead.hidden = !L.text;
    p.move.textContent = move;
    p.move.hidden = !move;
    p.reason.textContent = reason;
    p.reason.hidden = !reason;
    // The answer as written while it has no reason to show yet (or never will: no JSON).
    p.answer.hidden = !L.text || Boolean(reason);
    if (p.answer.textContent !== L.text) p.answer.textContent = L.text;
    if (atEnd && liveBox.open) livePane.scrollTop = livePane.scrollHeight;
  }

  // Newest first. Each model move shows its reason; the reasoning text, the decision model's top
  // choices and what was sent and answered are folded under it. Hovering a move marks it on the board.
  // The list is redrawn when a move is made: the folds the user opened stay open, and if they have
  // scrolled down, what they are reading stays in place as a new move arrives at the top.
  const logOpen = new Set(); // `<match id>:<move>:<fold>` for each fold the user opened
  const logFold = (key, label, fill) => {
    const d = el('details', { class: 'gt-more' }, el('summary', { text: label }));
    let filled = false;
    const fillIn = () => { if (!filled) { filled = true; d.append(...fill()); } };
    d.addEventListener('toggle', () => { if (d.open) { logOpen.add(key); fillIn(); } else logOpen.delete(key); });
    if (logOpen.has(key)) { fillIn(); d.open = true; }
    return d;
  };
  function renderLog() {
    const m = s.match;
    const top = logBox.scrollTop;
    const height = logBox.scrollHeight;
    if (!m || !m.moves.length) { logBox.replaceChildren(el('div', { class: 'muted gt-empty', text: 'Every move shows here. A model\'s move comes with its reason, so you can follow how it thinks.' })); return; }
    const items = m.moves.map((e, i) => {
      const who = m.seats[e.seat] || { name: '?', color: '#888' };
      const meta = [e.model ? short(e.model) : '', e.usage?.cost ? money(e.usage.cost) : '', e.ms ? `${(e.ms / 1000).toFixed(1)} s` : ''].filter(Boolean).join(' · ');
      // Built when opened: the prompt is rebuilt from the moves before this one, the same text the
      // model was sent.
      const details = logFold(`${m.id}:${i}:sent`, 'Sent and answered', () => [
        el('div', { class: 'muted small', text: 'Sent:' }), el('pre', { class: 'gt-pre', text: sentFor({ ...m, moves: m.moves.slice(0, i) }, e.seat, e.kind, e.hints) }),
        el('div', { class: 'muted small', text: 'Answered:' }), el('pre', { class: 'gt-pre', text: e.raw || '' })]);
      const node = el('div', { class: `gt-entry${e.skipped ? ' skipped' : ''}`, 'data-move': e.move || undefined },
        el('span', { class: 'gt-num muted small', text: String(i + 1) }),
        avatar(who.name, who.color),
        el('div', { class: 'gt-entry-text' },
          el('div', {}, el('strong', { text: who.name }), ' ', e.skipped ? el('span', { class: 'muted', text: 'turn skipped' }) : el('code', { text: game.describe(e) }),
            e.retried ? el('span', { class: 'tag gt-tag-warn', title: `First answer: ${e.retried}`, text: 'asked twice' }) : null,
            e.kind === 'chat' && e.structured === false ? el('span', { class: 'tag', title: 'This model refused structured output, so it was asked for the JSON in words', text: 'no schema' }) : null,
            e.level ? el('span', { class: 'tag', title: 'The reasoning level this move was asked with', text: `reasoning ${REASONING[e.level]?.toLowerCase() || e.level}` }) : null,
            e.levelRefused ? el('span', { class: 'tag gt-tag-warn', title: `This model refused reasoning "${REASONING[e.levelRefused] || e.levelRefused}", so it was asked with its default`, text: 'reasoning refused' }) : null,
            e.hints ? hintsTag(e.hints) : null,
            meta ? el('span', { class: 'muted small', text: ` ${meta}` }) : null),
          e.skipped && e.problem ? el('div', { class: 'muted small', text: e.problem }) : null,
          e.reason ? el('div', { class: 'gt-reason', text: e.reason }) : null,
          e.odds?.length ? el('div', { class: 'gt-odds small' }, ...e.odds.map(([x, p]) => el('span', { class: 'gc-chip', text: `${x} ${Math.round(p * 100)} %` }))) : null,
          e.reasoning ? logFold(`${m.id}:${i}:reasoning`, 'Reasoning', () => [el('pre', { class: 'gt-pre', text: e.reasoning })]) : null,
          e.kind === 'person' || e.skipped ? null : details));
      if (e.move) {
        const mark = (on) => boardBox.querySelector(`[data-move="${e.move}"]`)?.classList.toggle('gt-hl', on);
        node.addEventListener('mouseenter', () => mark(true));
        node.addEventListener('mouseleave', () => mark(false));
      }
      return node;
    });
    logBox.replaceChildren(...items.reverse());
    if (top > 0) logBox.scrollTop = top + logBox.scrollHeight - height;
  }

  function render() {
    renderStatus(); renderBoard(); renderControls(); renderSeats(); renderLive(); renderLog(); updateSettingsLine(); updateEditorState();
  }

  // The settings below the players are locked with them during a game, except the pause between
  // model moves; a line at the top of the panel says why.
  function updateEditorState() {
    for (const node of lockable) node.disabled = locked();
    lockNote.hidden = !locked();
    lockTag.hidden = !locked();
  }

  /* ---- Players and settings ---- */
  const seatList = el('div', { class: 'gt-seat-list' });
  const lockNote = el('div', { class: 'small gt-lock-note', hidden: '',
    text: 'A game is on the board, so the players and settings are locked. Reset (above the board) ends it and unlocks them. The pause between model moves can change at any time.' });
  const lockTag = el('span', { class: 'tag', hidden: '', text: 'locked', title: 'Locked while a game is on the board. Reset unlocks them.' });
  function removeSeat(i) {
    if (locked() || s.seats.length <= game.seats.min) return;
    s.seats.splice(i, 1);
    save(); renderSeatEditor(); render();
  }

  // The order of play: drag a player's number up or down (mouse, pen or touch), or focus it and use
  // the arrow keys. Its play hints move with it. While dragging, the player follows the pointer and
  // the others make room; the page scrolls near the top or bottom edge.
  function moveSeat(from, to) {
    if (locked() || from === to || to < 0 || to >= s.seats.length) return;
    const [c] = s.seats.splice(from, 1);
    s.seats.splice(to, 0, c);
    save(); renderSeatEditor(); render();
    seatList.querySelector(`.gt-seat-group[data-id="${c.id}"] .gt-handle`)?.focus();
  }
  function dragSeat(e) {
    if (locked() || e.button !== 0) return;
    const handle = e.currentTarget;
    const group = handle.closest('.gt-seat-group');
    const groups = () => [...seatList.querySelectorAll('.gt-seat-group')];
    const before = groups().map((g) => g.dataset.id).join();
    const grab = e.clientY - group.getBoundingClientRect().top;
    let y = e.clientY;
    let dragging = false;
    let frame = 0;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    // Past the middle of a neighbour, the neighbour moves to the other side of the dragged player
    // (moving the neighbour, not the dragged player, keeps the pointer captured).
    const place = () => {
      const list = groups();
      const k = list.indexOf(group);
      const mid = (g) => { const r = g.getBoundingClientRect(); return r.top + r.height / 2; };
      if (list[k - 1] && y < mid(list[k - 1])) group.after(list[k - 1]);
      else if (list[k + 1] && y > mid(list[k + 1])) group.before(list[k + 1]);
      else return false;
      return true;
    };
    const tick = () => {
      const edge = y < 110 ? y - 110 : y > innerHeight - 60 ? y - (innerHeight - 60) : 0;
      if (edge) window.scrollBy(0, Math.max(-20, Math.min(20, edge / 3)));
      group.style.transform = '';
      for (let n = 0; n < s.seats.length && place(); n++);
      groups().forEach((g, k) => { g.querySelector('.gt-handle').textContent = String(k + 1); });
      group.style.transform = `translateY(${y - grab - group.getBoundingClientRect().top}px)`;
      frame = requestAnimationFrame(tick);
    };
    const move = (ev) => {
      y = ev.clientY;
      if (!dragging && Math.abs(y - e.clientY) > 4) { dragging = true; group.classList.add('dragging'); tick(); }
    };
    const end = () => {
      cancelAnimationFrame(frame);
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      handle.removeEventListener('pointercancel', end);
      handle.removeEventListener('lostpointercapture', end);
      group.classList.remove('dragging');
      group.style.transform = '';
      const order = groups().map((g) => g.dataset.id);
      if (order.join() === before) return;
      s.seats = order.map((id) => s.seats.find((c) => c.id === id));
      save(); renderSeatEditor(); render();
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
    handle.addEventListener('lostpointercapture', end);
  }

  const hintsOpen = new Set(); // the players whose hints box is open, kept while the editor is redrawn
  // A model player's play hints, under its row: folded, with the start of the hints in the summary.
  function hintsBox(c) {
    const ta = el('textarea', { rows: 3, maxlength: String(HINTS_MAX), 'aria-label': `${c.name}'s play hints`, disabled: locked(),
      placeholder: game.hintExample ? `For example: ${game.hintExample}` : 'Advice for this player\'s model' });
    ta.value = c.hints || '';
    const peek = el('span', { class: 'muted' });
    const showPeek = () => {
      const h = hintsOf(c);
      peek.textContent = h ? `: ${h.length > 70 ? `${h.slice(0, 70)}…` : h}` : ' (none)';
    };
    ta.addEventListener('input', () => { c.hints = ta.value; save(); showPeek(); });
    ta.addEventListener('change', () => { c.hints = hintsOf({ hints: ta.value }); ta.value = c.hints; save(); showPeek(); render(); });
    const box = el('details', { class: 'gt-hints small' },
      el('summary', {}, 'Play hints', peek),
      el('div', { class: 'muted', text: 'Advice only this player\'s model gets, after the rules, on every move. The other players don\'t get it, and every move made with hints is marked and exported with them.' }),
      ta);
    box.open = hintsOpen.has(c.id);
    box.addEventListener('toggle', () => { if (box.open) hintsOpen.add(c.id); else hintsOpen.delete(c.id); });
    showPeek();
    return box;
  }
  function renderSeatEditor() {
    const decisionsOff = noDecisions();
    const off = locked();
    const atMin = s.seats.length <= game.seats.min;
    const atMax = s.seats.length >= game.seats.max;
    seatList.classList.toggle('locked', off);
    seatList.replaceChildren(...s.seats.map((c, i) => {
      const kind = el('select', { 'aria-label': `What plays ${c.name}`, disabled: off }, ...Object.entries(KINDS).map(([k, label]) => el('option', {
        value: k, selected: c.kind === k || undefined,
        disabled: (k === 'decision' && decisionsOff && c.kind !== 'decision') || undefined,
        text: k === 'decision' && decisionsOff ? `${label} (not on this provider)` : label,
      })));
      kind.addEventListener('change', () => { c.kind = kind.value; if (run.note?.warn) run.note = null; fillModels(); save(); renderSeatEditor(); render(); });
      const name = el('input', { value: c.name, 'aria-label': 'Name', placeholder: 'Name', disabled: off });
      name.addEventListener('change', () => { c.name = name.value.trim() || c.name; name.value = c.name; save(); render(); });
      const color = el('input', { type: 'color', value: c.color, 'aria-label': `${c.name}'s colour`, disabled: off });
      color.addEventListener('change', () => { c.color = color.value; save(); render(); });
      let model = null;
      if (c.kind !== 'person') {
        const f = modelField({ value: modelOf(c, c.kind), placeholder: c.kind === 'decision' ? 'a decision model' : 'a chat model', 'aria-label': `${c.name}'s model`, disabled: off }, c.kind);
        f.input.addEventListener('change', () => { c[c.kind] = { ...c[c.kind], [prov()]: f.input.value.trim() }; if (run.note?.warn) run.note = null; save(); render(); });
        model = f.wrap;
        // A chat model's reasoning level, where the provider can set one.
        if (c.kind === 'chat') {
          const levels = spec('chat', prov()).reasoningLevels;
          const sel = el('select', { 'aria-label': `${c.name}'s reasoning`, disabled: off || !levels,
            title: levels ? 'How much the model thinks before it answers: more is slower and costs more, less can play worse. Model default sends nothing.' : `${provider(prov())?.label} has no reasoning setting` },
          ...Object.entries(REASONING).map(([k, label]) => el('option', { value: k, text: k === 'default' ? label : `Reasoning: ${label.toLowerCase()}`, selected: (levels ? c.reasoning || 'default' : 'default') === k || undefined })));
          sel.addEventListener('change', () => { c.reasoning = sel.value; save(); render(); });
          model = el('div', { class: 'gt-model-cell' }, model, sel);
        }
      }
      const handle = el('button', { type: 'button', class: 'gt-handle', text: String(i + 1), disabled: off,
        'aria-label': `Move ${c.name}, player ${i + 1} of ${s.seats.length}`,
        title: off ? 'The order is locked during a game' : 'Drag up or down to change the order, or use the arrow keys',
        onpointerdown: dragSeat,
        onkeydown: (e) => { const d = { ArrowUp: -1, ArrowDown: 1 }[e.key]; if (d) { e.preventDefault(); moveSeat(i, i + d); } } });
      // × removes a player; at the fewest players a game takes, it is greyed out with the reason.
      const remove = el('button', { type: 'button', class: 'icon-btn gt-remove', 'aria-label': `Remove ${c.name}`, text: '×', disabled: off || atMin,
        title: off ? 'The players are locked during a game' : atMin ? `A game needs at least ${game.seats.min} players` : `Remove ${c.name}`,
        onclick: () => removeSeat(i) });
      const row = el('div', { class: 'gt-seat-edit' },
        handle, color, name, kind, model || el('span', { class: 'muted small', text: 'plays on the board' }), remove);
      return el('div', { class: 'gt-seat-group', 'data-id': c.id }, row, c.kind === 'person' ? null : hintsBox(c));
    }), el('button', {
      type: 'button', class: 'secondary', disabled: off || atMax,
      // At the most players the game takes, the button says so instead of just greying out.
      ...(atMax
        ? { text: `${game.seats.max} players at most`, title: `This game takes ${game.seats.max} players at most. Remove one (×) to add another.` }
        : { text: '+ Add player' }),
      onclick: () => {
        const last = s.seats.at(-1);
        s.seats.push({ id: uid(), name: `Player ${s.seats.length + 1}`, kind: 'chat', color: SEAT_COLORS.find((x) => !s.seats.some((c) => c.color === x)) || SEAT_COLORS[0], chat: { ...last?.chat }, decision: { ...last?.decision } });
        fillModels(); save(); renderSeatEditor(); render();
      },
    }));
  }

  const field = (label, node, title) => el('label', { title }, label, node);
  const lockable = []; // the settings locked during a game, with the players
  const numberField = (key, attrs) => {
    const input = el('input', { type: 'number', value: s[key] ?? '', ...attrs });
    input.addEventListener('change', () => { const v = input.value.trim(); s[key] = v === '' || !Number.isFinite(Number(v)) ? null : Number(v); save(); });
    lockable.push(input);
    return input;
  };
  const optionFields = (game.options || []).map((o) => {
    const sel = el('select', {}, ...o.values.map(([v, text]) => el('option', { value: String(v), text, selected: String(s.options[o.key]) === String(v) || undefined })));
    sel.addEventListener('change', () => { const v = o.values.find(([x]) => String(x) === sel.value)?.[0]; s.options[o.key] = v; save(); updateSettingsLine(); renderBoard(); });
    lockable.push(sel);
    return field(o.label, sel, o.title);
  });
  const delaySel = el('select', {}, ...DELAYS.map(([v, text]) => el('option', { value: String(v), text, selected: s.delay === v || undefined })));
  delaySel.addEventListener('change', () => { s.delay = Number(delaySel.value); save(); });

  // The folded panel's line: who plays (in a game, with what the game uses) and the game's options.
  const settingsLine = el('span', { class: 'gc-settings-line muted' });
  function updateSettingsLine() {
    const options = s.match?.options || s.options;
    const opts = (game.options || []).map((o) => o.values.find(([v]) => v === options[o.key])?.[1]).filter(Boolean);
    const players = (s.match?.seats || s.seats).map((p) => {
      const play = s.match ? p : playWith(p, p.kind, prov());
      return `${p.name} (${p.kind === 'person' ? 'you' : `${short(play.model) || 'no model'}${play.hints ? ' + hints' : ''}`})`;
    });
    settingsLine.textContent = [...players, ...opts].join(' · ');
  }
  const settings = el('details', { class: 'gc-settings gt-settings' },
    el('summary', {}, el('strong', { text: '⚙ Players and settings' }), lockTag, settingsLine),
    el('div', { class: 'muted small', text: 'Set up the game here, then press Start game. Players take turns in this order: drag a player\'s number to change it. Each is a person (you, or a friend at the same screen) or a model. With no person, the models play each other and you watch. A new model player starts on a cheap model we have tested. A model player can also get play hints, which only its own model is sent.' }),
    lockNote,
    seatList,
    el('div', { class: 'grid3' },
      ...optionFields,
      field('Pause between model moves', delaySel, 'So you can follow the game. This one can change during a game.'),
      field('Max tokens per answer', numberField('maxTokens', { min: 1, placeholder: 'provider default' }), 'Empty: the provider\'s default. Reasoning models need room to think.'),
      field('Temperature', numberField('temperature', { min: 0, max: 2, step: 0.1, placeholder: 'default' }), 'Empty: the model\'s default')));
  rememberFold(settings, `game_${game.id}_settings`, false);

  // The provider may change while the game is open: the setup shows that provider's models; a game on
  // the board stays on its own provider, and the status says so.
  document.getElementById('provider')?.addEventListener('change', () => { fillModels(); renderSeatEditor(); render(); });
  document.addEventListener('models-changed', () => { if (fillModels()) { renderSeatEditor(); render(); } });

  root.append(el('div', { class: 'game-table' },
    game.howTo ? infoBox(`game_${game.id}`, 'How to play · Privacy', ...game.howTo(), el('p', { class: 'muted small', text: 'Privacy: the game runs in your browser and is kept there. Nothing is sent anywhere except the models\' turns, which go with your key to your provider.' })) : null,
    settings,
    el('div', { class: 'gt-play' },
      el('div', { class: 'gt-main' }, statusBox, el('div', { class: 'row gt-controls' }, continueBtn, stepBtn, pauseBtn, stopBtn, undoBtn, gameBtn, exportBtn), boardBox, seatsBox),
      el('div', { class: 'gt-side' }, el('strong', { text: 'Moves' }), liveBox, logBox))));
  fillModels();
  renderSeatEditor();
  render();
}
