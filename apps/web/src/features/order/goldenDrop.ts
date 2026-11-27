/**
 * "The Golden Drop": when a customer adds an item, a round copy of its picture lifts,
 * then drops along a gravity arc into the price on the "View order" bar. On landing the
 * bar ripples softly from the impact point, the price settles, and Android phones give
 * an 8 ms tick. The cart itself has already updated; this is decoration on top.
 *
 * Plain DOM and the Web Animations API, outside React: only transform and opacity are
 * animated, nothing re-renders, and every element made here is removed when its
 * animation ends or is cancelled. Skipped entirely for reduced motion, browsers without
 * element.animate, a picture that hasn't loaded, or a bar that isn't on screen.
 */

const FLIGHT_MS = 440; // full drop
const QUICK_MS = 300; // repeat taps within REPEAT_MS of the last drop
const REPEAT_MS = 600;
const RIPPLE_MS = 360;
const BAR_RISE_MS = 220;
const MAX_IN_FLIGHT = 3;
const TARGET = "[data-drop-target]";

type Flight = { nodes: Element[]; animations: Animation[] };
const flights = new Set<Flight>();
let lastDrop = 0;
let lastTick = 0;
/** Set when a drop starts before the bar exists, so the bar rises to meet it (see riseBar). */
let barPending = false;

const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const supported = () => typeof Element !== "undefined" && typeof Element.prototype.animate === "function";

/** Stop every drop in progress, e.g. when the cart sheet opens over the bar. */
export function cancelDrops() {
  for (const flight of flights) {
    for (const a of flight.animations) a.cancel();
    for (const n of flight.nodes) n.remove();
  }
  flights.clear();
  barPending = false;
}

/**
 * Called by the bar when it mounts (before paint). If a drop is waiting for it, the bar
 * slides up from the bottom while the food is in the air, so they meet.
 */
export function riseBar(bar: HTMLElement | null) {
  if (!barPending || !bar) return;
  barPending = false;
  bar.animate([{ transform: "translateY(100%)" }, { transform: "translateY(0)" }], {
    duration: BAR_RISE_MS,
    easing: "cubic-bezier(.2,.8,.2,1)",
  });
}

/** Leave the options sheet with a quick fade instead of vanishing, while the picture lifts out of it. */
export function fadeOut(layer: Element | null) {
  if (!layer || reduced() || !supported() || !layer.parentElement) return;
  const ghost = layer.cloneNode(true) as HTMLElement;
  ghost.setAttribute("aria-hidden", "true");
  ghost.style.pointerEvents = "none";
  layer.parentElement.append(ghost);
  const fade = ghost.animate([{ opacity: 1 }, { opacity: 0, transform: "translateY(12px)" }], { duration: 120, easing: "ease-out", fill: "forwards" });
  const flight: Flight = { nodes: [ghost], animations: [fade] };
  flights.add(flight);
  fade.finished.catch(() => undefined).finally(() => {
    ghost.remove();
    flights.delete(flight);
  });
}

/**
 * Drop a copy of `source` (the item's picture) into the bar. Call it in the same click
 * handler as the cart update, before it; it never waits on, or blocks, the cart.
 */
export function goldenDrop(source: HTMLImageElement | null) {
  if (reduced() || !supported() || document.hidden) return;
  if (!source?.isConnected || !source.complete || !source.naturalWidth) return;
  let inFlight = 0;
  for (const f of flights) if (f.nodes[0]?.classList.contains("gd-flight")) inFlight++;
  if (inFlight >= MAX_IN_FLIGHT) return;

  const now = performance.now();
  const quick = now - lastDrop < REPEAT_MS;
  lastDrop = now;
  // Measure the picture now: the sheet it sits in may close in this same click.
  const from = source.getBoundingClientRect();
  if (!from.width || from.bottom < 0 || from.top > innerHeight) return;
  if (!document.querySelector(TARGET)) barPending = true;

  // The bar may only mount on this render (first item), so look for it on the next frames.
  let tries = 0;
  const find = () => {
    const target = document.querySelector<HTMLElement>(TARGET);
    if (!target && ++tries < 4) return void requestAnimationFrame(find);
    barPending = false;
    if (target) fly(source.currentSrc || source.src, from, target, quick);
  };
  requestAnimationFrame(find);
}

function fly(src: string, from: DOMRect, target: HTMLElement, quick: boolean) {
  // Where the price will be once the bar has finished rising (if it is): its resting place.
  const bar = target.closest<HTMLElement>(".oa-btn");
  const to = target.getBoundingClientRect();
  const rest = restingOffset(target);
  const viewport = visualViewport?.height ?? innerHeight;
  const toX = to.left + to.width / 2;
  const toY = to.top - rest + to.height / 2;
  if (!bar || !to.width || toY > viewport || toY < 0) return; // bar hidden, e.g. behind the keyboard

  const size = Math.min(from.width, from.height, quick ? 44 : 64);
  const fromX = from.left + from.width / 2;
  const fromY = from.top + from.height / 2;
  const dx = toX - fromX;
  const dy = toY - fromY;
  const duration = quick ? QUICK_MS : FLIGHT_MS;
  const lift = quick ? 0 : Math.min(56, 18 + Math.abs(dx) * 0.12);

  // Three layers so each axis can have its own easing: even sideways, gravity downwards.
  const x = document.createElement("div");
  x.className = "gd-flight";
  x.setAttribute("aria-hidden", "true");
  x.style.cssText = `left:${fromX - size / 2}px;top:${fromY - size / 2}px;width:${size}px;height:${size}px`;
  const y = document.createElement("div");
  y.className = "gd-axis";
  const drop = document.createElement("div");
  drop.className = "gd-drop";
  const shadow = document.createElement("div");
  shadow.className = "gd-shadow";
  const img = document.createElement("img");
  img.src = src; // already loaded for the menu, so no new download
  img.alt = "";
  img.decoding = "sync";
  drop.append(shadow, img);
  y.append(drop);
  x.append(y);
  document.body.append(x);

  const start = quick ? 0.7 : 1;
  const animations = [
    x.animate([{ transform: "translateX(0)" }, { transform: `translateX(${dx}px)` }], { duration, easing: "cubic-bezier(.33,0,.67,1)" }),
    y.animate(
      quick
        ? [{ transform: "translateY(0)" }, { transform: `translateY(${dy}px)` }]
        : [
            { transform: "translateY(0)", easing: "cubic-bezier(.3,.7,.5,1)" },
            { transform: `translateY(${-lift}px)`, offset: 0.24, easing: "cubic-bezier(.55,0,.85,.4)" },
            { transform: `translateY(${dy}px)` },
          ],
      { duration, easing: quick ? "cubic-bezier(.55,0,.85,.4)" : "linear" },
    ),
    drop.animate(
      [
        { transform: `scale(${start})`, opacity: 1 },
        ...(quick ? [] : [{ transform: "scale(1.08)", opacity: 1, offset: 80 / FLIGHT_MS }]),
        { transform: `scale(${start * 0.5})`, opacity: 1, offset: 0.85 },
        { transform: `scale(${start * 0.22})`, opacity: 0 },
      ],
      { duration, easing: "linear", fill: "forwards" },
    ),
    shadow.animate([{ opacity: 0 }, { opacity: quick ? 0.2 : 0.35, offset: 0.2 }, { opacity: 0 }], { duration, easing: "linear" }),
  ];
  const flight: Flight = { nodes: [x], animations };
  flights.add(flight);
  const done = () => {
    x.remove();
    flights.delete(flight);
  };
  animations[1].finished.then(() => land(toX, toY), () => undefined).finally(done);
}

/** How far the price still has to move up because the bar is mid-rise. */
function restingOffset(target: HTMLElement) {
  const bar = target.closest<HTMLElement>(".oa-bar");
  if (!bar) return 0;
  if (!bar.getAnimations().some((a) => a.playState === "running")) return 0;
  const transform = getComputedStyle(bar).transform;
  return transform === "none" ? 0 : new DOMMatrixReadOnly(transform).m42;
}

/** The food has reached the price: soft ripple from the impact point, price settle, tick. */
function land(x: number, y: number) {
  const target = document.querySelector<HTMLElement>(TARGET);
  const button = target?.closest<HTMLElement>(".oa-btn");
  if (!target || !button) return;
  const box = button.getBoundingClientRect();
  const reach = Math.hypot(Math.max(x - box.left, box.right - x), Math.max(y - box.top, box.bottom - y));
  const ripple = document.createElement("span");
  ripple.className = "gd-ripple";
  ripple.setAttribute("aria-hidden", "true");
  ripple.style.cssText = `left:${x - box.left - reach}px;top:${y - box.top - reach}px;width:${reach * 2}px;height:${reach * 2}px`;
  button.append(ripple);
  const animations = [
    ripple.animate([{ transform: "scale(0)", opacity: 1 }, { transform: "scale(1)", opacity: 0 }], { duration: RIPPLE_MS, easing: "cubic-bezier(.2,.6,.3,1)" }),
    target.animate([{ transform: "scale(1)" }, { transform: "scale(1.04)", offset: 0.35 }, { transform: "scale(1)" }], { duration: RIPPLE_MS, easing: "ease-out" }),
  ];
  const flight: Flight = { nodes: [ripple], animations };
  flights.add(flight);
  animations[0].finished.catch(() => undefined).finally(() => {
    ripple.remove();
    flights.delete(flight);
  });
  // Android only (iOS Safari has no vibration API); at most one tick per 120 ms.
  const now = performance.now();
  if (now - lastTick > 120 && typeof navigator.vibrate === "function") {
    lastTick = now;
    try {
      navigator.vibrate(8);
    } catch {
      // Some browsers refuse without a recent tap; the drop is complete without it.
    }
  }
}

/** Stop drops when the page is hidden, so nothing is left half-way when the customer comes back. */
if (typeof document !== "undefined") document.addEventListener("visibilitychange", () => document.hidden && cancelDrops());
