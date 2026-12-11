import { type ReactNode, useState } from 'react';
import { Platform, StyleSheet, Text, TextInput, type TextStyle, View } from 'react-native';

import { radius, spacing, type, useColors } from '@/theme';

export type FieldProps = {
  label: string;
  value: string;
  onChange: (text: string) => void;
  placeholder: string;
  multiline?: boolean;
  autoFocus?: boolean;
  onSubmit?: () => void;
  trailing?: ReactNode;
};

/** A labelled text input; the row border shows focus. */
export function Field({ label, value, onChange, placeholder, multiline, autoFocus, onSubmit, trailing }: FieldProps) {
  const colors = useColors();
  const [focused, setFocused] = useState(false);
  const prose = label === 'Title' || label === 'Why' || label === 'Name';
  return (
    <View style={styles.field}>
      <Text style={[type.caption, { color: focused ? colors.ink : colors.ink2 }]}>{label}</Text>
      <View
        style={[styles.inputRow, { borderColor: focused ? colors.ink2 : colors.line }]}>
        <TextInput
          style={[type.body, styles.input, { color: colors.ink }]}
          value={value}
          onChangeText={onChange}
          placeholder={placeholder}
          placeholderTextColor={colors.ink3}
          accessibilityLabel={label}
          multiline={multiline}
          autoFocus={autoFocus}
          autoCapitalize={prose ? 'sentences' : 'none'}
          autoCorrect={prose}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onSubmitEditing={onSubmit}
          submitBehavior={multiline ? 'newline' : 'blurAndSubmit'}
        />
        {trailing}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: spacing.xs },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: spacing.smd,
  },
  input: {
    flex: 1,
    paddingVertical: spacing.sm,
    // The row border shows focus on the web; RN types do not list outlineStyle 'none'.
    ...Platform.select({ web: { outlineStyle: 'none' } as unknown as TextStyle }),
  },
});
