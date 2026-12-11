/** FAB height (Material 3 extended FAB). */
export const FAB_HEIGHT = 56;
/** Gap between the FAB and the navigation bar. */
export const FAB_MARGIN = 16;
/**
 * Room below a tab screen's content, so the last row scrolls clear of the New idea FAB:
 * the FAB, its margin above the navigation bar, and a gap above it.
 */
export const FAB_CLEARANCE = FAB_HEIGHT + FAB_MARGIN + 24;

/** Scroll distance that counts as a deliberate move, so small jitters don't flicker the FAB. */
const THRESHOLD = 8;
/** Near the top or the end, the FAB is always shown: the content there already clears it. */
const EDGE = 24;

type Scroll = { y: number; lastY: number; viewport: number; content: number };

/** Hidden while scrolling down, shown again on scrolling up or at either end of the page. */
export function fabHiddenAfterScroll(
  hidden: boolean,
  { y, lastY, viewport, content }: Scroll,
): boolean {
  if (y <= EDGE) return false;
  if (y + viewport >= content - EDGE) return false;
  if (y - lastY > THRESHOLD) return true;
  if (lastY - y > THRESHOLD) return false;
  return hidden;
}
