import { TabList, Tabs, TabSlot, TabTrigger } from 'expo-router/ui';
import { StyleSheet, useWindowDimensions } from 'react-native';

import { AgentsProvider } from '@/features/agents/provider';
import { BottomNav, NewIdeaFab } from '@/features/shell/bottom-nav';
import { FabScrollProvider } from '@/features/shell/fab-scroll';
import { NAV_ITEMS, RAIL_BREAKPOINT } from '@/features/shell/nav';
import { SideRail } from '@/features/shell/side-rail';
import { useColors } from '@/theme';

/**
 * The Course map frame (DESIGN.md Navigation): a bottom navigation bar and
 * New idea FAB on compact screens, a side rail on wide ones.
 */
export default function ShellLayout() {
  const colors = useColors();
  const wide = useWindowDimensions().width >= RAIL_BREAKPOINT;

  return (
    <AgentsProvider>
    <FabScrollProvider>
      <Tabs
        style={[
          styles.root,
          { flexDirection: wide ? 'row' : 'column', backgroundColor: colors.paper },
        ]}>
        {wide ? <SideRail /> : null}
        <TabSlot style={styles.slot} />
        {/* Declares the routes; the visible controls are the bar and rail. */}
        <TabList style={styles.hidden}>
          {NAV_ITEMS.map((item) => (
            <TabTrigger key={item.name} name={item.name} href={item.href} />
          ))}
        </TabList>
        {wide ? null : <BottomNav />}
        {wide ? null : <NewIdeaFab />}
      </Tabs>
    </FabScrollProvider>
    </AgentsProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  slot: { flex: 1 },
  hidden: { display: 'none' },
});
