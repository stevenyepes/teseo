import type { ConfigContext, ExpoConfig } from 'expo/config';

// One app, three installs: dev, beta and prod each get their own application id, name and
// URL scheme, so they sit side by side on one phone. APP_VARIANT is set by the release
// workflows; local builds (`npx expo run:android`) default to development.
type Variant = 'development' | 'beta' | 'production';

const VARIANTS: Record<Variant, { idSuffix: string; name: string; scheme: string }> = {
  development: { idSuffix: '.dev', name: 'Teseo Dev', scheme: 'teseo-dev' },
  beta: { idSuffix: '.beta', name: 'Teseo Beta', scheme: 'teseo-beta' },
  production: { idSuffix: '', name: 'Teseo', scheme: 'teseo' },
};

function variant(): Variant {
  const value = process.env.APP_VARIANT ?? 'development';
  if (value in VARIANTS) return value as Variant;
  throw new Error(`APP_VARIANT must be one of ${Object.keys(VARIANTS).join(', ')}, got "${value}"`);
}

export default ({ config }: ConfigContext): ExpoConfig => {
  const v = variant();
  const { idSuffix, name, scheme } = VARIANTS[v];
  const id = `dev.stevenyepes.teseo${idSuffix}`;
  // CI passes the release version (from the git tag) and a build number that only grows.
  const version = process.env.APP_VERSION ?? config.version ?? '1.0.0';
  const versionCode = Number(process.env.ANDROID_VERSION_CODE ?? 1);

  return {
    ...config,
    name,
    slug: config.slug ?? 'teseo',
    scheme,
    version,
    ios: { ...config.ios, bundleIdentifier: id },
    android: { ...config.android, package: id, versionCode },
    extra: { ...config.extra, appVariant: v },
  };
};
