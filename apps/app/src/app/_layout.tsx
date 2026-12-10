import { Stack } from 'expo-router';

import { DatabaseProvider } from '@/db/provider';

export default function RootLayout() {
  return (
    <DatabaseProvider>
      <Stack screenOptions={{ title: 'Teseo' }} />
    </DatabaseProvider>
  );
}
