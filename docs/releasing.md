# Releasing

Teseo runs in three environments. You work in dev, a merge to `main` ships beta, and running **Promote to prod** ships prod.

| | Dev | Beta | Prod |
| --- | --- | --- | --- |
| Backend | Local Docker stack (`npm run backend:start`) | Supabase `teseo-beta` + PowerSync instance 2 | Supabase `teseo` + PowerSync instance 1 |
| Android app | `dev.stevenyepes.teseo.dev`, "Teseo Dev" (dev client) | `dev.stevenyepes.teseo.beta`, "Teseo Beta" | `dev.stevenyepes.teseo`, "Teseo" |
| Web | `localhost:8081` | `https://<beta-web-host>` | `https://<prod-web-host>` |
| Ships when | You save a file | CI passes on a push to `main` | You run **Promote to prod** |
| Hosted smoke test | n/a | Daily | After each prod release |

The web sites run on a private, self-hosted cluster. The Android apps sync through the cloud from anywhere.

## How a change ships

1. **Dev.** Branch, `npm run backend:start`, then `npm run web` or the dev client (`npx expo run:android` in `apps/app` builds Teseo Dev). Schema changes need a migration and a passing `npm run test:e2e`.
2. **PR.** CI runs typecheck, lint, tests, the web build, the CLI checks and E2E against the local stack.
3. **Beta.** After CI passes on `main`, **Release beta** (`release-beta.yml`) does the following against the beta backend:
   - applies the migrations (`supabase db push`) and deploys `powersync/sync-config.yaml`,
   - pushes `ghcr.io/stevenyepes/teseo-web:beta-<timestamp>-<sha>`, which Flux rolls out to `teseo-beta` within about 5 minutes,
   - publishes the pre-release `beta-<n>` with `teseo-beta-<version>.apk`, which Obtainium offers on the phone.
4. **Try it** on the phone and the beta site.
5. **Prod.** Open **Actions → Promote to prod → Run workflow** on `main`. It infers the version from the conventional commits since the last `vX.Y.Z`: `feat` gives a minor bump, `fix` gives a patch, and `!` or `BREAKING CHANGE` gives a major. Override it with the **bump** input if needed. It then does the same steps against prod, tags `vX.Y.Z`, publishes the release with `teseo-<version>.apk`, and runs the hosted smoke test. Flux rolls `teseo` to the new `X.Y.Z` image.

Both environments deploy only from `main`. The `prod` environment has you as a required reviewer, so a Promote run waits on **Review deployments** until you approve it.

Migrations must stay backward compatible for one release. The prod app on the phone keeps running the old version until you install the update, so add a column before you use it, and drop one only a release after nothing reads it.

## One-time setup

Secrets never go in the repo or in chat. `gh secret set NAME` prompts for the value, so it never lands in your shell history.

### 1. Beta backend

Follow [hosting.md](hosting.md) steps 1 to 4 again, with these changes:

- The Supabase project is named `teseo-beta`. Save its database password in your password manager.
- In PowerSync, add a second instance (the free plan allows two) and connect it to `teseo-beta`.
- In Supabase **Authentication → URL Configuration**, set the Site URL to `https://<beta-web-host>`. Add it and `http://localhost:8081` to **Redirect URLs**.
- In **Authentication → Users**, create your own account and the E2E test user. The test user needs the **same email and password as in prod**, because the smoke test uses one pair of secrets for both. Then turn off sign-ups.

In the prod project, set the Site URL to `https://<prod-web-host>` and add it to **Redirect URLs**.

### 2. GitHub variables (public values)

The `PROD_*` variables are already set from the old `TESEO_E2E_*` ones. After this lands on `main`, delete `TESEO_E2E_SUPABASE_URL`, `TESEO_E2E_ANON_KEY` and `TESEO_E2E_POWERSYNC_URL`. Set the beta variables:

```bash
gh variable set BETA_SUPABASE_URL --body https://<beta-ref>.supabase.co
gh variable set BETA_SUPABASE_ANON_KEY --body sb_publishable_...
gh variable set BETA_POWERSYNC_URL --body https://<beta-instance-id>.powersync.journeyapps.com
gh variable set BETA_SUPABASE_PROJECT_REF --body <beta-ref>
gh variable set BETA_POWERSYNC_INSTANCE_ID --body <beta-instance-id>
```

### 3. GitHub secrets

The release secrets live in the `beta` and `prod` environments, so only a job that runs in that environment, from `main`, can read them. Set each of these three in both environments:

```bash
gh secret set SUPABASE_DB_PASSWORD --env beta    # that project's database password
gh secret set SUPABASE_ACCESS_TOKEN --env beta   # supabase.com → Account → Access Tokens
gh secret set PS_ADMIN_TOKEN --env beta          # dashboard.powersync.com → Account → Personal access tokens
```

Then repeat with `--env prod`. You can use one Supabase token and one PowerSync token for both.

These stay repository secrets:

- `TESEO_E2E_EMAIL` and `TESEO_E2E_PASSWORD`, used by the hosted smoke test.
- The four `ANDROID_*` signing secrets from step 4. The android job runs outside an environment.

GitHub never shows a secret's value again. To replace a token, create a new one, set it as above, check that the next **Release beta** run passes, then revoke the old one.

### 4. Android signing key

Create the key once on your machine. Keep the file and both passwords in your password manager. If you lose them, every phone has to uninstall and reinstall the app.

```bash
keytool -genkeypair -v -storetype PKCS12 -keystore teseo-upload.jks -alias teseo \
  -keyalg RSA -keysize 4096 -validity 10000          # JDK 17: /usr/lib/jvm/java-17-openjdk/bin/keytool
base64 -w0 teseo-upload.jks | gh secret set ANDROID_KEYSTORE_BASE64
gh secret set ANDROID_KEYSTORE_PASSWORD
gh secret set ANDROID_KEY_ALIAS --body teseo
gh secret set ANDROID_KEY_PASSWORD   # with PKCS12, the same as the keystore password
```

Then move `teseo-upload.jks` into your password manager and delete the copy on disk.

### 5. Web image

After the first **Release beta** run, open the `teseo-web` package on GitHub (**Profile → Packages → teseo-web → Package settings**) and change its visibility to **Public**. It holds only the static bundle and the public keys. The cluster then pulls it without credentials.

### 6. The cluster

A separate GitOps repository deploys `teseo` and `teseo-beta` with Flux image automation, which picks up new image tags. Any host that can run a container on port 8080 works the same way.

### 7. The phone

1. Install [Obtainium](https://github.com/ImranR98/Obtainium) (from its GitHub releases or F-Droid).
2. Optional: if the repo is private, create a fine-grained GitHub token with read-only **Contents** access to it and paste it in Obtainium **Settings → GitHub**.
3. Add the app twice, both times with source `https://github.com/stevenyepes/teseo`:
   - **Teseo Beta:** turn on **Include prereleases** and set **Filter APKs by regular expression** to `teseo-beta-`.
   - **Teseo:** leave prereleases off and set **Filter APKs by regular expression** to `^teseo-\d`.
4. Allow Obtainium to install apps when Android asks.

## Troubleshooting

- **Release beta did not run after a merge.** It runs only after CI succeeds on a push to `main`. Run it by hand from Actions if needed.
- **`supabase db push` asks for a password or fails to link.** `SUPABASE_DB_PASSWORD` is missing from that environment, or `SUPABASE_ACCESS_TOKEN` has expired.
- **PowerSync deploy fails.** Check `PS_ADMIN_TOKEN` and `<ENV>_POWERSYNC_INSTANCE_ID`. The step runs a `--dry-run` first, and its log names the instance.
- **The phone refuses an update ("package conflicts").** The APK was signed with a different key. That happens when a local debug-signed release build was installed with the same id. Uninstall the app and install again.
- **Teseo Dev shows up as a new app.** Local builds now use the `.dev` id. Uninstall the old dev build that used `dev.stevenyepes.teseo`.
