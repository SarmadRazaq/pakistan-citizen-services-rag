// A small, safe Markdown subset for answers: paragraphs, headings, bullet and numbered lists
// (one nested level), GFM tables, blockquotes, fenced code, bold, italic, inline code and links.
// It produces a plain AST that React renders as elements, so no HTML string is ever injected.
// Links keep only http(s) and mailto targets; everything else renders as text.

export type Inline =
  | { t: "text"; text: string }
  | { t: "b" | "i"; children: Inline[] }
  | { t: "code"; text: string }
  | { t: "a"; href: string; children: Inline[] }
  | { t: "br" };

export type Block =
  | { t: "p"; inline: Inline[] }
  | { t: "h"; level: 2 | 3 | 4; inline: Inline[] }
  | { t: "list"; ordered: boolean; start: number; items: Array<{ inline: Inline[]; sub: Block | null }> }
  | { t: "quote"; blocks: Block[] }
  | { t: "code"; lang: string; text: string }
  | { t: "table"; head: Inline[][]; align: Array<"left" | "center" | "right" | null>; rows: Inline[][][] }
  | { t: "hr" };

export function safeHref(raw: string): string | null {
  const href = raw.trim();
  return /^(https?:\/\/|mailto:)/i.test(href) ? href : null;
}

// ------------------------------------------------------------------ inline

export function parseInline(src: string): Inline[] {
  const out: Inline[] = [];
  let text = "";
  const flush = () => {
    if (text) out.push({ t: "text", text });
    text = "";
  };
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\\" && i + 1 < src.length && /[\\`*[\]()#>_|-]/.test(src[i + 1])) {
      text += src[i + 1];
      i += 2;
      continue;
    }
    if (ch === "`") {
      const end = src.indexOf("`", i + 1);
      if (end > i + 1) {
        flush();
        out.push({ t: "code", text: src.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }
    if (ch === "*" && src[i + 1] === "*") {
      const end = src.indexOf("**", i + 2);
      if (end > i + 2 && !/^\s/.test(src[i + 2])) {
        flush();
        out.push({ t: "b", children: parseInline(src.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }
    if (ch === "*" && src[i + 1] !== "*" && src[i + 1] !== undefined && !/\s/.test(src[i + 1])) {
      let end = i + 1;
      for (;;) {
        end = src.indexOf("*", end);
        if (end < 0 || src[end + 1] !== "*") break;
        end += 2;
      }
      if (end > i + 1 && !/\s/.test(src[end - 1])) {
        flush();
        out.push({ t: "i", children: parseInline(src.slice(i + 1, end)) });
        i = end + 1;
        continue;
      }
    }
    if (ch === "[") {
      const close = src.indexOf("](", i + 1);
      if (close > i) {
        const end = src.indexOf(")", close + 2);
        if (end > close) {
          const href = safeHref(src.slice(close + 2, end));
          const label = src.slice(i + 1, close);
          // "[S1]" style citation markers have no "(...)" after them, so they never get here.
          if (href && label) {
            flush();
            out.push({ t: "a", href, children: parseInline(label) });
            i = end + 1;
            continue;
          }
        }
      }
    }
    if (ch === "\n") {
      flush();
      out.push({ t: "br" });
      i++;
      continue;
    }
    text += ch;
    i++;
  }
  flush();
  return out;
}

// ------------------------------------------------------------------ blocks

const FENCE = /^\s*```\s*([\w+-]*)\s*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const HR = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const BULLET = /^(\s*)[-*+]\s+(.*)$/;
const ORDERED = /^(\s*)(\d{1,9})[.)]\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, "|").trim());
}

function isBlockStart(line: string): boolean {
  return FENCE.test(line) || HEADING.test(line) || HR.test(line) || BULLET.test(line) || ORDERED.test(line) || QUOTE.test(line);
}

export function parseMarkdown(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  return parseBlocks(lines);
}

function parseBlocks(lines: string[]): Block[] {
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === "") {
      i++;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !FENCE.test(lines[i])) body.push(lines[i++]);
      i++; // closing fence (or end of a still-streaming block)
      blocks.push({ t: "code", lang: fence[1], text: body.join("\n") });
      continue;
    }

    const h = HEADING.exec(line);
    if (h) {
      // Answers sit under the page's own h1, so # and ## both render as a small section heading.
      const level = Math.min(4, Math.max(2, h[1].length + 1)) as 2 | 3 | 4;
      blocks.push({ t: "h", level, inline: parseInline(h[2]) });
      i++;
      continue;
    }

    if (HR.test(line)) {
      blocks.push({ t: "hr" });
      i++;
      continue;
    }

    if (QUOTE.test(line)) {
      const inner: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i])) inner.push(QUOTE.exec(lines[i++])![1]);
      blocks.push({ t: "quote", blocks: parseBlocks(inner) });
      continue;
    }

    if (line.includes("|") && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes("-")) {
      const head = splitRow(line);
      const align = splitRow(lines[i + 1]).map((c) =>
        c.startsWith(":") && c.endsWith(":") ? ("center" as const) : c.endsWith(":") ? ("right" as const) : c.startsWith(":") ? ("left" as const) : null,
      );
      i += 2;
      const rows: Inline[][][] = [];
      while (i < lines.length && lines[i].trim() !== "" && lines[i].includes("|")) {
        const cells = splitRow(lines[i++]);
        rows.push(head.map((_, c) => parseInline(cells[c] ?? "")));
      }
      blocks.push({ t: "table", head: head.map((c) => parseInline(c)), align, rows });
      continue;
    }

    const bullet = BULLET.exec(line);
    const ordered = ORDERED.exec(line);
    if (bullet || ordered) {
      const isOrdered = !bullet;
      const baseIndent = (bullet ?? ordered)![1].length;
      const start = ordered ? Number(ordered[2]) : 1;
      const items: Array<{ inline: Inline[]; sub: Block | null }> = [];
      while (i < lines.length) {
        const b = BULLET.exec(lines[i]);
        const o = ORDERED.exec(lines[i]);
        const m = isOrdered ? o : b;
        if (!m || m[1].length > baseIndent + 1 || m[1].length < baseIndent) break;
        const itemLines = [isOrdered ? o![3] : b![2]];
        i++;
        const sub: string[] = [];
        while (i < lines.length) {
          const l = lines[i];
          if (l.trim() === "") break;
          const nb = BULLET.exec(l);
          const no = ORDERED.exec(l);
          const indent = (nb ?? no)?.[1].length;
          if ((nb || no) && indent !== undefined && indent > baseIndent + 1) sub.push(l.slice(Math.min(indent, baseIndent + 2)));
          else if ((nb || no) && indent !== undefined) break;
          else if (/^\s{2,}\S/.test(l) && sub.length === 0) itemLines.push(l.trim());
          else if (/^\s{2,}\S/.test(l)) sub.push(l.trim());
          else break;
          i++;
        }
        const subBlocks = sub.length ? parseBlocks(sub).find((x) => x.t === "list") ?? null : null;
        items.push({ inline: parseInline(itemLines.join("\n")), sub: subBlocks });
        // A single blank line between items of the same list does not end the list.
        if (i < lines.length && lines[i].trim() === "" && i + 1 < lines.length) {
          const next = isOrdered ? ORDERED.exec(lines[i + 1]) : BULLET.exec(lines[i + 1]);
          if (next && next[1].length === baseIndent) i++;
        }
      }
      blocks.push({ t: "list", ordered: isOrdered, start, items });
      continue;
    }

    const para: string[] = [line];
    i++;
    while (i < lines.length && lines[i].trim() !== "" && !isBlockStart(lines[i])) para.push(lines[i++]);
    blocks.push({ t: "p", inline: parseInline(para.map((l) => l.trim()).join("\n")) });
  }
  return blocks;
}

/** The answer as plain sentences, without markers or markup: what gets read aloud or copied as text. */
export function plainText(src: string): string {
  const inline = (nodes: Inline[]): string =>
    nodes.map((n) => (n.t === "text" || n.t === "code" ? n.text : n.t === "br" ? " " : inline(n.children))).join("");
  const block = (b: Block): string => {
    switch (b.t) {
      case "p":
      case "h":
        return inline(b.inline);
      case "list":
        return b.items.map((i) => inline(i.inline) + (i.sub ? ` ${block(i.sub)}` : "")).join(". ");
      case "quote":
        return b.blocks.map(block).join(" ");
      case "table":
        return [b.head, ...b.rows].map((r) => r.map(inline).join(", ")).join(". ");
      default:
        return "";
    }
  };
  return parseMarkdown(src)
    .map(block)
    .filter(Boolean)
    .join("\n\n")
    .replace(/\s*\[S\d+(?:\s*[,;]\s*S\d+)*\]/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}
