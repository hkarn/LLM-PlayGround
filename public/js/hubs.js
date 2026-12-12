/* LLM PlayGround: Games and Tools hubs (icon launcher, apps list) and direct links (#tab, #hub, #hub/app-id). */
import { fill } from './adapter.js';
import { renderDotsAndBoxes } from './apps/dots-and-boxes.js';
import { renderDreamGenScene } from './apps/dreamgen-scene.js';
import { renderDreamGenVideo } from './apps/dreamgen-video.js';
import { renderGroupChat } from './apps/group-chat.js';
import { renderVideoGenerator } from './apps/video-generator.js';
import { store } from './core/state.js';
import { $, $$, el } from './ui/dom.js';

/* ------------------------------------------------------------------ */
/* Games and Tools                                                     */
/* ------------------------------------------------------------------ */
// Each hub tab shows a launcher of icon cards. Opening one fills the page under the tab bar.
// An app is { id, title, blurb, icon (inline SVG), status?, video? (needs video models), render(container) }.
export const svgIcon = (paths) => {
  const wrap = document.createElement('span');
  wrap.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
  return wrap.firstElementChild;
};
export const ICONS = {
  groupChat: '<path d="M4 5h11a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H9l-4 3v-3H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z"/><path d="M17 9h3a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2h-1v3l-4-3h-4a2 2 0 0 1-2-2v-1"/>',
  video: '<rect x="2" y="6" width="14" height="12" rx="2"/><path d="M16 10l6-3v10l-6-3z"/>',
  scene: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-9 9"/>',
  dots: '<path d="M5 5h7v7H5zM12 12h7M19 12v7"/><g fill="currentColor" stroke="none"><circle cx="5" cy="5" r="1.6"/><circle cx="12" cy="5" r="1.6"/><circle cx="19" cy="5" r="1.6"/><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/><circle cx="5" cy="19" r="1.6"/><circle cx="12" cy="19" r="1.6"/><circle cx="19" cy="19" r="1.6"/></g>',
  sceneVideo: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M10 9.5v5l4.5-2.5z"/><path d="M3 9h2M3 15h2M19 9h2M19 15h2"/>',
};

export const HUBS = {
  games: { title: 'Games', blurb: 'Small games and experiments played with LLMs.' },
  tools: { title: 'Tools', blurb: 'Focused tools built on the endpoints, with only the options we have checked.' },
};

export const APPS = {
  games: [
    { id: 'group-chat', title: 'AI Group Chat', icon: ICONS.groupChat, status: 'Prototype',
      blurb: 'Several AI characters, each on its own model, chat with you and with each other.', render: renderGroupChat },
    { id: 'dots-and-boxes', title: 'Dots and Boxes', icon: ICONS.dots,
      blurb: 'Draw lines and close boxes against models, or watch models play each other and read why they move.', render: renderDotsAndBoxes },
  ],
  tools: [
    { id: 'dreamgen-scene', title: 'Draw the DreamGen Scene', icon: ICONS.scene,
      blurb: 'Turn the last scene of a DreamGen session export into an image prompt, add reference portraits, and draw it.', render: renderDreamGenScene },
    { id: 'dreamgen-video', title: 'Animate the DreamGen Scene', icon: ICONS.sceneVideo, video: true,
      blurb: 'Turn a scene picture into a short clip, with motion written from the last scene of the session.', render: renderDreamGenVideo },
    { id: 'video-generator', title: 'Video Generator', icon: ICONS.video, video: true,
      blurb: 'Make short clips with video models we have tested, each with its own settings and the price shown first.', render: renderVideoGenerator },
  ],
};

// The open app's title as a drop-down of every app in its hub, so another tool or game is one pick
// away without going back to the launcher. Esc or a click outside closes it.
function appSwitcher(hub, current, openApp) {
  const list = el('div', { class: 'app-switch-list', role: 'menu', hidden: '' });
  const btn = el('button', { type: 'button', class: 'app-switch', 'aria-haspopup': 'menu', 'aria-expanded': 'false', title: `Switch to another of the ${HUBS[hub].title.toLowerCase()}` },
    el('span', { class: 'app-icon' }, svgIcon(current.icon)), el('span', { text: current.title }), el('span', { class: 'caret', 'aria-hidden': 'true', text: '▾' }));
  const wrap = el('div', { class: 'app-switch-wrap' }, btn, list);
  const open = (yes) => {
    list.hidden = !yes;
    btn.setAttribute('aria-expanded', String(yes));
    if (yes) (list.querySelector('[aria-current]') || list.querySelector('button'))?.focus();
  };
  list.append(...APPS[hub].map((a) => el('button', {
    type: 'button', role: 'menuitem', class: 'app-switch-item', 'aria-current': a.id === current.id ? 'true' : undefined,
    onclick: () => { open(false); if (a.id !== current.id) openApp(a); },
  }, el('span', { class: 'app-icon' }, svgIcon(a.icon)),
  el('span', {}, el('strong', { text: a.title }), el('span', { class: 'muted small', text: a.blurb })),
  a.status ? el('span', { class: 'tag', text: a.status }) : null)));
  btn.addEventListener('click', () => open(list.hidden));
  // A click outside closes it. dispose() removes the listener when the header is replaced.
  const outside = (e) => { if (!list.hidden && !wrap.contains(e.target)) open(false); };
  document.addEventListener('pointerdown', outside);
  wrap.dispose = () => document.removeEventListener('pointerdown', outside);
  wrap.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !list.hidden) { open(false); btn.focus(); }
    if (!list.hidden && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      const items = [...list.querySelectorAll('button')];
      const i = items.indexOf(document.activeElement);
      items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
    }
  });
  return wrap;
}

// A result can arrive after its tab was left (a speech answer, a finished video job) and start by
// itself (autoplay) while hidden. Any video or audio that starts playing in a hidden panel is
// paused at once ("play" doesn't bubble, so this listens in the capture phase).
document.addEventListener('play', (e) => {
  const media = e.target;
  if (media instanceof HTMLMediaElement && media.closest('.panel:not(.active)')) media.pause();
}, true);

// The top bar's Tools and Games tabs open a menu of their apps instead of jumping to the hub, since
// that is where people look to switch: each app (the open one marked) and "All tools" for the
// launcher. The items are links (#tools/<id>), so routing opens them. In the top bar's folded
// drop-down (ui/top-bar.js) the same list folds out under the tab. Esc or a click outside closes it.
export function setupHubMenus() {
  for (const tab of $$('.tabs button.hub-tab')) {
    const hub = tab.dataset.tab;
    if (!APPS[hub]) continue;
    const menu = el('div', { class: 'hub-menu', role: 'menu', hidden: '', id: `hub-menu-${hub}` });
    const fill = () => {
      const open = hubPanel(hub)?._app;
      menu.replaceChildren(
        ...APPS[hub].map((a) => el('a', { href: `#${hub}/${a.id}`, role: 'menuitem', class: 'hub-menu-item', 'aria-current': a.id === open ? 'true' : undefined },
          el('span', { class: 'app-icon' }, svgIcon(a.icon)), el('span', { text: a.title }))),
        el('a', { href: `#${hub}`, role: 'menuitem', class: 'hub-menu-item hub-menu-all', text: `All ${HUBS[hub].title.toLowerCase()}` }));
    };
    const show = (yes) => {
      if (yes) {
        // Only one hub menu at a time: the other closes, and its tab says so too.
        for (const m of $$('.hub-menu')) {
          if (m === menu || m.hidden) continue;
          m.hidden = true;
          m.previousElementSibling?.setAttribute('aria-expanded', 'false');
        }
        fill();
        menu.style.left = `${tab.offsetLeft}px`;
      }
      menu.hidden = !yes;
      tab.setAttribute('aria-expanded', String(yes));
      if (yes) (menu.querySelector('[aria-current]') || menu.querySelector('a'))?.focus();
    };
    tab.setAttribute('aria-haspopup', 'menu');
    tab.setAttribute('aria-expanded', 'false');
    tab.after(menu);
    // Capture at the button runs before main.js's tab handler (which would jump to the hub) and,
    // in the folded drop-down, before ui/top-bar.js closes it.
    // From another tab the click goes through to main.js, which jumps to the hub (its last app, or the
    // launcher). The menu opens only when this hub is already the open tab.
    tab.addEventListener('click', (e) => {
      if (!tab.classList.contains('active')) return;
      e.stopImmediatePropagation();
      show(menu.hidden);
    }, true);
    menu.addEventListener('click', (e) => {
      if (!e.target.closest('a')) return;
      show(false);
      // A pick in the folded drop-down closes that too.
      if (document.getElementById('nav-wrap')?.classList.contains('open')) document.getElementById('nav-menu')?.click();
    });
    menu.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { show(false); tab.focus(); }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const items = $$('a', menu);
        const i = items.indexOf(document.activeElement);
        items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
      }
    });
    document.addEventListener('pointerdown', (e) => { if (!menu.hidden && !menu.contains(e.target) && e.target !== tab) show(false); });
  }
}

export function setupHubs() {
  for (const panel of $$('.panel.hub')) {
    const hub = panel.dataset.hub;
    // Whatever the open app's header set up (the switcher's listener, the height observer) goes
    // before the panel is drawn again.
    const disposeHead = () => { panel._disposeHead?.(); panel._disposeHead = null; };
    const showLauncher = () => {
      disposeHead();
      store.del(`app_${hub}`);
      panel._app = null;
      setHash(hub);
      panel.replaceChildren(
        el('div', { class: 'hub-head' }, el('h2', { text: HUBS[hub].title }), el('span', { class: 'muted', text: HUBS[hub].blurb })),
        el('div', { class: 'launcher' },
          ...APPS[hub].map((app) => el('button', { type: 'button', class: 'app-card', onclick: () => openApp(app) },
            el('span', { class: 'app-icon' }, svgIcon(app.icon)),
            el('strong', { text: app.title }),
            el('span', { class: 'muted small', text: app.blurb }),
            app.status ? el('span', { class: 'tag', text: app.status }) : null)),
          el('div', { class: 'app-card soon' }, el('strong', { text: 'More to come' }), el('span', { class: 'small', text: 'New ideas land here.' }))));
    };
    // Each app's view is drawn once and kept: going to another app and back finds it as it was
    // (a loaded export, a scene list, a prompt, a picture), for as long as the page is open.
    const views = new Map();
    const openApp = (app) => {
      store.set(`app_${hub}`, app.id);
      setHash(`${hub}/${app.id}`);
      if (panel._app === app.id) return; // already open: keep its state
      panel._app = app.id;
      const kept = views.get(app.id);
      const body = kept || el('div', { class: 'app-view' });
      views.set(app.id, body);
      const head = el('div', { class: 'hub-head app-head' },
        // On a phone the back button shrinks to its arrow (the label stays for screen readers).
        el('button', { type: 'button', class: 'secondary app-back', title: `All ${HUBS[hub].title.toLowerCase()}`, 'aria-label': `All ${HUBS[hub].title.toLowerCase()}`, onclick: showLauncher },
          '← ', el('span', { class: 'app-back-text', text: `All ${HUBS[hub].title.toLowerCase()}` })),
        el('h2', {}, appSwitcher(hub, app, openApp)),
        app.status ? el('span', { class: 'tag', text: app.status }) : null);
      disposeHead();
      panel.replaceChildren(head, body);
      // The switcher's outside-click listener goes when the panel is drawn again.
      const switcher = head.querySelector('.app-switch-wrap');
      panel._disposeHead = () => { switcher?.dispose?.(); };
      if (!kept) { app.render(body); return; }
      // Back on the page: its model lists may have changed meanwhile (a provider switch, a model
      // reload), and parts of it refresh themselves on "app-shown" (video settings and jobs, the
      // scene handoff in Animate the DreamGen Scene).
      $$('.model-picker', body).forEach((p) => p._fill?.());
      document.dispatchEvent(new CustomEvent('app-shown', { detail: body }));
    };
    // Route to "#hub" (launcher) or "#hub/app-id" (that app).
    panel._show = (appId) => {
      const app = APPS[hub].find((a) => a.id === appId);
      if (app) openApp(app); else showLauncher();
    };
    const saved = APPS[hub].find((a) => a.id === store.get(`app_${hub}`));
    const quiet = hashLock++;
    if (saved) openApp(saved); else showLauncher();
    hashLock = quiet;
  }
}

/* ------------------------------------------------------------------ */
/* Direct links                                                        */
/* ------------------------------------------------------------------ */
// "#chat", "#image" … open a tab; "#tools" or "#games" a hub's launcher; "#tools/<app-id>"
// opens that app. The hash follows clicks, and the browser's back button works through it.
export let hashLock = 0; // while > 0, navigation does not write the hash (start-up, routing)
export function setHash(h) {
  if (hashLock || location.hash === `#${h}`) return;
  location.hash = h;
}
// The hash is whatever the user typed or linked, so tabs and hubs are found by comparing
// values, never by building a selector from it.
export const tabButton = (tab) => $$('.tabs button').find((b) => b.dataset.tab === tab);
export const hubPanel = (hub) => $$('.panel.hub').find((x) => x.dataset.hub === hub);
export function showTab(tab) {
  const btn = tabButton(tab);
  if (!btn) return false;
  $$('.tabs button').forEach((b) => b.classList.toggle('active', b === btn));
  const wasActive = new Set($$('.panel.active'));
  $$('.panel').forEach((x) => x.classList.toggle('active', x.dataset.panel === tab));
  // A hub panel coming back into view shows its open app again: its model lists may have changed
  // meanwhile, and parts of it refresh on "app-shown" (as when switching apps within the hub).
  for (const p of $$('.panel.active')) {
    const view = wasActive.has(p) ? null : p.querySelector(':scope > .app-view');
    if (view) { $$('.model-picker', view).forEach((x) => x._fill?.()); document.dispatchEvent(new CustomEvent('app-shown', { detail: view })); }
  }
  // A hidden panel keeps its content (a hub keeps its open app), and a hidden video or audio would
  // go on playing, sound and all: pause them. Nothing starts again by itself on return.
  $$('.panel:not(.active) video, .panel:not(.active) audio').forEach((m) => { if (!m.paused) m.pause(); });
  store.set('tab', tab);
  // The endpoint tabs (API tester) fold into one toggle in the top bar and show while one is open.
  const inTester = Boolean(btn.closest('#tester-tabs'));
  $('#tester-tabs').hidden = !inTester;
  const toggle = $('#tester-toggle');
  toggle.classList.toggle('active', inTester);
  toggle.setAttribute('aria-expanded', String(inTester));
  $('.caret', toggle).textContent = inTester ? '▾' : '▸';
  if (inTester) store.set('testerTab', tab);
  return true;
}
export function route() {
  let path;
  try { path = decodeURIComponent(location.hash.slice(1)); } catch { return false; } // e.g. "#%": not one of our links
  const [tab, appId] = path.split('/');
  if (!tab) return false;
  hashLock += 1;
  try {
    if (!showTab(tab)) return false;
    const hub = hubPanel(tab);
    if (hub?._show) hub._show(appId);
    return true;
  } finally {
    hashLock -= 1;
  }
}
