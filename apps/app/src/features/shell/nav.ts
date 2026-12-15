import type { AndroidSymbol } from 'expo-symbols';

/** The five destinations, in order. `name` matches the route file in `src/app/(tabs)/`. */
export const NAV_ITEMS = [
  { name: 'index', href: '/', label: 'Board', icon: 'view_kanban' },
  { name: 'agents', href: '/agents', label: 'Agents', icon: 'smart_toy' },
  { name: 'today', href: '/today', label: 'Today', icon: 'route' },
  { name: 'week', href: '/week', label: 'Week', icon: 'calendar_view_week' },
  { name: 'insights', href: '/insights', label: 'Insights', icon: 'insights' },
] as const satisfies readonly { name: string; href: string; label: string; icon: AndroidSymbol }[];

/** Window width from which the side rail replaces the bottom navigation (Material "medium" and up). */
export const RAIL_BREAKPOINT = 768;
