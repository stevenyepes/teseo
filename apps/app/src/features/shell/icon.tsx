import { type AndroidSymbol, type SFSymbol, SymbolView } from 'expo-symbols';

/** Material Symbols name (Android, web) with its SF Symbols counterpart (iOS). */
const SF: Partial<Record<AndroidSymbol, SFSymbol>> = {
  view_kanban: 'rectangle.split.3x1',
  smart_toy: 'cpu',
  error: 'exclamationmark.circle',
  science: 'testtube.2',
  merge: 'arrow.triangle.merge',
  check_circle: 'checkmark.circle',
  radio_button_unchecked: 'circle',
  route: 'point.topleft.down.to.point.bottomright.curvepath',
  calendar_view_week: 'calendar',
  insights: 'chart.line.uptrend.xyaxis',
  add: 'plus',
  folder: 'folder',
  arrow_back: 'chevron.left',
  open_in_new: 'arrow.up.right.square',
  chevron_left: 'chevron.left',
  chevron_right: 'chevron.right',
  undo: 'arrow.uturn.backward',
  close: 'xmark',
  link: 'link',
  content_copy: 'doc.on.doc',
  check: 'checkmark',
};

type Props = { name: AndroidSymbol; color: string; size?: number };

export function Icon({ name, color, size = 24 }: Props) {
  return (
    <SymbolView
      name={{ android: name, web: name, ios: SF[name] }}
      tintColor={color}
      size={size}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    />
  );
}
