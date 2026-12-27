/**
 * Provenance: origin=own-work, license=MIT
 * Adapted from keyframery.com (MIT): dialog anatomy (title top-left, corner X, right-aligned answers).
 */
"use client";
import { useEffect, useRef, type ReactNode } from "react";

const ALERT_SURFACE =
  "flex w-full items-start gap-2 rounded-[10px] border border-border bg-muted px-3 py-2 text-left text-[14px] leading-[22px] font-medium text-destructive " +
  "[border-color:color-mix(in_srgb,var(--destructive)_28%,transparent)] [background-color:color-mix(in_srgb,var(--destructive)_6%,transparent)]";

/**
 * Create dialog — a modal <dialog> over the list, laid out like the keyframery
 * dialog: title + description top-left, a corner X to close, fields stacked in
 * one column, and the answers (Cancel + primary) right-aligned at the foot.
 */
export interface CreateDialogProps {
  id: string;
  title: string;
  description?: ReactNode;
  /** Error/notice line above the fields; a string is wrapped in the alert surface. */
  note?: ReactNode;
  onClose: () => void;
  children?: ReactNode;
}

export function CreateDialog({ id, title, description, note, onClose, children }: CreateDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof el.showModal === "function") {
      if (!el.open) el.showModal();
    } else if (!el.hasAttribute("open")) {
      el.setAttribute("open", "");
    }
    return () => {
      if (typeof el.close === "function" && el.open) el.close();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      id={id}
      data-testid={`${id}-dialog`}
      aria-labelledby={`${id}-heading`}
      className="sched-create-dialog fixed inset-0 m-auto h-fit max-h-[calc(100dvh-32px)] w-[min(520px,calc(100vw-32px))] max-w-none overflow-y-auto overscroll-contain rounded-[18px] border-0 bg-card p-5 text-card-foreground shadow-[0_0_0_1px_rgb(0_0_0/0.06),0_2px_6px_-2px_rgb(0_0_0/0.08),0_24px_56px_-12px_rgb(0_0_0/0.28)] outline-none backdrop:bg-black/25 dark:shadow-[0_0_0_1px_rgb(255_255_255/0.08),0_24px_56px_-12px_rgb(0_0_0/0.8)] dark:backdrop:bg-black/55"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        // a click on the ::backdrop lands on the dialog element itself
        if (e.target === ref.current) onClose();
      }}
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1 pr-10">
          <h2 id={`${id}-heading`} className="text-[17px] leading-6 font-semibold tracking-tight text-foreground">
            {title}
          </h2>
          {description ? <p className="text-[13px] leading-5 text-muted-foreground">{description}</p> : null}
        </div>
        {typeof note === "string" ? note ? <div role="alert" className={ALERT_SURFACE}>{note}</div> : null : note}
        {children}
      </div>
      <button
        type="button"
        aria-label="Close"
        onClick={onClose}
        className="absolute top-3 right-3 grid size-8 cursor-pointer place-items-center rounded-[9px] text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-5"
      >
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
          <path d="M5 5l10 10M15 5L5 15" />
        </svg>
      </button>
    </dialog>
  );
}

/** Right-aligned answers at the foot of a create dialog: Cancel + the primary action. */
export function DialogActions({ children }: { children: ReactNode }) {
  return <div className="mt-1 flex items-center justify-end gap-2">{children}</div>;
}

export default CreateDialog;
