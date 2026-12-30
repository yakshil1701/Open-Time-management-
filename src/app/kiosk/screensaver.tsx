"use client";
import { useEffect, useLayoutEffect, useRef } from "react";
import { Logo } from "../logo.tsx";

const GROW_MS = 1700, SHRINK_MS = 1100, DRIFT_MS = 40_000, STEPS = 60;
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

// How far along the movement is, 0 to 1, at each step: slow, fast, slow. The eye reads growth as a ratio (twice as big), not in
// pixels, so it's the ratio that's eased: a small box growing by even pixels seems to burst open, then crawl.
function progress(times: number) { // times: how many times bigger it gets
  return Array.from({ length: STEPS + 1 }, (_, i) => {
    const t = i / STEPS, eased = t * t * t * (t * (6 * t - 15) + 10);
    return times > 1.01 ? (times ** eased - 1) / (times - 1) : eased;
  });
}

// The movement: from the card's place on screen now (it moves if the iPad is turned) to the whole screen. [the sheet, the logo on it]
function frames(card: HTMLElement | null, logo: HTMLElement): [Keyframe[], Keyframe[]] {
  const c = card?.getBoundingClientRect(), small = card?.querySelector("img")?.getBoundingClientRect();
  if (!c || !small || calm()) return [[{ opacity: 0 }, { opacity: 1 }], []];
  const w = logo.offsetWidth, x = (innerWidth - w) / 2, y = (innerHeight - logo.offsetHeight) / 2; // its resting place, untransformed
  const steps = progress(innerWidth / c.width), size = small.width / w; // one pace for both, so the logo stays in its box
  return [
    steps.map((p) => ({ clipPath: `inset(${[c.top, innerWidth - c.right, innerHeight - c.bottom, c.left].map((side) => `${side * (1 - p)}px`).join(" ")} round ${16 * (1 - p)}px)` })),
    steps.map((p) => ({ transform: `translate(${(small.left - x) * (1 - p)}px, ${(small.top - y) * (1 - p)}px) scale(${size + (1 - size) * p})` })),
  ];
}

// The kiosk at rest: the logo's own card in the corner (`card`) grows until it fills the screen, the logo gliding to the middle.
// One touch or key runs the same movement backwards, from wherever it is, then calls onDone. That touch does nothing else.
export function Screensaver({ card, label, onDone }: { card: React.RefObject<HTMLElement | null>; label: string; onDone: () => void }) {
  const sheet = useRef<HTMLButtonElement>(null), logo = useRef<HTMLSpanElement>(null), drift = useRef<HTMLSpanElement>(null);
  const moves = useRef<Animation[]>([]), waking = useRef(false);

  useLayoutEffect(() => {
    const [a, b] = frames(card.current, logo.current!), timing: KeyframeAnimationOptions = { duration: GROW_MS, fill: "both" };
    moves.current = [sheet.current!.animate(a, timing), logo.current!.animate(b, timing)];
    waking.current = false;
    // A slow drift, so the logo never leaves a mark on a screen that's on all day.
    const sway = calm() ? null : drift.current!.animate([{ transform: "translate(0, 0)" }, { transform: "translate(2vw, 2vh)" }, { transform: "translate(-2vw, 1vh)" }, { transform: "translate(0, 0)" }],
      { duration: DRIFT_MS, delay: GROW_MS, iterations: Infinity, easing: "ease-in-out" });
    return () => { moves.current.forEach((m) => m.cancel()); sway?.cancel(); };
  }, [card]);

  const wake = () => {
    if (waking.current) return;
    waking.current = true;
    if (!moves.current[0].currentTime) return onDone(); // not moved yet; reversing from 0 would jump to the end first
    const el = drift.current!, at = getComputedStyle(el).transform;
    el.getAnimations().forEach((m) => m.cancel());
    if (at !== "none") el.animate([{ transform: at }, { transform: "none" }], { duration: SHRINK_MS, easing: "ease-in-out" });
    frames(card.current, logo.current!).forEach((f, i) => (moves.current[i].effect as KeyframeEffect).setKeyframes(f));
    moves.current.forEach((m) => { m.updatePlaybackRate(GROW_MS / SHRINK_MS); m.reverse(); });
    moves.current[0].finished.then(onDone, () => {}); // cancelled: it's already gone
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { e.preventDefault(); e.stopImmediatePropagation(); wake(); }; // before the PIN pad sees it
    addEventListener("keydown", onKey, true);
    return () => removeEventListener("keydown", onKey, true);
  });

  return (
    <button ref={sheet} type="button" aria-label={label} data-testid="screensaver" onPointerDown={wake} onClick={wake}
      className="fixed inset-0 z-50 flex cursor-none items-center justify-center overflow-hidden bg-mist [touch-action:none] focus-visible:outline-none">
      <span ref={drift} className="block">
        <span ref={logo} className="block w-[90vw] origin-top-left will-change-transform"><Logo className="w-full" /></span>
      </span>
    </button>
  );
}
