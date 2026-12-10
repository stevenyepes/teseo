import { useStatus } from '@powersync/react';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { db } from '@/db/database';
import { isBackendConfigured } from '@/lib/env';
import { supabase } from '@/lib/supabase';

import { useSession } from './use-session';

/** Sign-in and sync status. Hidden detail when no backend is configured. */
export function AccountPanel() {
  const session = useSession();

  if (!isBackendConfigured) {
    return <Text style={styles.muted}>Offline only. Add apps/app/.env.local to enable sync.</Text>;
  }
  return session ? <SyncStatus email={session.user.email ?? 'signed in'} /> : <SignInForm />;
}

function SyncStatus({ email }: { email: string }) {
  const status = useStatus();
  const state = status.connected ? 'Synced' : status.connecting ? 'Connecting…' : 'Offline';

  return (
    <View style={styles.row}>
      <Text testID="sync-status" style={styles.muted}>
        {email} · {state}
      </Text>
      <Pressable
        onPress={async () => {
          await supabase.auth.signOut();
          // Remove this user's rows from the device.
          await db.disconnectAndClear();
        }}>
        <Text style={styles.link}>Sign out</Text>
      </Pressable>
    </View>
  );
}

function SignInForm() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function submit(mode: 'sign-in' | 'sign-up') {
    setError(null);
    const { error: authError } =
      mode === 'sign-in'
        ? await supabase.auth.signInWithPassword({ email, password })
        : await supabase.auth.signUp({ email, password });
    if (authError) setError(authError.message);
  }

  return (
    <View style={styles.form}>
      <TextInput
        style={styles.input}
        placeholder="Email"
        autoCapitalize="none"
        autoComplete="email"
        keyboardType="email-address"
        value={email}
        onChangeText={setEmail}
      />
      <TextInput
        style={styles.input}
        placeholder="Password"
        secureTextEntry
        value={password}
        onChangeText={setPassword}
      />
      <View style={styles.row}>
        <Pressable style={styles.button} onPress={() => submit('sign-in')}>
          <Text>Sign in</Text>
        </Pressable>
        <Pressable style={styles.button} onPress={() => submit('sign-up')}>
          <Text>Create account</Text>
        </Pressable>
      </View>
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  form: { gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  input: { borderWidth: 1, borderColor: '#d0d7de', borderRadius: 8, padding: 10 },
  button: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: '#d0d7de' },
  muted: { opacity: 0.7 },
  link: { color: '#2563eb' },
  error: { color: '#dc2626' },
});
