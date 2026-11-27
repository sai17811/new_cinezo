/**
 * Bottom sheet dialog. Takes focus when it opens, closes on Escape or a tap outside,
 * stops the page behind it scrolling, and hands focus back to whatever opened it.
 */
import type React from "react";
import { useEffect, useRef } from "react";

export function Sheet({ label, onClose, children, footer }: { label: string; onClose: () => void; children: React.ReactNode; footer?: React.ReactNode }) {
  const panel = useRef<HTMLDivElement>(null);
  // Parents pass a new onClose on every render; the latest one is used without re-running the setup.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close.current();
    addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      opener?.focus?.();
    };
  }, []);
  return (
    <div className="oa-layer">
      <button type="button" className="oa-scrim" aria-label="Close" tabIndex={-1} onClick={onClose} />
      <div className="oa-sheet" role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} ref={panel}>
        <button type="button" className="oa-close" aria-label="Close" onClick={onClose}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
        <div className="oa-sheet-body">{children}</div>
        {footer && <div className="oa-sheet-foot">{footer}</div>}
      </div>
    </div>
  );
}

export function Stepper({ qty, max, onChange, label }: { qty: number; max: number; onChange: (delta: number) => void; label: string }) {
  return (
    <span className="oa-stepper">
      <button type="button" aria-label={`One less ${label}`} onClick={() => onChange(-1)}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 12h12" /></svg>
      </button>
      <b aria-live="polite">{qty}</b>
      <button type="button" aria-label={`One more ${label}`} disabled={qty >= max} onClick={() => onChange(1)}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 6v12M6 12h12" /></svg>
      </button>
    </span>
  );
}
