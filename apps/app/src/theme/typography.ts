import { Archivo_400Regular } from '@expo-google-fonts/archivo/400Regular';
import { Archivo_600SemiBold } from '@expo-google-fonts/archivo/600SemiBold';
import { ArchivoNarrow_600SemiBold } from '@expo-google-fonts/archivo-narrow/600SemiBold';
import { ArchivoNarrow_700Bold } from '@expo-google-fonts/archivo-narrow/700Bold';
import type { TextStyle } from 'react-native';

/** Font files loaded in the root layout with expo-font. Narrow is the condensed voice for numbers and titles. */
export const fontAssets = {
  Archivo_400Regular,
  Archivo_600SemiBold,
  ArchivoNarrow_600SemiBold,
  ArchivoNarrow_700Bold,
};

const tabular: TextStyle['fontVariant'] = ['tabular-nums'];

/** Named text roles. Colours are applied by components from useColors(). */
export const type = {
  display: { fontFamily: 'ArchivoNarrow_700Bold', fontSize: 56, lineHeight: 56, fontVariant: tabular },
  headline: { fontFamily: 'ArchivoNarrow_700Bold', fontSize: 28, lineHeight: 32 },
  title: { fontFamily: 'ArchivoNarrow_600SemiBold', fontSize: 20, lineHeight: 26 },
  body: { fontFamily: 'Archivo_400Regular', fontSize: 16, lineHeight: 22 },
  label: { fontFamily: 'Archivo_600SemiBold', fontSize: 14, lineHeight: 20 },
  section: { fontFamily: 'ArchivoNarrow_700Bold', fontSize: 13, lineHeight: 16, letterSpacing: 0.4 },
  caption: { fontFamily: 'Archivo_400Regular', fontSize: 12, lineHeight: 16 },
  number: { fontFamily: 'ArchivoNarrow_700Bold', fontSize: 22, lineHeight: 26, fontVariant: tabular },
} as const satisfies Record<string, TextStyle>;
