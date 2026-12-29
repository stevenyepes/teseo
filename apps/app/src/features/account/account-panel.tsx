import { useStatus } from '@powersync/react';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { db } from '@/db/database';
import { isBackendConfigured } from '@/lib/env';
import { supabase } from '@/lib/supabase';
import { radius, spacing, type, useColors } from '@/theme';

import { SyncNotice } from '@/features/sync/sync-notice';

import { useSession } from './use-session';

/** Sign-in and sync status. Hidden detail when no backend is configured. */
export function AccountPanel() {
  const colors = useColors();
  const session = useSession();

  if (!isBackendConfigured) {
    return (
      <Text style={[type.caption, { color: colors.ink2 }]}>
        Offline only. Add apps/app/.env.local to enable sync.
      </Text>
    );
  }
  if (!session) return <SignInForm />;
  return (
    <View style={styles.form}>
      <SyncStatus email={session.user.email ?? 'signed in'} />
      <SyncNotice />
    </View>
  );
}

function SyncStatus({ email }: { email: string }) {
  const colors = useColors();
  const status = useStatus();
  const state = status.connected ? 'Synced' : status.connecting ? 'Connecting…' : 'Offline';

  return (
    <View style={styles.row}>
      <Text testID="sync-status" style={[type.caption, { color: colors.ink2 }]}>
        {email} · {state}
      </Text>
      <Pressable
        onPress={async () => {
          await supabase.auth.signOut();
          // Remove this user's rows from the device.
          await db.disconnectAndClear();
        }}>
        <Text style={[type.label, { color: colors.course }]}>Sign out</Text>
      </Pressable>
    </View>
  );
}

function SignInForm() {
  const colors = useColors();
  const input = [styles.input, type.body, { borderColor: colors.line, color: colors.ink }];
  const button = [styles.button, { borderColor: colors.line }];
  const buttonText = [type.label, { color: colors.ink }];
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
        style={input}
        placeholderTextColor={colors.ink3}
        placeholder="Email"
        autoCapitalize="none"
        autoComplete="email"
        keyboardType="email-address"
        value={email}
        onChangeText={setEmail}
      />
      <TextInput
        style={input}
        placeholderTextColor={colors.ink3}
        placeholder="Password"
        secureTextEntry
        value={password}
        onChangeText={setPassword}
      />
      <View style={styles.row}>
        <Pressable style={button} onPress={() => submit('sign-in')}>
          <Text style={buttonText}>Sign in</Text>
        </Pressable>
        <Pressable style={button} onPress={() => submit('sign-up')}>
          <Text style={buttonText}>Create account</Text>
        </Pressable>
      </View>
      {error ? <Text style={[type.caption, { color: colors.danger }]}>{error}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  form: { gap: spacing.sm },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  input: { borderWidth: 1, borderRadius: radius.md, padding: spacing.smd },
  button: {
    paddingHorizontal: spacing.smd,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 1,
  },
});
