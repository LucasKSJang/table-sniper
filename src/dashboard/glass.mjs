// How the dashboard's windows come and go: a drop of glass grows out of what was pressed until it is the window, and flows
// back into it when the window closes. A plain browser module without dependencies.
// The page shows and hides its windows itself, at once, and this only draws the way there and back, so nothing waits for it: a
// window has the focus from its first moment, and one that closes is gone for the page while a copy of it leaves.

// One step of a spring that pulls x to `to`. It is exact for a step of any length, so a slow computer shows fewer pictures of
// the same motion. response: the seconds one swing takes. damping: 1 comes to rest without passing `to`, less passes it a little.
export function spring({ x, v }, to, dt, response, damping = 1) {
  const w = (2 * Math.PI) / response;
  const y = x - to;
  const a = damping * w;
  const e = Math.exp(-a * dt);
  if (damping >= 1) {
    const b = v + w * y;
    return { x: to + e * (y + b * dt), v: e * (v - w * b * dt) };
  }
  const d = w * Math.sqrt(1 - damping * damping);
  const b = (v + a * y) / d;
  const [c, s] = [Math.cos(d * dt), Math.sin(d * dt)];
  return { x: to + e * (y * c + b * s), v: e * ((b * d - a * y) * c - (y * d + a * b) * s) };
}

// [response, damping] of the glass, for each kind of window as it opens: the larger one is calmer.
const OPENING = { menu: [0.32, 0.7], dialog: [0.38, 0.72], sheet: [0.4, 0.75], side: [0.44, 0.8] };
const CLOSING = [0.32, 0.94];
export const LONGEST_MS = 1500; // a motion ends by then in any case: a tab in the background draws no pictures
const EDGES = ['left', 'top', 'right', 'bottom'];
const MOVED = ['opacity', 'transform', 'filter', 'clipPath']; // what the card of a window carries on its way

const clamp = (x, low = 0, high = 1) => Math.min(high, Math.max(low, x));
const px = x => `${x.toFixed(2)}px`;
const still = x => ({ x, v: 0 });
const width = r => r.right - r.left;
const height = r => r.bottom - r.top;
// Without a control to come from or go to, a window gathers where it stands, from a little smaller and lower.
const gathered = r => {
  const [dx, dy] = [width(r) * 0.03, height(r) * 0.03];
  return { left: r.left + dx, top: r.top + dy + 12, right: r.right - dx, bottom: r.bottom - dy + 12, radius: r.radius };
};

export function createGlass(win) {
  const doc = win.document;
  const motions = new Map(); // each window on its way, with its motion
  let pressed = null; // the control that was pressed last
  let touch = null; // and where on the screen, for the light that spreads from there; null for a key
  let last = null; // the time of the last picture
  let asked = false; // whether the browser has been asked for the next one

  const styleOf = e => win.getComputedStyle(e);
  const calm = () => win.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const scrimOf = box => [...box.children].find(x => x.classList.contains('scrim')) ?? null;
  // The pause menu is its own card. On its way a window has a lens too, which is of the same glass.
  const cardOf = box => (box.classList.contains('glass') ? box : [...box.children].find(x => x.classList.contains('glass') && !x.classList.contains('lens')));
  const kindOf = box => Object.keys(OPENING).find(k => k !== 'sheet' && box.classList.contains(k)) ?? 'sheet';

  // Safari keeps the last clip-path of a card that gets its shadow back when the motion ends, and cuts off what is in the window. So
  // nothing is clipped there. What is in a window waits until the glass is nearly as large instead.
  const clips = !win.CSS?.supports?.('font', '-apple-system-body');

  // Where a control stands. null: it is gone, hidden or out of view, so no window comes from it or goes to it.
  function placeOf(control) {
    if (!control?.isConnected) return null;
    const { left, top, right, bottom } = control.getBoundingClientRect();
    const r = { left, top, right, bottom };
    if (width(r) < 1 || height(r) < 1 || right < 1 || bottom < 1 || left > win.innerWidth - 1 || top > win.innerHeight - 1) return null;
    const round = parseFloat(styleOf(control).borderTopLeftRadius) || 14; // a row of the list has square corners, and glass has none
    return { ...r, radius: Math.min(round, width(r) / 2, height(r) / 2) };
  }
  // Where the card of a window rests. On its way draw() has moved and scaled it, and that is taken off again.
  function restOf(card, { x, y, scale }) {
    const r = card.getBoundingClientRect();
    const [left, top] = [r.left - x, r.top - y];
    return { left, top, right: left + width(r) / scale, bottom: top + height(r) / scale, radius: parseFloat(styleOf(card).borderTopLeftRadius) || 0 };
  }

  // The blur of the glass that a lens is made of, as the page has it. null: that glass is solid.
  function frostOf(lens) {
    const own = styleOf(lens);
    const name = own.backdropFilter === undefined ? 'webkitBackdropFilter' : 'backdropFilter'; // a Safari before 18 knows only the older name
    const [, blur, colour] = /^blur\(([\d.]+)px\)(.*)$/.exec(own[name] ?? '') ?? [];
    return blur ? { name, blur: Number(blur), colour } : null;
  }

  function draw(m) {
    const [left, top, right, bottom] = EDGES.map(k => m.edges?.[k].x);
    const grown = m.lens && !clips ? Math.min((right - left) / width(m.rest), (bottom - top) / height(m.rest)) : 1;
    const show = clamp(Math.min(m.show.x, (grown - 0.85) / 0.12));
    m.card.style.opacity = show.toFixed(3);
    m.card.classList.toggle('unseen', show < 0.5); // on its way it passes under the pointer: what can't be seen yet can't be pressed
    if (m.scrim) m.scrim.style.opacity = clamp(m.dim.x).toFixed(3);
    if (!m.lens) return;
    const [w, h] = [Math.max(1, right - left), Math.max(1, bottom - top)];
    const radius = clamp(m.radius.x, 0, Math.min(w, h) / 2);
    Object.assign(m.lens.style, { left: px(left), top: px(top), width: px(w), height: px(h), borderRadius: px(radius), opacity: clamp(m.skin.x).toFixed(3) });
    const thick = clamp(m.thick.x);
    m.lens.style.setProperty('--thick', thick.toFixed(3));
    // It frosts as it thickens. Written out here, since some Safaris draw no blur at all when there is a variable in it.
    if (m.frost) m.lens.style[m.frost.name] = `blur(${px(m.frost.blur * (0.3 + 0.7 * thick))})${m.frost.colour}`;
    m.tint.style.opacity = clamp(m.warm.x).toFixed(3);
    m.shine.style.opacity = clamp(m.glow.x).toFixed(3);
    // What is in the window hangs from the top of the glass, in its middle, as wide as the glass while that is narrower, and
    // out of focus until it is nearly there. None of it shows outside the glass.
    const scale = clamp(w / width(m.rest), 0.8, 1);
    m.moved = { x: left - m.rest.left + (w - width(m.rest) * scale) / 2, y: top - m.rest.top, scale };
    const side = px((width(m.rest) - w / scale) / 2);
    Object.assign(m.card.style, {
      transform: `translate(${px(m.moved.x)}, ${px(m.moved.y)}) scale(${scale.toFixed(4)})`,
      filter: show > 0.98 ? 'none' : `blur(${px((1 - show) * 12)})`,
      ...(clips && { clipPath: `inset(0px ${side} ${px(height(m.rest) - h / scale)} ${side} round ${px(radius / scale)})` }),
    });
  }

  // Moves a motion on by dt seconds, however many they are. true: it has arrived.
  function step(m, dt) {
    m.age += dt;
    const on = m.opening ? 1 : 0;
    if (!m.lens) { // under reduced motion the window only fades
      m.show = spring(m.show, on, dt, 0.25);
      m.dim = spring(m.dim, on, dt, 0.25);
      return Math.abs(m.show.x - on) < 0.01;
    }
    if (m.opening) m.rest = restOf(m.card, m.moved); // the list of restaurants may arrive meanwhile and make the window taller
    const home = m.opening ? null : placeOf(m.from());
    const to = m.opening ? m.rest : home ?? gathered(m.rest);
    // The side that the glass moves to runs ahead and the other one follows, so it stretches on its way like a drop.
    const lean = (a, b) => { const d = to[a] + to[b] - m.edges[a].x - m.edges[b].x; return d / (Math.abs(d) + 280); };
    m.lean ??= { x: lean('left', 'right'), y: lean('top', 'bottom') };
    const late = { left: m.lean.x, right: -m.lean.x, top: m.lean.y, bottom: -m.lean.y };
    const [response, damping] = m.opening ? OPENING[m.kind] : CLOSING;
    for (const k of EDGES) m.edges[k] = spring(m.edges[k], to[k], dt, response * (1 + 0.2 * late[k]), damping);
    m.radius = spring(m.radius, to.radius, dt, response);
    m.dim = spring(m.dim, on, dt, 0.36);
    m.thick = spring(m.thick, on, dt, 0.4);
    m.glow = spring(m.glow, 0, dt, 0.5);
    const away = Math.max(...EDGES.map(k => Math.abs(m.edges[k].x - to[k])));
    if (m.opening) {
      m.skin = spring(m.skin, 1, dt, 0.07);
      m.warm = spring(m.warm, 0, dt, 0.2);
      m.show = spring(m.show, 1, clamp(m.age - 0.05, 0, dt), 0.34); // what is in it follows a twentieth of a second later
      return away < 0.3 && m.show.x > 0.995 && m.dim.x > 0.995 && EDGES.every(k => Math.abs(m.edges[k].v) < 10);
    }
    m.show = spring(m.show, 0, dt, 0.14);
    if (!home || away < 0.18 * Math.max(width(m.rest), height(m.rest))) { // nearly home: the glass becomes the control again
      m.skin = spring(m.skin, 0, dt, 0.16);
      m.warm = spring(m.warm, 1, dt, 0.16);
    }
    return m.skin.x < 0.01 && m.dim.x < 0.02;
  }

  // The glass on its way: the material of the card it becomes, with the colour of the control it comes from, and light on it.
  function pour(m) {
    const [lens, tint, shine] = ['div', 'i', 'i'].map(tag => doc.createElement(tag));
    lens.className = 'glass lens';
    shine.className = 'shine';
    lens.setAttribute('aria-hidden', 'true');
    lens.style.setProperty('--full', styleOf(m.card).getPropertyValue('--full'));
    lens.append(tint, shine);
    const control = m.from();
    const at = placeOf(control);
    if (at) tint.style.backgroundColor = styleOf(control).backgroundColor;
    if (at && touch) {
      shine.style.setProperty('--x', px(clamp(touch.x - at.left, 0, width(at))));
      shine.style.setProperty('--y', px(clamp(touch.y - at.top, 0, height(at))));
    }
    m.lens?.remove();
    Object.assign(m, { lens, tint, shine });
    m.card.before(lens);
    m.frost = frostOf(lens);
    if (m.edges) return; // it goes on from where the glass is
    const start = m.opening ? at ?? gathered(m.rest) : m.rest;
    m.edges = Object.fromEntries(EDGES.map(k => [k, still(start[k])]));
    m.radius = still(start.radius);
  }

  function picture() {
    if (asked || motions.size === 0) return;
    asked = true;
    win.requestAnimationFrame(at => {
      asked = false;
      const dt = last === null ? 0 : Math.max(0, (at - last) / 1000);
      last = at;
      // A window's first picture takes the browser longest. The motion waits for it, so that one sees where the window comes from.
      for (const [box, m] of motions) safely(box, () => (step(m, m.age ? dt : Math.min(dt, 0.05)) ? end(box) : draw(m)));
      if (motions.size === 0) last = null;
      picture();
    });
  }
  function start(box, m) {
    win.clearTimeout(m.timer);
    m.timer = win.setTimeout(() => end(box), LONGEST_MS);
    draw(m);
    picture();
  }
  // Leaves nothing of a motion behind: a window that opened stands as the page's own styles have it.
  function end(box) {
    const m = motions.get(box);
    if (!m) return;
    motions.delete(box);
    win.clearTimeout(m.timer);
    m.lens?.remove();
    m.ghost?.remove();
    release(box);
  }
  function release(box) {
    box.classList.remove('flowing');
    const card = cardOf(box);
    for (const k of MOVED) card.style[k] = '';
    card.classList.remove('unseen');
    const scrim = scrimOf(box);
    if (scrim) scrim.style.opacity = '';
  }
  // A motion that fails ends there, and its window stands open or closed as the page has it.
  function safely(box, fn) {
    try {
      fn();
    } catch (err) {
      end(box);
      win.console.error(err);
    }
  }

  // The page has just shown the window. from() gives the control it grows out of, asked anew each time, since a row of the list
  // may have been built again. A window that was still leaving turns around where its glass is.
  function open(box, from = () => null) {
    const was = motions.get(box);
    if (was?.opening) return;
    was?.ghost.remove();
    const m = { show: still(0), dim: still(0), skin: still(0), thick: still(0), warm: still(1), glow: still(1), ...was,
      card: cardOf(box), scrim: scrimOf(box), kind: kindOf(box), ghost: null, lens: null, from, opening: true, age: 0, lean: null, moved: { x: 0, y: 0, scale: 1 } };
    motions.set(box, m);
    if (!calm()) {
      m.rest = restOf(m.card, m.moved);
      box.classList.add('flowing');
      pour(m);
    }
    start(box, m);
  }

  // The page is about to hide the window. A copy of it, which takes no clicks and no focus, leaves in its place.
  function close(box, from = () => null) {
    const was = motions.get(box);
    if (was?.ghost) return;
    const m = { show: still(1), dim: still(1), skin: still(1), thick: still(1), warm: still(0), glow: still(0), moved: { x: 0, y: 0, scale: 1 }, ...was,
      from, opening: false, age: 0, lean: null };
    motions.set(box, m);
    const card = cardOf(box);
    m.rest = restOf(card, m.moved);
    m.lens?.remove();
    m.lens = null;
    const twin = box.cloneNode(true);
    m.ghost = doc.createElement('div');
    m.ghost.className = 'ghost';
    m.ghost.inert = true;
    m.ghost.setAttribute('aria-hidden', 'true');
    m.ghost.append(twin);
    box.after(m.ghost); // after it, so that the page still finds the window's own elements by their ids
    m.card = cardOf(twin);
    m.scrim = scrimOf(twin);
    // A copy starts at its top, and with the first choice of each list.
    [twin.scrollTop, m.card.scrollTop] = [box.scrollTop, card.scrollTop];
    const lists = box.querySelectorAll('select');
    twin.querySelectorAll('select').forEach((x, i) => { x.value = lists[i].value; });
    release(box);
    if (calm()) twin.classList.remove('flowing');
    else {
      twin.classList.add('flowing');
      pour(m);
    }
    start(box, m);
  }

  doc.addEventListener('click', e => {
    pressed = e.target?.closest?.('button, input') ?? null;
    touch = e.detail > 0 ? { x: e.clientX, y: e.clientY } : null;
  }, { capture: true });
  return {
    open: (box, from) => { if (!doc.hidden) safely(box, () => open(box, from)); },
    close: (box, from) => (doc.hidden ? end(box) : safely(box, () => close(box, from))),
    pressed: () => pressed,
  };
}
