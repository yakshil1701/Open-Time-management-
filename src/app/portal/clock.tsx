"use client";
import { useEffect, useRef, useState, useTransition } from "react";
import { useCamera } from "../camera.ts";
import { portalPunchAction } from "./actions.ts";

type Shift = { id: string; time: string; job: string; note: string; canIn: boolean; canOut: boolean };
const ERROR: Record<string, string> = {
  closed: "Clock in opens when the shift starts and closes when it ends.",
  not_online: "This shift isn't online any more. Clock in at a kiosk.",
  no_job: "This shift's job isn't yours any more. Ask your manager.",
  changed: "Your manager has changed this punch. Ask them before you clock in or out again.",
};

// Clock in and out of today's online shift. Each tap asks first, over a live front-camera preview like the kiosk; Yes takes the
// photo from the preview and punches. No camera, or a denied one, never stops the punch. The camera is on only while asking.
// The server checks everything again.
export function OnlineClock({ shifts }: { shifts: Shift[] }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [ask, setAsk] = useState<{ type: "in" | "out"; shift: Shift } | null>(null);
  const [live, setLive] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const { videoRef, off, capture } = useCamera(ask !== null);
  // Open while asking; closed when the page is hidden (Next keeps a left page mounted), so it never comes back open.
  useEffect(() => {
    const d = dialog.current;
    if (ask) d?.showModal();
    return () => d?.close();
  }, [ask]);
  const yes = () => {
    const { type, shift } = ask!, photo = capture();
    dialog.current?.close();
    start(async () => {
      const r = await portalPunchAction({ type, shiftId: shift.id, photo });
      setError(r.ok ? null : ERROR[r.error] ?? "That didn't work. Reload the page and try again.");
    });
  };
  const button = "h-12 w-fit rounded-full px-6 text-lg font-bold text-lobby shadow-sm disabled:opacity-60";
  const word = ask?.type === "out" ? "clock-out" : "clock-in";
  return (
    <section aria-labelledby="online" className="mt-6 glass rounded-3xl p-5" data-testid="online-clock">
      <h2 id="online" className="text-xl font-bold">Online shift today</h2>
      <ul className="mt-3 grid gap-4">
        {shifts.map((s) => (
          <li key={s.id} className="grid gap-2">
            <p><span className="font-semibold tabular-nums">{s.time}</span> <span className="text-ink-2">{s.job}</span></p>
            <p className="text-sm text-ink-2">{s.note}</p>
            {s.canOut ? <button type="button" disabled={pending} onClick={() => setAsk({ type: "out", shift: s })} className={`${button} bg-out`}>Clock out</button>
              : s.canIn && <button type="button" disabled={pending} onClick={() => setAsk({ type: "in", shift: s })} className={`${button} bg-in`}>Clock in</button>}
          </li>
        ))}
      </ul>
      {shifts.some((s) => s.canIn || s.canOut) && <p className="mt-3 text-sm text-ink-2">The camera takes one photo when you clock in and out, like at the kiosk.</p>}
      {error && <p role="alert" className="mt-2 font-semibold text-alarm">{error}</p>}

      <dialog ref={dialog} aria-labelledby="clock-ask" onClose={() => { if (!dialog.current?.open) { setAsk(null); setLive(false); } }}
        className="m-auto w-[calc(100%-2rem)] max-w-sm glass-pop rounded-3xl p-5 text-ink backdrop:bg-ink/30 backdrop:backdrop-blur-sm">
        <h2 id="clock-ask" className="text-xl font-bold">{ask?.type === "out" ? "Clock out now?" : "Clock in now?"}</h2>
        {ask && <p className="mt-1"><span className="font-semibold tabular-nums">{ask.shift.time}</span> <span className="text-ink-2">{ask.shift.job}</span></p>}
        <video ref={videoRef} muted playsInline onPlaying={() => setLive(true)} aria-label="Front camera"
          className="mt-3 aspect-[4/3] w-full -scale-x-100 rounded-2xl bg-lobby-2 object-cover" />
        {off ? <p role="status" className="mt-2 font-semibold text-flag">No camera: your {word} is saved without a photo.</p>
          : !live && <p role="status" className="mt-2 text-sm text-ink-2">Starting the camera…</p>}
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={() => dialog.current?.close()} className="h-12 rounded-full border border-line bg-white/80 px-6 font-semibold">Later</button>
          {/* Yes once the preview is live, or the camera is known to be off: never a photo from before it started. */}
          <button type="button" onClick={yes} disabled={!live && !off} className={`${button} ${ask?.type === "out" ? "bg-out" : "bg-in"}`}>Yes</button>
        </div>
      </dialog>
    </section>
  );
}
