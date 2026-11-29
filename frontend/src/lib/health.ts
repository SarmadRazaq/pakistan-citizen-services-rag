export type ServiceState = "checking" | "working" | "problems";

export type Component = { name: string; ok: boolean; required?: boolean; detail?: string | null };

/**
 * What a citizen sees: only required components count. An optional one (a local model, a
 * reranker that is still warming up) can be down without the helpdesk being broken.
 */
export function serviceState(h: { status: string; components?: Component[] } | null): ServiceState {
  if (!h) return "checking";
  const comps = h.components ?? [];
  if (h.status === "unreachable") return "problems";
  const required = comps.filter((c) => c.required !== false);
  if (required.length === 0) return h.status === "unavailable" ? "problems" : "working";
  return required.every((c) => c.ok) ? "working" : "problems";
}

export const SERVICE_LABEL: Record<ServiceState, string> = {
  checking: "Service status: checking",
  working: "Service status: working",
  problems: "Service status: having problems",
};

/** Full per-component detail for the tooltip (kept for admins and anyone who hovers). */
export function componentDetail(components: Component[] | undefined): string {
  return (components ?? [])
    .map((c) => `${c.name}: ${c.ok ? "ok" : "down"}${c.required === false ? " (optional)" : ""}${c.detail ? `, ${c.detail}` : ""}`)
    .join("\n");
}
