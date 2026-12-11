/**
 * How a machine is named on screen. Today that is the hostname hooks send as
 * `agent_events.machine`, without a `.local` or domain suffix. One place to read it, so
 * friendly names from a machines table can replace it later.
 */
export function machineLabel(row: { machine?: string | null }): string | null {
  const host = row.machine?.trim();
  if (!host) return null;
  return host.replace(/\.local\.?$/i, '').split('.')[0] || host;
}

/** Distinct machine labels, sorted. */
export function machineLabels(rows: readonly { machine?: string | null }[]): string[] {
  const out = new Set<string>();
  for (const r of rows) {
    const label = machineLabel(r);
    if (label) out.add(label);
  }
  return [...out].sort();
}
