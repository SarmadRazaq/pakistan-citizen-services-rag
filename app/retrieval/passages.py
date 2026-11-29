"""The passage the cross-encoder reads (never the stored or displayed chunk text).

A Markdown table is mostly `|` and `---`, which `bge-reranker-v2-m3` scores badly even when the table
holds the answer. `rerank_passage` rebuilds a table chunk as its heading path plus one line per row,
"Header1: value; Header2: value", and keeps any prose before or after the table as it was.
"""

from __future__ import annotations

import re

from app.protocols import ChunkPayload

_SEPARATOR = re.compile(r"^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$")


def _cells(line: str) -> list[str]:
    inner = line.strip()
    inner = inner.removeprefix("|").removesuffix("|")
    return [c.strip() for c in inner.split("|")]


def _filled(cells: list[str]) -> int:
    return sum(1 for c in cells if c)


def linearise_table(lines: list[str]) -> list[str]:
    """One Markdown table (consecutive `|` lines) as `Header: value; ...` lines.

    Header = the first row; when that row is only a title spanning the table (at most one filled cell and the
    next data row has more), the next row is the header and the first is kept as a plain line. Empty cells are
    dropped; a value with no (or an empty) header is kept bare, so ragged requirement tables stay readable.
    """
    rows = [_cells(line) for line in lines if not _SEPARATOR.match(line.strip())]
    if not rows:
        return []
    out: list[str] = []
    header = rows[0]
    body = rows[1:]
    if body and _filled(header) <= 1 and _filled(body[0]) > _filled(header):
        title = " ".join(c for c in header if c)
        if title:
            out.append(title)
        header, body = body[0], body[1:]
    else:
        header = rows[0]
    if not body:  # a one-row table: nothing to pair with
        return [*out, "; ".join(c for c in header if c)] if _filled(header) else out
    out.append("; ".join(c for c in header if c))
    for row in body:
        parts = []
        for i, value in enumerate(row):
            if not value:
                continue
            label = header[i] if i < len(header) else ""
            parts.append(f"{label}: {value}" if label and label != value else value)
        if parts:
            out.append("; ".join(parts))
    return out


def linearise_tables(text: str) -> str:
    """Replace every Markdown table block in `text` with its linearised rows; other lines are unchanged."""
    out: list[str] = []
    block: list[str] = []

    def flush() -> None:
        if block:
            out.extend(linearise_table(block))
            block.clear()

    for line in text.splitlines():
        if line.lstrip().startswith("|"):
            block.append(line)
        else:
            flush()
            out.append(line)
    flush()
    return "\n".join(out)


def table_passage(payload: ChunkPayload) -> str:
    """A table chunk as its heading path plus one `Header: value; ...` line per row, uncut."""
    body = linearise_tables(payload.text)
    heading = " > ".join(p for p in payload.section_path if p)
    return f"{heading}\n{body}" if heading else body


def rerank_passage(payload: ChunkPayload, *, table_aware: bool = True, max_chars: int = 3000) -> str:
    """What the reranker scores for this chunk. Non-table chunks are passed through unchanged."""
    if not (table_aware and payload.is_table):
        return payload.text
    return table_passage(payload)[:max_chars]
