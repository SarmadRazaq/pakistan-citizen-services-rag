"use client";

import { useEffect, useRef, useState } from "react";

import { MAX_QUESTION_CHARS } from "@/lib/config";
import { isArabicScript } from "@/lib/text";

import { CheckIcon, CopyIcon, PencilIcon } from "../Icons";
import { Button } from "../ui";
import { IconButton } from "./IconButton";

export function UserMessage({
  text,
  canEdit,
  onEdit,
}: {
  text: string;
  /** Only the last question, while nothing is streaming. */
  canEdit: boolean;
  onEdit: (text: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(text);
  const [copied, setCopied] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const urdu = isArabicScript(text);

  useEffect(() => {
    if (!editing) return;
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [editing]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [value, editing]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // clipboard blocked: nothing to do
    }
  };

  if (editing) {
    const blank = value.trim().length === 0 || value.length > MAX_QUESTION_CHARS;
    return (
      <div className="ms-auto w-full max-w-[85%] rounded-2xl border border-control bg-surface p-2">
        <label htmlFor="edit-question" className="sr-only">
          Edit your question
        </label>
        <textarea
          id="edit-question"
          ref={ref}
          dir="auto"
          lang={isArabicScript(value) ? "ur" : undefined}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && !blank) {
              e.preventDefault();
              setEditing(false);
              onEdit(value.trim());
            }
            if (e.key === "Escape") {
              e.stopPropagation();
              setEditing(false);
              setValue(text);
            }
          }}
          rows={2}
          className="block w-full resize-none bg-transparent px-2 py-1.5 text-fg outline-none"
        />
        <div className="mt-1 flex justify-end gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setEditing(false);
              setValue(text);
            }}
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={blank}
            onClick={() => {
              setEditing(false);
              onEdit(value.trim());
            }}
          >
            Send
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="group/user flex flex-col items-end gap-1">
      <p
        dir="auto"
        lang={urdu ? "ur" : undefined}
        className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl bg-surface-2 px-4 py-2.5"
      >
        {text}
      </p>
      <div className="flex gap-0.5 transition-opacity duration-200 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within/user:opacity-100 [@media(hover:hover)]:group-hover/user:opacity-100">
        <IconButton label={copied ? "Copied" : "Copy question"} onClick={() => void copy()}>
          {copied ? <CheckIcon size={18} /> : <CopyIcon size={18} />}
        </IconButton>
        {canEdit && (
          <IconButton
            label="Edit and resend"
            onClick={() => {
              setValue(text);
              setEditing(true);
            }}
          >
            <PencilIcon size={18} />
          </IconButton>
        )}
      </div>
    </div>
  );
}
