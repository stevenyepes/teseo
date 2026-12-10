import { useEffect, useState } from 'react';

/** Current time in ms, refreshed every `intervalMs`, for "4 min ago" labels and stable query params. */
export function useNow(intervalMs = 60_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}
