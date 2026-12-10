import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { spacing, type, useColors } from '@/theme';

import { HeaderBand } from './header-band';

type Props = { title: string; subtitle: string; body: string };

/** A screen that exists in the shell but has no content yet (Today, Week until T3.4 and T3.6). */
export function PlaceholderScreen({ title, subtitle, body }: Props) {
  const colors = useColors();
  return (
    <ScrollView style={{ backgroundColor: colors.paper }}>
      <HeaderBand title={title} subtitle={subtitle} />
      <View style={styles.body}>
        <Text style={[type.section, { color: colors.ink2 }]}>COMING SOON</Text>
        <Text style={[type.body, styles.text, { color: colors.ink2 }]}>{body}</Text>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { padding: spacing.md, gap: spacing.sm },
  text: { maxWidth: 560 },
});
