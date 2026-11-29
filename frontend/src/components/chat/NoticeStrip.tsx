// GO-9/10/11 notices and the private-upload processing notice. The emergency notice is rendered
// above the answer (see AnswerBubble); everything else goes in the strip under it.
import { NOTICE_LABEL } from "@/lib/labels";
import { isArabicScript } from "@/lib/text";
import type { Notice, NoticeCode } from "@/lib/types";

import { cx } from "../ui";

const RULE: Record<NoticeCode, string> = {
  emergency: "border-bad bg-bad/10",
  not_advice: "border-control bg-surface-2",
  referral: "border-control bg-surface-2",
  dated_information: "border-warn bg-warn/10",
  third_party_processing: "border-control bg-surface-2",
  language_fallback: "border-warn bg-warn/10",
  unsupported_language: "border-warn bg-warn/10",
};

const LABEL_TONE: Record<NoticeCode, string> = {
  emergency: "text-bad",
  not_advice: "text-fg",
  referral: "text-fg",
  dated_information: "text-warn",
  third_party_processing: "text-fg",
  language_fallback: "text-warn",
  unsupported_language: "text-warn",
};

export function NoticeItem({ notice }: { notice: Notice }) {
  const urdu = isArabicScript(notice.message);
  return (
    <li
      role={notice.code === "emergency" ? "alert" : undefined}
      className={cx("max-w-[68ch] border-s-[3px] px-3 py-2", RULE[notice.code])}
    >
      <p className={cx("font-bold", LABEL_TONE[notice.code])}>{NOTICE_LABEL[notice.code]}</p>
      <p dir="auto" lang={urdu ? "ur" : undefined} className="text-fg">
        {notice.message}
      </p>
      {notice.contact && (
        <p dir="auto" className="mt-0.5 text-fg">
          <span className="font-bold">Contact:</span> {notice.contact}
        </p>
      )}
      {notice.source_url && (
        <a
          href={notice.source_url}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-0.5 inline-block break-all text-accent underline underline-offset-4"
        >
          Check the official source<span className="sr-only"> (opens in a new tab)</span>
        </a>
      )}
    </li>
  );
}

export function NoticeStrip({ notices, label }: { notices: Notice[]; label: string }) {
  if (notices.length === 0) return null;
  return (
    <ul aria-label={label} className="flex flex-col gap-2">
      {notices.map((n, i) => (
        <NoticeItem key={`${n.code}-${i}`} notice={n} />
      ))}
    </ul>
  );
}
