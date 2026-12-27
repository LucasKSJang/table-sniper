import './keep-out.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createGlass, spring, LONGEST_MS } from '../src/dashboard/glass.mjs';

const near = (a, b, within, what = '') => assert.ok(Math.abs(a - b) <= within, `${what} ${a} is not within ${within} of ${b}`);
const px = s => Number(/^(-?[\d.]+)px$/.exec(s)[1]);

// A stand-in for the browser: elements that stand somewhere on the screen, their styles, and pictures drawn one at a time.
function browser({ calm = false, hidden = false, safari = false, frost = { backdropFilter: 'blur(28px) saturate(1.7)' } } = {}) {
  const frames = [];
  const timers = [];
  const listeners = [];
  const errors = [];
  let now = 5000;
  class Element {
    constructor(tag) {
      Object.assign(this, { tag, className: '', children: [], parent: null, attrs: {}, at: [0, 0, 0, 0], css: {}, scrollTop: 0, value: '', hidden: false, inert: false });
      const vars = {};
      this.style = { setProperty: (k, v) => { vars[k] = v; }, getPropertyValue: k => vars[k] ?? '' };
      const list = () => this.className.split(' ').filter(Boolean);
      this.classList = {
        contains: c => list().includes(c),
        add: c => { if (!list().includes(c)) this.className = [...list(), c].join(' '); },
        remove: c => { this.className = list().filter(x => x !== c).join(' '); },
        toggle: (c, on) => { this.classList[on ? 'add' : 'remove'](c); },
      };
    }
    get isConnected() { return this === body || Boolean(this.parent?.isConnected); }
    put(xs, i) {
      for (const x of xs) x.remove();
      this.children.splice(i, 0, ...xs);
      for (const x of xs) x.parent = this;
    }
    append(...xs) { this.put(xs, this.children.length); }
    before(x) { this.parent.put([x], this.parent.children.indexOf(this)); }
    after(x) { this.parent.put([x], this.parent.children.indexOf(this) + 1); }
    remove() {
      if (this.parent) this.parent.children = this.parent.children.filter(x => x !== this);
      this.parent = null;
    }
    setAttribute(k, v) { this.attrs[k] = v; }
    // Where it is drawn: its own place, moved and scaled as its style says.
    getBoundingClientRect() {
      const [x, y, w, h] = this.at;
      const t = /^translate\((-?[\d.]+)px, (-?[\d.]+)px\) scale\(([\d.]+)\)$/.exec(this.style.transform ?? '');
      const [dx, dy, s] = t ? t.slice(1).map(Number) : [0, 0, 1];
      return { left: x + dx, top: y + dy, right: x + dx + w * s, bottom: y + dy + h * s };
    }
    all(pick, out = []) {
      for (const x of this.children) { if (pick(x)) out.push(x); x.all(pick, out); }
      return out;
    }
    querySelectorAll(tag) { return this.all(x => x.tag === tag); }
    closest(tags) { return tags.split(', ').includes(this.tag) ? this : this.parent?.closest(tags) ?? null; }
    // As a browser copies: the styles and attributes, but not how far it is scrolled or what is chosen in a list.
    cloneNode() {
      const e = make(this.tag, { className: this.className, at: this.at, css: this.css, attrs: { ...this.attrs } });
      Object.assign(e.style, Object.fromEntries(Object.entries(this.style).filter(([, v]) => typeof v === 'string')));
      if (this.tag !== 'select') e.value = this.value;
      e.append(...this.children.map(x => x.cloneNode()));
      return e;
    }
  }
  const make = (tag, props = {}, ...children) => {
    const e = Object.assign(new Element(tag), props);
    if (children.length) e.append(...children);
    return e;
  };
  const body = make('body');
  const win = {
    document: { hidden, createElement: tag => make(tag), addEventListener: (type, fn, { capture }) => listeners.push([type, fn, capture]) },
    innerWidth: 1200, innerHeight: 800, console: { error: e => errors.push(e) },
    CSS: { supports: (k, v) => safari && k === 'font' && v === '-apple-system-body' },
    getComputedStyle: e => ({ borderTopLeftRadius: '0px', backgroundColor: 'rgba(0, 0, 0, 0)', ...(e.classList.contains('glass') ? frost : {}), ...e.css, getPropertyValue: k => e.css[k] ?? '' }),
    matchMedia: q => ({ matches: calm && q === '(prefers-reduced-motion: reduce)' }),
    requestAnimationFrame: fn => frames.push(fn),
    setTimeout: (fn, ms) => timers.push({ fn, ms, on: true }),
    clearTimeout: id => { if (timers[id - 1]) timers[id - 1].on = false; },
  };
  const glass = createGlass(win);
  const lens = where => (where ?? body).all(x => x.classList.contains('lens'));
  return {
    win, body, make, glass, errors, timers, frames, lens,
    ghosts: () => body.all(x => x.classList.contains('ghost')),
    // The browser's next picture, ms after the last one. false: nothing asked for one.
    picture(ms = 1000 / 60) {
      now += ms;
      const due = frames.splice(0);
      for (const fn of due) fn(now);
      return due.length > 0;
    },
    // Draws until nothing moves. Gives the seconds it took.
    play(each = () => {}, ms = 1000 / 60) {
      let n = 0;
      while (this.picture(ms)) { n += 1; each(n); assert.ok(n < 1000, 'the motion never ends'); }
      return (n * ms) / 1000;
    },
    click(target, { x = 0, y = 0, detail = 1 } = {}) {
      for (const [type, fn, capture] of listeners) if (type === 'click' && capture) fn({ target, clientX: x, clientY: y, detail });
    },
  };
}
// A page with the three kinds of windows and what opens them. Places are [x, y, width, height].
function page(options) {
  const b = browser(options);
  const { make, body } = b;
  const button = make('button', { at: [900, 20, 90, 44], css: { borderTopLeftRadius: '999px', backgroundColor: 'rgb(1, 2, 3)' } });
  const row = make('div', { at: [100, 500, 1000, 90] });
  const menu = make('div', { className: 'menu glass', at: [790, 70, 200, 150], css: { borderTopLeftRadius: '18px', '--full': '.66' }, hidden: true });
  const window = (cls, at, css, ...inside) => {
    const card = make('div', { className: `card glass`, at, css }, ...inside);
    const box = make('div', { className: cls, at: [0, 0, 1200, 800], hidden: true }, make('i', { className: 'scrim' }), card);
    return Object.assign(box, { card });
  };
  const zone = make('select', { value: 'Asia/Seoul' });
  const settings = window('sheet side', [548, 12, 640, 776], { borderTopLeftRadius: '28px', '--full': '.8' }, zone);
  const add = window('sheet', [320, 72, 560, 200], { borderTopLeftRadius: '28px', '--full': '.74' });
  const dialog = window('sheet dialog', [380, 330, 440, 140], { borderTopLeftRadius: '26px', '--full': '.72' });
  const header = make('div', {}, make('div', {}, button, menu));
  body.append(header, row, settings, add, dialog);
  // What the page does: it shows a window and has it drawn, and has it drawn and hides it.
  const open = (box, from) => { box.hidden = false; b.glass.open(box, from); };
  const close = (box, from) => { b.glass.close(box, from); box.hidden = true; };
  const cardOf = box => box.card ?? box;
  return { ...b, button, row, menu, settings, add, dialog, zone, header, open, close, cardOf,
    // Nothing of a motion is left: no glass, no copy, no style of its own on the window.
    clean() {
      assert.deepEqual([b.lens(), b.ghosts()], [[], []]);
      for (const box of [menu, settings, add, dialog]) {
        assert.equal(box.classList.contains('flowing'), false);
        assert.equal(cardOf(box).classList.contains('unseen'), false);
        for (const e of [cardOf(box), ...box.children]) for (const k of ['opacity', 'transform', 'filter', 'clipPath']) assert.equal(e.style[k] ?? '', '', k);
      }
      assert.ok(b.timers.every(t => !t.on), 'a timer still runs');
    } };
}
const edges = lens => { const [x, y, w, h] = ['left', 'top', 'width', 'height'].map(k => px(lens.style[k])); return [x, y, x + w, y + h]; };
const placed = ([x, y, w, h]) => [x, y, x + w, y + h];
// What shows of a card on its way: its place as moved and scaled, less what is clipped away.
function shown(card) {
  const r = card.getBoundingClientRect();
  const s = (r.right - r.left) / card.at[2];
  const [top, right, bottom, left] = /^inset\((\S+) (\S+) (\S+) (\S+) round \S+\)$/.exec(card.style.clipPath).slice(1).map(x => px(x) * s);
  return [r.left + left, r.top + top, r.right - right, r.bottom - bottom];
}

test('a spring gives the same motion however long the steps are', () => {
  for (const damping of [1, 0.7]) {
    let small = { x: 0, v: 40 };
    for (let i = 0; i < 20; i++) small = spring(small, 100, 0.01, 0.4, damping);
    const big = spring({ x: 0, v: 40 }, 100, 0.2, 0.4, damping);
    near(small.x, big.x, 1e-9, damping);
    near(small.v, big.v, 1e-7, damping);
  }
});

test('a spring sets out with the speed it is given, and comes to rest at its target', () => {
  for (const damping of [1, 0.7]) {
    near((spring({ x: 10, v: 300 }, 10, 1e-6, 0.4, damping).x - 10) / 1e-6, 300, 0.1, damping);
    const end = spring({ x: 10, v: 300 }, 80, 5, 0.4, damping);
    near(end.x, 80, 1e-6);
    near(end.v, 0, 1e-6);
  }
});

test('a spring with damping 1 never passes its target, and one with less passes it only a little', () => {
  const far = damping => Math.max(...Array.from({ length: 200 }, (_, i) => spring({ x: 0, v: 0 }, 100, i / 100, 0.4, damping).x));
  assert.ok(far(1) <= 100);
  assert.ok(far(0.7) > 101 && far(0.7) < 106, String(far(0.7)));
});

test('a window starts on the control that was pressed, with nothing in it to see yet', () => {
  const p = page();
  p.open(p.settings, () => p.button);
  const [lens] = p.lens();
  assert.deepEqual(edges(lens), placed(p.button.at));
  assert.equal(px(lens.style.borderRadius), 22); // the button's round end
  assert.equal(lens.children[0].style.backgroundColor, 'rgb(1, 2, 3)'); // in the button's colour
  assert.equal(lens.style.getPropertyValue('--full'), '.8'); // and made of the window's own glass
  assert.equal(lens.attrs['aria-hidden'], 'true');
  assert.deepEqual([p.settings.card.style.opacity, p.settings.children[0].style.opacity], ['0.000', '0.000']);
  assert.equal(p.settings.children.indexOf(lens), 1); // over the shade, under what is in the window
  assert.ok(p.settings.classList.contains('flowing')); // the card's own glass is off meanwhile
});

// First one sees where the window comes from, and then what is in it.
test('what is in a window begins to show a twentieth of a second after its glass', () => {
  for (const ms of [1000 / 60, 10]) {
    const p = page();
    const show = () => Number(p.settings.card.style.opacity);
    p.open(p.settings, () => p.button);
    p.picture(); // the clock starts with the first picture
    for (let at = ms; at < 51; at += ms) {
      p.picture(ms);
      assert.equal(show(), 0, `after ${at} ms`);
    }
    for (let i = 0; i < 2; i++) p.picture(ms);
    assert.ok(show() > 0);
  }
});

// Through a thin glass one could read what is behind it, right where the words of the window begin to show.
test('the glass frosts as it thickens, in the end as much as the window it becomes', () => {
  for (const name of ['backdropFilter', 'webkitBackdropFilter']) { // a Safari before 18 knows only the older name
    const p = page({ frost: { [name]: 'blur(28px) saturate(1.7)' } });
    const blur = () => Number(/^blur\(([\d.]+)px\) saturate\(1\.7\)$/.exec(p.lens()[0].style[name])[1]);
    p.open(p.settings, () => p.button);
    near(blur(), 8.4, 0.1);
    let last = blur();
    p.play(() => { if (p.lens().length) { assert.ok(blur() >= last); last = blur(); } });
    near(last, 28, 0.3);
    p.close(p.settings, () => p.button);
    near(blur(), 28, 0.01);
    last = blur();
    p.play(() => { if (p.lens().length) { assert.ok(blur() <= last); last = blur(); } });
    assert.ok(last < 14, `${last}`);
  }
});

test('a glass that is solid stays solid on its way', () => {
  for (const frost of [{ backdropFilter: 'none' }, {}]) { // the person wants none of it, or the browser can't do it
    const p = page({ frost });
    const none = () => { for (const { style } of p.lens()) assert.deepEqual([style.backdropFilter, style.webkitBackdropFilter], [undefined, undefined]); };
    p.open(p.settings, () => p.button);
    none();
    p.play(none);
    p.close(p.settings, () => p.button);
    p.play(none);
    assert.deepEqual(p.errors, []);
    p.clean();
  }
});

test('a window ends as the page has it, within a second, and leaves nothing behind', () => {
  for (const [box, longest] of [['menu', 0.7], ['dialog', 0.75], ['add', 0.8], ['settings', 0.85]]) {
    const p = page();
    p.open(p[box], () => p.button);
    const took = p.play();
    assert.ok(took > 0.25 && took < longest, `${box} took ${took} s`);
    p.clean();
    assert.equal(p[box].hidden, false);
    assert.equal(p.picture(), false); // and nothing is drawn any more
  }
});

test('the last picture of a window that opens is all but where the window stands', () => {
  for (const box of ['menu', 'dialog', 'add', 'settings']) {
    const p = page();
    p.open(p[box], () => p.button);
    let last;
    p.play(() => { const [lens] = p.lens(); if (lens) last = { at: edges(lens), show: Number(p.cardOf(p[box]).style.opacity), radius: px(lens.style.borderRadius) }; });
    placed(p.cardOf(p[box]).at).forEach((x, i) => near(last.at[i], x, 1.5, box));
    near(last.show, 1, 0.01);
    near(last.radius, px(p.cardOf(p[box]).css.borderTopLeftRadius), 0.5);
  }
});

test('what is in a window never shows outside its glass, and rides in the middle of it', () => {
  for (const [box, from] of [['settings', 'button'], ['settings', 'row'], ['menu', 'button'], ['add', 'button'], ['dialog', 'row']]) {
    const p = page();
    const card = p.cardOf(p[box]);
    const inside = () => {
      const [lens] = p.lens();
      if (!lens) return;
      const c = p.ghosts().length ? p.ghosts()[0].all(x => x.classList.contains('glass') && !x.classList.contains('lens'))[0] : card;
      const [g, s] = [edges(lens), shown(c)];
      for (const i of [0, 1]) assert.ok(s[i] >= g[i] - 0.1, `${box}: ${s} in ${g}`);
      for (const i of [2, 3]) assert.ok(s[i] <= g[i] + 0.1, `${box}: ${s} in ${g}`);
      near(s[0] + s[2], g[0] + g[2], 0.3, `${box} off the middle`);
    };
    p.open(p[box], () => p[from]);
    inside();
    p.play(inside);
    p.close(p[box], () => p[from]);
    inside();
    p.play(inside);
  }
});

// A click on a window that has only begun to show is meant for the window. It must not press what is in it unseen, nor go through to
// what is behind it: the shade there closes the window, and under the menu lie the tickets.
// Safari does not let go of the last clip-path when the window gets its shadow back, and cut off a strip of the window on the right and
// at the bottom (seen in the engine of macOS 27).
test('in Safari nothing is clipped, and what is in a window waits until the glass is nearly as large as the window', () => {
  const p = page({ safari: true });
  for (const [box, control] of [[p.settings, p.row], [p.menu, p.button], [p.add, p.button], [p.dialog, p.button]]) {
    const [, , wide, high] = p.cardOf(box).at;
    for (const go of [p.open, p.close]) {
      let halfway = 0;
      const look = () => {
        const [lens] = p.lens();
        if (!lens) return; // it has arrived
        const card = go === p.open ? p.cardOf(box) : p.ghosts()[0].all(x => x.classList.contains('glass') && x !== lens)[0];
        const [left, top, right, bottom] = edges(lens);
        const grown = Math.min((right - left) / wide, (bottom - top) / high);
        const seen = Number(card.style.opacity);
        assert.equal(card.style.clipPath ?? '', '');
        if (grown < 0.85) assert.equal(seen, 0, `${grown}`);
        if (grown > 0.95 && go === p.open) assert.ok(seen > 0, `${grown}`);
        if (seen > 0.1 && seen < 0.9) halfway += 1;
      };
      go(box, () => control);
      look();
      p.play(look);
      assert.ok(halfway >= 2, `it comes and goes softly: ${halfway}`);
      p.clean();
    }
  }
});

test('a window is marked while what is in it cannot be seen yet, so that a click there presses nothing', () => {
  for (const calm of [false, true]) {
    const p = page({ calm });
    for (const box of [p.menu, p.settings]) {
      const { style, classList } = p.cardOf(box);
      let pressable = 0;
      const check = () => {
        if (!style.opacity) return;
        assert.equal(classList.contains('unseen'), Number(style.opacity) < 0.5, style.opacity);
        if (!classList.contains('unseen')) pressable += 1;
      };
      p.open(box, () => p.button);
      assert.ok(classList.contains('unseen'));
      p.play(check);
      assert.ok(pressable > 5); // it can be pressed well before the motion is over
      p.clean();
    }
  }
  const p = page();
  p.open(p.settings, () => p.button);
  p.close(p.settings, () => p.button); // closed before it could be seen, the window itself is as it was
  assert.equal(p.settings.card.classList.contains('unseen'), false);
});

test('a window passes its place a little, and never by much', () => {
  const p = page();
  p.open(p.settings, () => p.button);
  let left = Infinity;
  p.play(() => { const [lens] = p.lens(); if (lens) left = Math.min(left, edges(lens)[0]); });
  const past = p.settings.card.at[0] - left;
  assert.ok(past > 0.5 && past < 12, String(past));
});

test('a window that closes leaves as a copy, and the window itself is free at once', () => {
  const p = page();
  Object.assign(p.settings.card, { scrollTop: 120 });
  p.add.scrollTop = 40;
  p.close(p.settings, () => p.button);
  const [ghost] = p.ghosts();
  assert.deepEqual([ghost.inert, ghost.attrs['aria-hidden']], [true, 'true']);
  const twin = ghost.children[0];
  assert.equal(p.body.children.indexOf(ghost), p.body.children.indexOf(p.settings) + 1); // after it: the page finds its own ids first
  assert.deepEqual([p.settings.style.opacity ?? '', p.settings.card.style.opacity ?? '', p.settings.classList.contains('flowing')], ['', '', false]);
  // The copy looks as the window did: scrolled as far, with the same choice in a list.
  const card = twin.children.find(x => x.classList.contains('card'));
  assert.equal(card.scrollTop, 120);
  assert.equal(twin.querySelectorAll('select')[0].value, 'Asia/Seoul');
  assert.deepEqual([card.style.opacity, twin.children[0].style.opacity], ['1.000', '1.000']);
  assert.deepEqual(edges(p.lens()[0]), placed(p.settings.card.at)); // and its glass starts where the window stood
  p.close(p.add, () => p.button);
  assert.equal(p.ghosts()[1].children[0].scrollTop, 40);
  p.play();
  p.clean();
});

test('a window that closes flows back into the control it came from', () => {
  for (const box of ['menu', 'dialog', 'add', 'settings']) {
    const p = page();
    p.close(p[box], () => p.button);
    let last;
    const took = p.play(() => { const [lens] = p.lens(); if (lens) last = { at: edges(lens), seen: Number(lens.style.opacity), tint: Number(lens.children[0].style.opacity) }; });
    assert.ok(took < 0.55, `${box} took ${took} s`);
    const size = Math.max(p.cardOf(p[box]).at[2], p.cardOf(p[box]).at[3]);
    placed(p.button.at).forEach((x, i) => near(last.at[i], x, size * 0.06, box));
    assert.ok(last.seen < 0.05, `${box}: the glass is gone when it is there`);
    assert.ok(last.tint > 0.8, `${box}: in the control's colour`);
    p.clean();
  }
});

test('its contents are gone before the glass is small', () => {
  const p = page();
  p.close(p.settings, () => p.button);
  p.play(() => {
    const [lens] = p.lens();
    if (!lens) return;
    const [l, , r] = edges(lens);
    const card = p.ghosts()[0].children[0].children.find(x => x.classList.contains('card'));
    if (r - l < 300) assert.ok(Number(card.style.opacity) < 0.1, `${card.style.opacity} at ${r - l}px`);
  });
});

// Turns a window around on its way. Its glass stays where it is, and its edges keep their speed, measured over a thousandth of a
// second before and after.
const turn = (p, box, first, second, pictures) => {
  first();
  for (let i = 0; i < pictures; i++) p.picture();
  const at = [edges(p.lens()[0])];
  const look = () => at.push(edges(p.lens()[0]));
  p.picture(1);
  look();
  second();
  look();
  p.picture(1);
  look();
  const [a, b, turned, c] = at;
  assert.ok(Math.max(...a.map((x, i) => Math.abs(b[i] - x))) > 0.2, `${box} stands still`);
  for (const i of [0, 1, 2, 3]) {
    near(turned[i], b[i], 0.02, `${box} jumps`);
    const [was, is] = [b[i] - a[i], c[i] - turned[i]];
    near(is, was, Math.abs(was) * 0.35 + 0.15, `${box}, side ${i}: px in a thousandth of a second`);
  }
};

test('closed on its way in, a window turns around where it is, at the speed it has', () => {
  for (const [box, from] of [['settings', 'button'], ['menu', 'button'], ['settings', 'row']]) {
    const p = page();
    turn(p, box, () => p.open(p[box], () => p[from]), () => p.close(p[box], () => p[from]), 5);
    assert.equal(p.lens().length, 1);
    assert.ok(p.play() < 0.55, box);
    p.clean();
  }
});

test('opened on its way out, it turns around too, and the copy is gone', () => {
  for (const [box, from] of [['settings', 'button'], ['menu', 'button'], ['settings', 'row']]) {
    const p = page();
    turn(p, box, () => p.close(p[box], () => p[from]), () => p.open(p[box], () => p[from]), 5);
    assert.deepEqual([p.ghosts().length, p.lens().length], [0, 1]);
    assert.ok(p.play() < 0.85, box);
    p.clean();
  }
});

test('what is in it does not flash when a window turns around, and the window itself is free at once', () => {
  const p = page();
  p.open(p.settings, () => p.button);
  for (let i = 0; i < 14; i++) p.picture();
  const was = Number(p.settings.card.style.opacity);
  assert.ok(was > 0.3 && was < 1);
  p.close(p.settings, () => p.button);
  assert.equal(p.settings.classList.contains('flowing'), false);
  for (const e of [p.settings.card, p.settings.children[0]]) for (const k of ['opacity', 'transform', 'filter', 'clipPath']) assert.equal(e.style[k] ?? '', '', k);
  const card = p.ghosts()[0].children[0].children.find(x => x.classList.contains('card'));
  near(Number(card.style.opacity), was, 0.001);
});

test('opened twice or closed twice, a window goes on as it was', () => {
  const p = page();
  p.open(p.settings, () => p.button);
  for (let i = 0; i < 5; i++) p.picture();
  const at = edges(p.lens()[0]);
  p.open(p.settings, () => p.row);
  assert.deepEqual([edges(p.lens()[0]), p.lens().length], [at, 1]);
  p.play();
  p.close(p.settings, () => p.button);
  p.close(p.settings, () => p.button);
  assert.equal(p.ghosts().length, 1);
  p.play();
  p.clean();
});

test('with no control to come from, a window gathers where it stands', () => {
  const p = page();
  const gone = p.make('button', { at: [900, 20, 90, 44] }); // taken off the page
  const flat = p.make('button', { at: [900, 20, 0, 0] });
  const above = p.make('div', { at: [100, -300, 1000, 90] });
  const beside = p.make('div', { at: [1300, 20, 90, 44] });
  p.body.append(flat, above, beside);
  for (const [what, from] of Object.entries({ none: () => null, nothing: undefined, gone: () => gone, flat: () => flat, above: () => above, beside: () => beside })) {
    p.open(p.add, from);
    const [l, t, r, b] = edges(p.lens()[0]);
    const [L, T, R, B] = placed(p.add.card.at);
    assert.ok(l > L && l < L + 30 && r < R && r > R - 30 && t > T && t < T + 30 && b > B - 10 && b < B + 15, `${what}: ${[l, t, r, b]}`);
    p.play();
    p.clean();
    p.close(p.add, from);
    assert.ok(p.play() < 0.5, what);
    p.clean();
  }
});

test('a control that is built anew meanwhile, or moves as the page scrolls, is followed', () => {
  const p = page();
  let row = p.row;
  p.close(p.settings, () => row);
  for (let i = 0; i < 5; i++) p.picture();
  p.row.remove();
  row = p.make('div', { at: [100, 200, 1000, 90] });
  p.body.append(row);
  let last;
  p.play(() => { const [lens] = p.lens(); if (lens) last = edges(lens); });
  placed(row.at).forEach((x, i) => near(last[i], x, 40));
  p.clean();
});

test('a window that grows while it opens takes the glass along', () => {
  const p = page();
  p.open(p.add, () => p.button);
  for (let i = 0; i < 6; i++) p.picture();
  p.add.card.at = [320, 72, 560, 640]; // the list has arrived
  let last;
  p.play(() => { const [lens] = p.lens(); if (lens) last = edges(lens); });
  placed(p.add.card.at).forEach((x, i) => near(last[i], x, 1.5));
  p.clean();
});

test('under reduced motion a window only fades', () => {
  const p = page({ calm: true });
  const only = card => {
    assert.equal(p.lens().length, 0);
    assert.deepEqual([card.style.transform ?? '', card.style.filter ?? '', card.style.clipPath ?? ''], ['', '', '']);
    return Number(card.style.opacity);
  };
  p.open(p.settings, () => p.button);
  let last = only(p.settings.card);
  assert.equal(last, 0);
  assert.equal(p.settings.classList.contains('flowing'), false);
  assert.ok(p.play(() => { if (p.settings.card.style.opacity) { const x = only(p.settings.card); assert.ok(x >= last); last = x; } }) < 0.5);
  assert.ok(last > 0.9);
  p.clean();
  p.close(p.settings, () => p.button);
  const card = p.ghosts()[0].children[0].children.find(x => x.classList.contains('card'));
  assert.equal(only(card), 1);
  assert.ok(p.play(() => only(card)) < 0.5);
  p.clean();
});

test('a tab that draws no pictures still ends every motion', () => {
  const p = page();
  p.open(p.settings, () => p.button);
  p.close(p.add, () => p.button);
  const running = p.timers.filter(t => t.on);
  assert.deepEqual(running.map(t => t.ms), [LONGEST_MS, LONGEST_MS]);
  for (const t of running) { t.on = false; t.fn(); }
  p.clean();
  p.picture(); // and a picture that comes late finds nothing to do
  assert.equal(p.picture(), false);
});

test('in a tab in the background windows open and close at once', () => {
  const p = page({ hidden: true });
  p.open(p.settings, () => p.button);
  p.clean();
  p.close(p.settings, () => p.button);
  p.clean();
  assert.equal(p.picture(), false);
  // One that was on its way when the tab went there closes as well.
  p.win.document.hidden = false;
  p.open(p.settings, () => p.button);
  p.win.document.hidden = true;
  p.close(p.settings, () => p.button);
  p.clean();
});

test('a motion that fails leaves the window as the page has it, and tells the console', () => {
  for (const [when, pictures] of [['at once', 0], ['on its way', 5]]) {
    for (const way of ['open', 'close']) {
      const p = page();
      const real = p.win.getComputedStyle;
      const fail = () => { throw new Error('no style'); };
      if (!pictures) p.win.getComputedStyle = fail;
      p[way](p.settings, () => p.button);
      for (let i = 0; i < pictures; i++) p.picture();
      p.win.getComputedStyle = fail;
      p.play();
      p.clean();
      assert.deepEqual(p.errors.map(e => e.message), ['no style'], `${way} ${when}`);
      assert.equal(p.settings.hidden, way === 'close');
      p.win.getComputedStyle = real;
      p.open(p.settings, () => p.button); // the next one is drawn as ever
      assert.equal(p.lens().length, 1);
    }
  }
});

test('two windows move at once, each with its own glass', () => {
  const p = page();
  p.open(p.settings, () => p.button);
  for (let i = 0; i < 3; i++) p.picture();
  p.open(p.dialog, () => p.row);
  assert.deepEqual([p.lens(p.settings).length, p.lens(p.dialog).length], [1, 1]);
  p.play();
  p.clean();
  p.open(p.dialog, () => p.row);
  p.close(p.settings, () => p.button);
  assert.deepEqual([p.lens(p.dialog).length, p.ghosts().length], [1, 1]);
  p.play();
  p.clean();
});

test('a slow computer shows fewer pictures of the same motion, not a slower one', () => {
  for (const [way, longest] of [['open', 1], ['close', 0.8]]) {
    const p = page();
    p[way](p.settings, () => p.button);
    let seen = null;
    const took = p.play(n => { if (seen === null && Number(p.settings.card.style.opacity) >= 0.5) seen = n * 0.2; }, 200);
    assert.ok(took <= longest, `${way} took ${took} s`);
    if (way === 'open') assert.ok(seen < 0.65, `what is in it shows after ${seen} s`);
    p.clean();
  }
  const p = page();
  p.open(p.settings, () => p.button);
  for (let i = 0; i < 4; i++) p.picture();
  p.picture(4000); // the computer was asleep
  p.clean();
});

// The first picture of a window is the slowest: the browser lays it out and blurs for the first time.
test('however long its first picture takes, a window is seen to come out of its control', () => {
  const [p, q] = [page(), page()];
  for (const [x, first] of [[p, 400], [q, 50]]) {
    x.open(x.settings, () => x.button);
    x.picture();
    x.picture(first);
  }
  assert.deepEqual(edges(p.lens()[0]), edges(q.lens()[0]));
  for (const x of [p, q]) x.picture(120); // from there on it keeps up with the clock
  assert.deepEqual(edges(p.lens()[0]), edges(q.lens()[0]));
  const r = page();
  r.open(r.settings, () => r.button);
  r.picture();
  r.picture(50);
  for (let i = 0; i < 12; i++) r.picture(10);
  edges(r.lens()[0]).forEach((x, i) => near(edges(p.lens()[0])[i], x, 0.1)); // where it is after as long in small steps
});

test('the next window starts on its control too, however long ago the last one was', () => {
  const p = page();
  p.open(p.settings, () => p.button);
  p.play();
  p.picture(9000);
  p.open(p.dialog, () => p.row);
  p.picture();
  assert.deepEqual(edges(p.lens()[0]), placed(p.row.at));
});

test('it knows what was pressed last, and the light spreads from there', () => {
  const p = page();
  assert.equal(p.glass.pressed(), null);
  const label = p.make('span');
  p.button.append(label);
  p.click(label, { x: 930, y: 50 });
  assert.equal(p.glass.pressed(), p.button);
  p.open(p.settings, () => p.button);
  const light = () => { const shine = p.lens()[0].children[1]; return ['--x', '--y'].map(k => shine.style.getPropertyValue(k)); };
  assert.deepEqual(light(), ['30.00px', '30.00px']);
  p.play();
  p.clean();
  p.click(p.button, { detail: 0 }); // pressed with a key: no finger, so the light is in the middle
  p.open(p.settings, () => p.button);
  assert.deepEqual(light(), ['', '']);
  p.play();
  p.click(p.row);
  assert.equal(p.glass.pressed(), null); // a click on no control
});
