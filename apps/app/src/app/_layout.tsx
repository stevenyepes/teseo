import { useFonts } from 'expo-font';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';

import { DatabaseProvider } from '@/db/provider';
import { useAppPresence } from '@/features/presence/use-app-presence';
import { CaptureProvider } from '@/features/shell/capture';
import { fontAssets, useColors } from '@/theme';

SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const colors = useColors();
  const [fontsLoaded, fontError] = useFonts(fontAssets);
  const ready = fontsLoaded || fontError != null;

  useEffect(() => {
    if (ready) SplashScreen.hideAsync();
  }, [ready]);

  if (!ready) return null;

  return (
    <DatabaseProvider>
      <AppPresence />
      <CaptureProvider>
        <StatusBar style="auto" />
        <Stack
          screenOptions={{
            headerShown: false,
            title: 'Teseo',
            contentStyle: { backgroundColor: colors.paper },
          }}
        />
      </CaptureProvider>
    </DatabaseProvider>
  );
}

/** Inside the database provider, so presence writes go to an initialised database. */
function AppPresence() {
  useAppPresence();
  return null;
}
