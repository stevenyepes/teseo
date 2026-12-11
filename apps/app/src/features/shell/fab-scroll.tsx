import { useFocusEffect } from "expo-router";
import {
  createContext,
  type ReactNode,
  use,
  useCallback,
  useRef,
  useState,
} from "react";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";

import { fabHiddenAfterScroll } from "./fab-visibility";

type FabScroll = { hidden: boolean; setHidden: (hidden: boolean) => void };

const FabScrollContext = createContext<FabScroll>({
  hidden: false,
  setHidden: () => {},
});

/** Whether the New idea FAB is tucked away because the page is being scrolled down. */
export function useFabHidden() {
  return use(FabScrollContext).hidden;
}

/** Shares the FAB's scroll state between the tab screens and the shell. */
export function FabScrollProvider({ children }: { children: ReactNode }) {
  const [hidden, setHidden] = useState(false);
  return (
    <FabScrollContext value={{ hidden, setHidden }}>
      {children}
    </FabScrollContext>
  );
}

/**
 * Props for a tab screen's ScrollView: the FAB slides away while you scroll down, so it
 * never sits on the rows you are reading, and comes back when you scroll up, reach the
 * end, or return to the tab.
 */
export function useFabScroll() {
  const { hidden, setHidden } = use(FabScrollContext);
  const lastY = useRef(0);

  useFocusEffect(
    useCallback(() => {
      setHidden(false);
    }, [setHidden]),
  );

  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, layoutMeasurement, contentSize } = e.nativeEvent;
    const next = fabHiddenAfterScroll(hidden, {
      y: contentOffset.y,
      lastY: lastY.current,
      viewport: layoutMeasurement.height,
      content: contentSize.height,
    });
    lastY.current = contentOffset.y;
    if (next !== hidden) setHidden(next);
  };

  return { onScroll, scrollEventThrottle: 16 };
}
