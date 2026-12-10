import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useState } from 'react';

const KEY = 'teseo.capture.lastProject';

/**
 * The project last captured into, kept on this device only (localStorage on web).
 * `loaded` is false until storage answers, so the sheet does not flash another project.
 */
export function useLastProject() {
  const [state, setState] = useState<{ id: string | null; loaded: boolean }>({
    id: null,
    loaded: false,
  });

  useEffect(() => {
    let live = true;
    AsyncStorage.getItem(KEY)
      .catch(() => null)
      .then((id) => live && setState({ id, loaded: true }));
    return () => {
      live = false;
    };
  }, []);

  return state;
}

export function rememberProject(id: string) {
  // Best effort: losing this only costs one tap next time.
  return AsyncStorage.setItem(KEY, id).catch(() => {});
}
