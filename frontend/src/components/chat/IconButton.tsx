import type { ButtonHTMLAttributes, ReactNode } from "react";

import { cx } from "../ui";

/**
 * A square icon button. 44px on touch screens, 36px where a mouse is the pointer. The accessible
 * name is `label` (also the tooltip); `pressed` is for toggles such as thumbs up.
 */
export function IconButton({
  label,
  children,
  className,
  pressed,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & { label: string; children: ReactNode; pressed?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      {...rest}
      className={cx(
        "inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-surface-2 hover:text-fg disabled:cursor-not-allowed disabled:opacity-50 [@media(hover:hover)]:h-9 [@media(hover:hover)]:w-9",
        pressed && "text-fg",
        className,
      )}
    >
      {children}
    </button>
  );
}
