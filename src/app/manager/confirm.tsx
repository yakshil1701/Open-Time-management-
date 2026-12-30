"use client";
// "Are you sure?" for the whole manager area: one dialog, wired by listening on the window, so forms keep their own logic.
// - Sending a form that changes data asks "Save these changes?", or the question in its data-confirm. Filters (a page
//   address as their action) and forms or buttons marked data-no-confirm go straight through.
// - A button or link with data-confirm (delete, remove, turn off) asks that question first, with a red answer button.
// - While a form on screen has unsaved changes, leaving asks first: a link, a filter, signing out (a data-leave form),
//   closing the tab, Back/Forward (where the browser has the Navigation API), Escape in a dialog, or a data-leave
//   button (Cancel) that throws the typed text away.
import { useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { danger, primary, secondary } from "./ui.tsx";

type Ask = { text: string; ok: string; cancel: string; red?: boolean };
const LEAVE: Ask = { text: "Leave without saving? Your changes will be lost.", ok: "Leave", cancel: "Stay" };

// Filters are sent to a page address (next/form); actions that change data never are.
const isFilter = (f: HTMLFormElement) => !!f.getAttribute("action")?.startsWith("/");
const changes = (f: HTMLFormElement) => !f.closest("[data-no-confirm]") && !isFilter(f);
const shown = (f: HTMLFormElement) => typeof f.checkVisibility === "function" ? f.checkVisibility() : f.getClientRects().length > 0;

// The Navigation API (Back/Forward), where the browser has it. Not in TypeScript's DOM types yet.
type TraverseEvent = Event & { navigationType: string; cancelable: boolean; destination: { key: string } };
type Navigation = EventTarget & { traverseTo: (key: string) => unknown };

export function Confirm() {
  const dialog = useRef<HTMLDialogElement>(null);
  const stay = useRef<HTMLButtonElement>(null);
  const then = useRef<(() => void) | null>(null);
  const [ask, setAsk] = useState<Ask>(LEAVE);
  const title = useId();

  useEffect(() => {
    // Typed into since the last send; sent, but answered with an error (still not saved).
    const dirty = new Set<HTMLFormElement>(), sent = new Set<HTMLFormElement>();
    // Said "Leave": the left page starts fresh when it's hidden (manager/template.tsx), so its forms drop out below; until then,
    // and for a full page load (the kiosk link), closing the tab doesn't ask a second time. Typing again clears it.
    let leaving = false;
    const onUnload = (e: BeforeUnloadEvent) => { if (!leaving && unsaved().length) { e.preventDefault(); e.returnValue = true; } };
    // Only listen while something may be unsaved: a beforeunload listener keeps the page out of the back/forward cache.
    const watch = () => { if (dirty.size || sent.size) addEventListener("beforeunload", onUnload); else removeEventListener("beforeunload", onUnload); };
    // Only forms on screen count (a hidden page can be in the DOM for a moment). Forms that are gone drop out.
    const unsaved = () => {
      let gone = false;
      for (const f of [...dirty, ...sent]) if (!f.isConnected) { dirty.delete(f); sent.delete(f); gone = true; }
      if (gone) watch();
      return [...dirty, ...[...sent].filter((f) => f.querySelector("[role=alert]"))].filter(shown);
    };
    const drop = (scope: Node) => { unsaved().forEach((f) => { if (scope.contains(f)) { dirty.delete(f); sent.delete(f); } }); watch(); };
    let pass: EventTarget | null = null; // the one submit or click we send again after a yes
    const open = (a: Ask, yes: () => void) => {
      flushSync(() => setAsk(a)); // the right question is in place before it's announced
      then.current = yes;
      dialog.current!.returnValue = "";
      dialog.current!.showModal();
      stay.current!.focus(); // the safe answer
    };
    const block = (e: Event) => { e.preventDefault(); e.stopImmediatePropagation(); };

    const onInput = (e: Event) => {
      const f = (e.target as HTMLInputElement).form;
      if (!f || !changes(f)) return;
      dirty.add(f);
      sent.delete(f);
      leaving = false;
      watch();
    };
    const onSubmit = (e: SubmitEvent) => {
      const f = e.target as HTMLFormElement, by = e.submitter as HTMLButtonElement | null;
      const again = () => { pass = f; f.requestSubmit(by); pass = null; };
      if (pass === f) {
        if (dirty.delete(f)) sent.add(f);
        return watch();
      }
      // Filters and signing out leave the page: ask only if another form on screen has unsaved changes.
      if (isFilter(f) || f.hasAttribute("data-leave")) {
        if (unsaved().some((x) => x !== f)) { block(e); open(LEAVE, () => { leaving = true; again(); }); }
        return;
      }
      if (!changes(f) || by?.hasAttribute("data-no-confirm")) return;
      block(e);
      open({ text: by?.dataset.confirm ?? f.dataset.confirm ?? "Save these changes?", ok: by?.textContent?.trim() || "Save", cancel: "Cancel", red: !!by?.dataset.confirm }, again);
    };
    const onClick = (e: MouseEvent) => {
      const el = (e.target as Element).closest?.("a[href], button") as HTMLElement | null | undefined;
      if (!el || el === pass || el.closest("dialog") === dialog.current) return;
      const again = () => { pass = el; el.click(); pass = null; };
      // Submit buttons are asked about when their form is sent, above.
      if (el.dataset.confirm && !(el instanceof HTMLButtonElement && el.type === "submit" && el.form)) {
        block(e);
        open({ text: el.dataset.confirm, ok: el.textContent?.trim() || "Yes", cancel: "Cancel", red: true }, again);
        return;
      }
      // A link to another page of ours in this tab, or a data-leave button throwing away its dialog's or form's text.
      if (el instanceof HTMLAnchorElement) {
        const here = el.origin === location.origin && (!el.target || el.target === "_self") && !el.hasAttribute("download");
        if (here && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && unsaved().length) {
          block(e);
          open(LEAVE, () => { leaving = true; again(); });
        }
      } else if (el.hasAttribute("data-leave")) {
        const scope = el.closest("dialog, form");
        if (scope && unsaved().some((f) => scope.contains(f))) {
          block(e);
          open(LEAVE, () => { drop(scope); again(); });
        }
      }
    };
    // Escape in another dialog (the shift dialog) with unsaved changes in it. A repeated Escape the browser won't let
    // us stop isn't cancelable: let it be.
    const onCancel = (e: Event) => {
      const d = e.target as HTMLDialogElement;
      if (!e.cancelable || d === dialog.current || !unsaved().some((f) => d.contains(f))) return;
      e.preventDefault();
      open(LEAVE, () => { drop(d); d.close(); });
    };
    // Back/Forward. Where the Navigation API is missing, they go without asking.
    const nav = (window as unknown as { navigation?: Navigation }).navigation;
    const onNavigate = (e: Event) => {
      const n = e as TraverseEvent;
      if (n.navigationType !== "traverse" || !n.cancelable || leaving || !unsaved().length) return;
      n.preventDefault();
      open(LEAVE, () => { leaving = true; nav!.traverseTo(n.destination.key); });
    };

    addEventListener("input", onInput, true);
    addEventListener("change", onInput, true);
    addEventListener("submit", onSubmit, true);
    addEventListener("click", onClick, true);
    addEventListener("cancel", onCancel, true);
    nav?.addEventListener("navigate", onNavigate);
    return () => {
      removeEventListener("input", onInput, true);
      removeEventListener("change", onInput, true);
      removeEventListener("submit", onSubmit, true);
      removeEventListener("click", onClick, true);
      removeEventListener("cancel", onCancel, true);
      removeEventListener("beforeunload", onUnload);
      nav?.removeEventListener("navigate", onNavigate);
    };
  }, []);

  return (
    <dialog ref={dialog} role="alertdialog" aria-labelledby={title} data-testid="confirm"
      onClose={() => { const yes = dialog.current!.returnValue === "ok" ? then.current : null; then.current = null; yes?.(); }}
      className="m-auto w-full max-w-sm glass-pop rounded-3xl p-6 text-ink backdrop:bg-ink/30 backdrop:backdrop-blur-sm">
      <h2 id={title} className="text-lg font-bold">{ask.text}</h2>
      <div className="mt-5 flex flex-wrap justify-end gap-2 whitespace-nowrap">
        <button ref={stay} type="button" onClick={() => dialog.current!.close()} className={secondary}>{ask.cancel}</button>
        <button type="button" onClick={() => dialog.current!.close("ok")} className={ask.red ? danger : primary}>{ask.ok}</button>
      </div>
    </dialog>
  );
}
