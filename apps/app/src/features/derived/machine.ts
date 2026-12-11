/** What `machineLabel` reads: the machines table's name for the event's `machine_id`, and its hostname. */
export type MachineRef = { machine_name?: string | null; machine?: string | null };

/** Machine names by id, from `MACHINES_SQL`. */
export const MACHINES_SQL = `SELECT id, name FROM machines`;

/**
 * How a machine is named on screen: the name Steven gave it (`teseo machine <name>`, the
 * `machines` row of the event's `machine_id`), else the hostname hooks send as
 * `agent_events.machine`, without a `.local` or domain suffix.
 */
export function machineLabel(row: MachineRef): string | null {
  const name = row.machine_name?.trim();
  if (name) return name;
  const host = row.machine?.trim();
  if (!host) return null;
  return host.replace(/\.local\.?$/i, '').split('.')[0] || host;
}

/** Distinct machine labels, sorted. */
export function machineLabels(rows: readonly MachineRef[]): string[] {
  const out = new Set<string>();
  for (const r of rows) {
    const label = machineLabel(r);
    if (label) out.add(label);
  }
  return [...out].sort();
}
