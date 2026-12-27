/**
 * Provenance: origin=own-work, license=MIT
 * Adapted from keyframery.com (MIT): registry/components/keyframery/button.tsx
 */
"use client";
import type { ReactNode } from "react";
import { Button as ButtonPart } from "@ui-sdk/react/button";

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

type ButtonVariant = "default" | "primary" | "ghost" | "destructive";
type ButtonSize = "sm" | "md" | "lg" | "icon" | "icon-sm" | "icon-lg";

export interface ButtonProps {
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
  disabled?: boolean;
  type?: "button" | "submit" | "reset";
  onClick?: (event: unknown, details: unknown) => unknown;
  children?: ReactNode;
  [key: string]: unknown;
}

const VARIANTS: Record<ButtonVariant, string> = {
  default: "border border-border bg-background text-foreground shadow-sm hover:bg-accent hover:text-accent-foreground",
  primary: "border border-primary bg-primary text-primary-foreground shadow-sm hover:bg-primary/90",
  ghost: "bg-transparent text-foreground hover:bg-accent hover:text-accent-foreground",
  destructive: "border border-border bg-background text-destructive shadow-sm hover:bg-destructive/10",
};

const SIZES: Record<ButtonSize, string> = {
  sm: "h-7 gap-1.5 rounded-[8px] px-2.5 text-xs [&_svg]:size-3.5",
  md: "h-8 gap-1.5 rounded-[9px] px-3 text-[13px] [&_svg]:size-4",
  lg: "h-9 gap-2 rounded-[10px] px-4 text-sm [&_svg]:size-4",
  "icon-sm": "size-7 rounded-[8px] [&_svg]:size-3.5",
  icon: "size-8 rounded-[9px] [&_svg]:size-4",
  "icon-lg": "size-9 rounded-[10px] [&_svg]:size-4",
};

export function Button({ variant = "default", size = "md", className, children, ...rest }: ButtonProps) {
  return (
    <ButtonPart
      data-variant={variant}
      data-size={size}
      {...(rest as any)}
      className={cx(
        "sched-button inline-flex shrink-0 cursor-pointer items-center justify-center leading-none font-medium whitespace-nowrap outline-none select-none",
        "transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        "disabled:pointer-events-none disabled:opacity-50 data-pending:cursor-progress",
        "[&_svg]:pointer-events-none [&_svg]:shrink-0",
        VARIANTS[variant],
        SIZES[size],
        className,
      )}
    >
      {children}
    </ButtonPart>
  );
}

export function ButtonIcon({ className, children }: { className?: string; children?: ReactNode }) {
  return (
    <span data-slot="button-icon" aria-hidden="true" className={cx("inline-grid shrink-0 place-items-center", className)}>
      {children}
    </span>
  );
}

export default Button;
