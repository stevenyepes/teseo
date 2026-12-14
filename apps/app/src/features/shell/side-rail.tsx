import { useQuery } from '@powersync/react';
import { Link, useGlobalSearchParams, usePathname } from 'expo-router';
import { TabTrigger, type TabTriggerSlotProps } from 'expo-router/ui';
import type { AndroidSymbol } from 'expo-symbols';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import type { Project } from '@/db/schema';
import { PROJECTS_SQL } from '@/features/board/queries';
import { useNeedsYouCount } from '@/features/agents/provider';
import { radius, spacing, type, useColors } from '@/theme';

import { useOpenCapture } from './capture';
import { Badge } from './badge';
import { Icon } from './icon';
import { NAV_ITEMS } from './nav';

export const SIDE_RAIL_WIDTH = 248;

/** Wide widths (web, tablets): New idea, the four destinations, then the projects. */
export function SideRail() {
  const colors = useColors();
  const openCapture = useOpenCapture();
  const pathname = usePathname();
  const { project } = useGlobalSearchParams<{ project?: string }>();
  const { data: projects } = useQuery<Project>(PROJECTS_SQL);
  const needsYou = useNeedsYouCount();
  // Mirrors the board: with no project chosen it shows the most recent one.
  const boardProject = project ?? projects.at(-1)?.id;

  return (
    <View
      style={[styles.rail, { backgroundColor: colors.surface2, borderRightColor: colors.line }]}>
      <Text style={[type.title, styles.brand, { color: colors.ink }]}>Teseo</Text>

      <Pressable
        onPress={openCapture}
        accessibilityRole="button"
        style={({ pressed }) => [
          styles.newIdea,
          { backgroundColor: colors.course, opacity: pressed ? 0.88 : 1 },
        ]}>
        <Icon name="add" color={colors.onCourse} />
        <Text style={[type.label, { color: colors.onCourse }]}>New idea</Text>
      </Pressable>

      <View accessibilityRole="tablist" style={styles.group}>
        {NAV_ITEMS.map((item) => (
          <TabTrigger key={item.name} name={item.name} asChild>
            <RailItem label={item.label} icon={item.icon} badge={item.name === 'agents' ? needsYou : 0} />
          </TabTrigger>
        ))}
      </View>

      <Text style={[type.section, styles.sectionLabel, { color: colors.ink2 }]}>PROJECTS</Text>
      <ScrollView contentContainerStyle={styles.group}>
        {projects.length === 0 ? (
          <Text style={[type.caption, styles.empty, { color: colors.ink3 }]}>
            No projects yet. Add one on the Board.
          </Text>
        ) : (
          projects.map((p) => {
            const selected = pathname === '/' && p.id === boardProject;
            return (
              <Link key={p.id} href={{ pathname: '/', params: { project: p.id } }} asChild>
                <Pressable
                  accessibilityState={{ selected }}
                  // Link's slot merges style objects, so pass a flat one.
                  style={StyleSheet.flatten([
                    styles.item,
                    selected && { backgroundColor: colors.courseTint },
                  ])}>
                  <Icon name="folder" size={20} color={colors.ink2} />
                  <Text
                    numberOfLines={1}
                    style={[type.label, styles.itemLabel, { color: colors.ink }]}>
                    {p.name}
                  </Text>
                </Pressable>
              </Link>
            );
          })
        )}
      </ScrollView>
    </View>
  );
}

type RailItemProps = Omit<TabTriggerSlotProps, 'ref'> & { label: string; icon: AndroidSymbol; badge: number };

function RailItem({ label, icon, badge, isFocused, ...props }: RailItemProps) {
  const colors = useColors();
  return (
    <Pressable
      {...props}
      accessibilityRole="tab"
      accessibilityState={{ selected: isFocused }}
      accessibilityLabel={badge ? `${label}, ${badge} need${badge === 1 ? 's' : ''} you` : undefined}
      style={[styles.item, isFocused && { backgroundColor: colors.courseTint }]}>
      <Icon name={icon} color={isFocused ? colors.ink : colors.ink2} />
      <Text style={[type.label, styles.itemLabel, { color: isFocused ? colors.ink : colors.ink2 }]}>{label}</Text>
      {badge ? <Badge count={badge} /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  rail: {
    width: SIDE_RAIL_WIDTH,
    paddingHorizontal: spacing.smd,
    paddingVertical: spacing.lg,
    gap: spacing.md,
    borderRightWidth: StyleSheet.hairlineWidth,
  },
  brand: { paddingHorizontal: spacing.smd },
  newIdea: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.smd,
    height: 56,
    paddingHorizontal: spacing.md,
    borderRadius: radius.lg,
    alignSelf: 'flex-start',
  },
  group: { gap: spacing.xs },
  sectionLabel: { paddingHorizontal: spacing.smd, marginTop: spacing.sm },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.smd,
    height: 48,
    paddingHorizontal: spacing.smd,
    borderRadius: radius.full,
  },
  itemLabel: { flex: 1 },
  empty: { paddingHorizontal: spacing.smd },
});
