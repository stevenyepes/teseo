// Public config, read from EXPO_PUBLIC_* variables (see .env.example).
export const env = {
  supabaseUrl: process.env.EXPO_PUBLIC_SUPABASE_URL ?? '',
  supabaseAnonKey: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '',
  powersyncUrl: process.env.EXPO_PUBLIC_POWERSYNC_URL ?? '',
};

export const isBackendConfigured = Boolean(
  env.supabaseUrl && env.supabaseAnonKey && env.powersyncUrl,
);
