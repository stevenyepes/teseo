# On-device model spike (I.8)

Can a model on the Galaxy S25 Ultra word an insight card and propose a feature type, and what may it see? This is a research note: no app code and no new dependencies ship with it. Facts were checked on 2026-12-15 against npm, GitHub, the packages' published source and Google's docs (links in [Sources](#sources)). Nothing here was run on the phone; [Measured run](#measured-run) lists what Steven has to do.

The model would have two jobs, and only these:

1. **Word a card.** Code computes every number (I.2 to I.13). The model returns JSON with placeholders such as `{share}`; code checks the JSON, puts the numbers in, and uses a fixed template whenever anything is off.
2. **Propose a feature type** (`capability`, `defect`, `debt`) from the feature title and its agents' task labels. Steven corrects it (principle 1: the app infers, the person only corrects).

It never computes a number and never runs in the background.

## Short answer

- **The ML Kit Prompt API on the S25 Ultra exists.** Google lists the Galaxy S25 Ultra under Gemini Nano 4 for the Prompt API. `genai-prompt` is now `1.0.0` (GA). It needs AICore, API 26+, a locked bootloader and the app in the foreground. The window is about 4,000 tokens for input plus output. Each app has an inference quota whose size Google does not publish.
- **Several Expo libraries reach it.** expo-ai-kit, expo-local-llm and Callstack's `@react-native-ai/android` all call `com.google.mlkit:genai-prompt` (checked in their published `build.gradle` and Kotlin source). None of them gives constrained JSON on Android. ML Kit only constrains output to Kotlin classes compiled with KSP, so a library that takes a JSON schema at runtime has to fall back to "prompt, parse, validate, retry".
- **Teseo's schemas are fixed**: a card's wording and a three-value enum. That makes a small local Expo module with two compiled `@Generable` classes the only route to real constrained output on the phone, and it is less code than it sounds.
- **Web:** Chrome's built-in Prompt API (Chrome 148+, desktop only) takes a JSON Schema in `responseConstraint`. It has strict hardware requirements and is missing in Safari, Firefox, Chrome for Android and a Tauri webview. Everywhere else the web uses templates.
- **Templates come first.** The model is optional polish on top of templates that already work, and on its own it should not decide anything.

## Candidates

"Dev build" means the module has native code and does not run in Expo Go. Teseo already needs a development build for PowerSync, so this costs nothing new. Downloads are npm, last 30 days (2026-11-15 to 2026-12-14).

| Library | Backend on Android | Maintainer | Last release | Downloads / stars | License | Build needs | Expo SDK 58 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [expo-ai-kit](https://github.com/saidkaban/expo-ai-kit) | ML Kit `genai-prompt:1.0.0-beta2` + LiteRT-LM (downloadable Gemma) | One person (saidkaban, plus a second npm maintainer) | 0.19.0, 2026-11-09 (very frequent releases since 2026-05) | 18.2k / 98 | MIT | Dev build; config plugin, opt-in `["expo-ai-kit", { "llm": true }]`, which adds about 21 MB of LiteRT-LM native code and `minSdk 26` | Not stated. README says SDK 54+; its own example still builds against SDK 54 / RN 0.81 |
| [expo-local-llm](https://github.com/GijungKim/expo-local-llm) | ML Kit `genai-prompt:1.0.0-beta5`, `genai-schema:1.0.0-alpha2` (tools only) | One person (GijungKim) | 0.11.0, 2026-11-29 | 25.9k / 17 | MIT | Dev build; `expo-build-properties` for `minSdkVersion 26` and Kotlin 2.3 | Yes in CI: the example app targets SDK 58 / RN 0.88 and compiles on both platforms. README: "Gemini Nano inference has not yet been validated on eligible hardware" |
| [`@react-native-ai/android`](https://github.com/callstackincubator/ai) (Callstack) | ML Kit `genai-prompt:1.0.0-beta5`, schema, speech, embedding | Callstack (org repo, 1.5k stars across the monorepo) | 0.13.0, 2026-11-11 | 1.8k / 1.5k (monorepo) | MIT | Dev build; New Architecture; `minSdk 26` and **Kotlin 2.4+**; Vercel AI SDK v7 as a dependency | Built against RN 0.88. RN 0.88 defaults to Kotlin 2.2.0, so the app would have to raise Kotlin, which is untested here. README: JSON output "returns an `unsupported` warning" |
| [llama.rn](https://github.com/mybigday/llama.rn) | llama.cpp with any GGUF model you ship or download, OpenCL on Adreno GPUs | mybigday (org, main author jhen0409) | 0.13.0, 2026-12-11 | 250k / 1.1k | MIT | Dev build, config plugin, New Architecture; `expo-build-properties` for OpenCL | Not stated; New Arch is required and Teseo is on it. Real **grammar / JSON-schema constrained** output and embeddings. The model weights (hundreds of MB to GBs) are Teseo's to ship and update |
| [react-native-executorch](https://github.com/software-mansion/react-native-executorch) | ExecuTorch (Llama 3.2, Qwen, etc., downloaded) | Software Mansion | 1.0.0, 2026-12-07 | 87.7k / 1.8k | MIT | Dev build; peers on `react-native-worklets` 0.10 to 0.13 (Teseo has 0.13.0), `react-native-blob-util`, a background downloader | Plausible (RN >= 0.83). Also ships its own weights |
| [react-native-gemini-nano](https://github.com/gwxodn020/react-native-gemini-nano) | Old `aicore:0.0.1-exp02` experimental SDK | One person | 0.1.10, 2026-05 | 1k | MIT | Dev build | Uses the deprecated pre-ML-Kit AICore SDK. Rejected |
| expo-llm-mediapipe | MediaPipe LLM Inference | One person | 0.6.0, 2025-05 | 0.5k | MIT | Dev build | Stale. Rejected |
| **Local Expo module** (`apps/app/modules/`) | ML Kit `genai-prompt:1.0.0` + `genai-schema:1.0.0` + KSP `genai-schema-compiler` | Steven | n/a | n/a | n/a | Dev build; `minSdk 26` (Expo's floor is 24); KSP in the module's `build.gradle` | Uses the GA artifacts directly. Roughly 150 lines of Kotlin for two calls and a status check |

Findings that matter more than the table:

- **The "schema-constrained `generateObject`" claim for expo-ai-kit is not constrained decoding on Android.** Its `src/structured.ts` appends the JSON Schema to the system prompt, parses the reply and asks again with the errors, up to a repair limit. expo-local-llm says the same about itself plainly: native constrained mode is unsupported "because ML Kit only accepts compiled Kotlin types for constrained output". That is still usable with Teseo's template fallback, but it costs extra model round trips against the quota.
- **expo-ai-kit's `llm` option always pulls LiteRT-LM** (about 21 MB arm64) along with ML Kit, even if only Gemini Nano is used, and it pins an older ML Kit beta.
- **ML Kit structured output is marked Experimental** (`@OptIn(ExperimentalGenAiApi::class)`) even though `genai-prompt` itself is GA. It supports `String` with `enumValues`, numbers with min/max, booleans, lists and nested classes. That covers both jobs exactly.
- **llama.rn is the only path with constrained JSON on any Android phone.** It costs a model download that Teseo has to host, choose and keep current, plus RAM and battery on a phone that already has Gemini Nano in the OS. It only becomes worth it if the S25 Ultra route fails the measured run.

## What reaches the Prompt API on the S25 Ultra, and its limits

From Google's ML Kit GenAI docs:

- **Device:** the Galaxy S25 Ultra is listed for direct model access (Prompt API) with **Gemini Nano 4**. Google notes that "model availability and version may vary depending on the device's RAM configuration, OS version, and AICore update status". Check at runtime with `checkStatus()` and `getBaseModelName()`.
- **Requirements:** Android API 26+, Kotlin 2.0+, the AICore system app, a locked bootloader ("not supported on devices with an unlocked bootloader"). The model is OS-managed: `checkStatus()` returns `AVAILABLE`, `DOWNLOADABLE`, `DOWNLOADING` or `UNAVAILABLE`, and `download()` fetches it. `warmup()` cuts first-call latency.
- **Window:** input (`countTokens()`) plus output (`maxOutputTokens`) must fit the context window, "typically 4,000 tokens". Query the real figure with `getTokenLimit()`. Teseo's prompts are a few hundred tokens, so the window is not a constraint.
- **Foreground only:** background calls may fail with `ErrorCode.BACKGROUND_USE_BLOCKED`. That matches the rule: generate only while the Insights screen or the feature sheet is open.
- **Quota:** "AICore enforces an inference quota per app". `BUSY` means too many requests in a short time: honour `retryDelay` or back off. `PER_APP_BATTERY_USE_QUOTA_EXCEEDED` is a long-duration (for example daily) limit: "don't retry in a loop", pause until `retryDelay`, or an hour if it is zero, and use the template. Google does not publish the size of either quota. The AICore Developer Preview has a "Bypass quota limits" switch for development; leave it off when measuring.
- **Setup errors:** after a device reset or AICore reset, the first calls can fail (`601-BINDING_FAILURE`, `606-FEATURE_NOT_FOUND`). Call `checkStatus()` before showing anything model-made.

What follows for Teseo: a few calls per day at most, each cached (see the privacy rule), and never a loop. A card's wording only changes when its numbers change, and a type proposal is made once per feature.

## Web path

- **Chrome built-in Prompt API** (`LanguageModel`): on the web from **Chrome 148**, on Windows 10/11, macOS 13+, Linux and Chromebook Plus. **Not** on Chrome for Android or iOS, and not mentioned for WebViews. Hardware: more than 4 GB of GPU VRAM, 16 GB RAM and 4 cores, and 22 GB free disk for the model (Chrome removes it below 10 GB). The first `create()` needs user activation and downloads the model.
- **It supports real constrained output**: `responseConstraint` takes a JSON Schema (or a regex) in `prompt()`. Use `availability()` with the same options first.
- It works from a static site (top-level window, same origin), so it fits `web.output: "single"`.
- **Not available:** Safari, Firefox, and a future Tauri shell (WKWebView on macOS, WebView2 on Windows, WebKitGTK on Linux). A Tauri build could later call Apple Foundation Models natively, but that is out of scope.
- **Rejected for web:** in-browser runtimes such as WebLLM, wllama or transformers.js. They download a model per browser profile and need WebGPU. That is a lot of weight for one-sentence wording.
- **So on web:** use Chrome's Prompt API when `availability()` says it is ready, otherwise templates. Whether Steven's Mac browser and hardware qualify is an open question.

## Recommendation

1. **Templates are the product.** Each card gets one or two hand-written sentences with placeholders; each feature gets no type until Steven sets one. Ship this first, with or without a model.
2. **On Android, if the measured run passes:** a small **local Expo module** (`apps/app/modules/teseo-model`, Kotlin) using GA `genai-prompt:1.0.0` and `genai-schema:1.0.0`. It holds two `@Generable` classes: `CardWording { headline: String, sentence: String }` and `TypeProposal { type: String (enumValues = capability|defect|debt) }`. This gives real constrained output with no third-party runtime and no LiteRT-LM weight. The cost is owning about 150 lines of Kotlin and KSP config, and Experimental APIs that may change.
3. **If Steven would rather not own Kotlin:** use **expo-local-llm** (no runtime deps, compiles against SDK 58 in CI, uses current ML Kit) with its validate-and-repair `generateObject`, `maxRepairAttempts` at 1, and the template on any failure. expo-ai-kit is broader but heavier (LiteRT-LM) and has not caught up with SDK 58. Callstack's package is the best maintained but forces Kotlin 2.4 and the AI SDK, and has no JSON output on Android.
4. **On web:** Chrome Prompt API with `responseConstraint` when available, otherwise templates.
5. **Fallback if Gemini Nano fails the run** (unavailable, too slow or poor quality): stay on templates. Revisit llama.rn only if feature-type proposals turn out to be worth a model download.

### Integration sketch

The same pattern as `database.native.ts` / `database.web.ts`: Metro picks the file per platform, and one `.d.ts` types both. Names are illustrative.

```ts
// src/model/model.d.ts
export type FeatureType = 'capability' | 'defect' | 'debt';

export type CardWordingInput = {
  card: CardKey;                    // from timeline/ranking.ts
  direction: 'up' | 'down' | 'flat';
  placeholders: readonly string[];  // e.g. ['share', 'baseline'], names only
};
export type CardWording = { headline: string; sentence: string }; // may contain {share}

export type ModelStatus = 'ready' | 'downloadable' | 'unavailable';

export declare const model: {
  status(): Promise<ModelStatus>;
  wordCard(input: CardWordingInput): Promise<CardWording | null>;   // null → use template
  proposeType(title: string, labels: readonly string[]): Promise<FeatureType | null>;
};
```

- `model.native.ts`: calls the local module, or expo-local-llm. Catches every error (`BUSY`, quota, background, unavailable) and returns `null`. Only called from a screen that is in the foreground, never from a timer or sync callback.
- `model.web.ts`: `globalThis.LanguageModel` if `availability()` is `'available'`, with `responseConstraint`; otherwise `null`.
- `model.template.ts`: no model. Holds the template strings and the substitution and validation shared by both. `fill(wording, numbers)` rejects any output that contains a digit, an unknown `{placeholder}` or a missing required one, or that is longer than N characters. Any rejection falls back to the card's template.
- Caller: `const wording = (await cachedOr(model.wordCard)(input)) ?? template(card)`. Then `fill()` puts in the numbers computed by the engine. The model's text never feeds back into any calculation.
- Cache: one local-only PowerSync table (like `feature_views`, `{ localOnly: true }`, no migration) keyed by card key + direction + placeholder set, or by feature id + a hash of title and labels. Clearing it costs nothing.

The type proposal is shown as a suggestion chip that Steven accepts or changes. Where the accepted type is stored is a schema decision for a later task. The proposal itself is never synced.

## Measured run

Steven runs this on the S25 Ultra. It needs no Teseo code: step 2 uses Google's own sample app.

1. **Check the phone.**
   - Settings → Apps → show system apps → **AICore**: note its version and update it from the Play Store.
   - Confirm the bootloader is locked (stock S25 Ultra: yes).
   - `adb shell getprop ro.build.version.release` and `adb shell pm list packages | grep -i aicore`: note both.
2. **Install the ML Kit GenAI quickstart.** Clone [googlesamples/mlkit](https://github.com/googlesamples/mlkit) and open `android/genai` in Android Studio, using the same JDK 17 / SDK setup as the Teseo emulator. Run it on the phone over USB and open the **Prompt** demo.
   - Note the status it reports: available, downloadable or downloading. If it is downloadable, download over Wi-Fi and note the time.
   - If the sample shows the base model name, note it; expected Gemini Nano 4.
3. **Latency.** For each prompt below, time from tap to the last word: the first run after opening the app (cold) and three runs straight after (warm). A stopwatch is enough. For precision, add a `Log.d` with `SystemClock.elapsedRealtime()` around the sample's `generateContent` call and read `adb logcat`.
4. **Card wording quality.** Run each prompt 3 times:

   ```text
   You write one short card for a personal productivity app. Reply with JSON only:
   {"headline": "...", "sentence": "..."}. Use the placeholders exactly as given, in
   braces. Never write a digit or invent a number. Plain, calm English. Headline at
   most 8 words, sentence at most 25 words.
   Card: waiting share. Direction: up. Placeholders: {share}, {baseline}.
   ```

   Repeat with `Card: features in flight ceiling. Direction: flat. Placeholders: {level}, {finished}` and `Card: review queue. Direction: down. Placeholders: {hours}`.

   For each output, record: valid JSON? every placeholder present and none invented? any digit? would you show it rather than the template (yes/no)?
5. **Type proposal quality.** Take 15 to 20 real features from your board, with their task labels. Running them on the phone keeps them on the phone. Use:

   ```text
   Classify a software feature as exactly one of: capability (new behaviour),
   defect (fixing wrong behaviour), debt (refactor, upgrade, cleanup, tests, docs).
   Reply with one word.
   Title: <feature title>
   Agent tasks: <label 1>; <label 2>; <label 3>
   ```

   Record the model's answer next to yours. Accuracy = matches / total. Below about 80%, the chip is more noise than help.
6. **Limits.**
   - Send a prompt and switch to another app mid-generation: does it fail, and with what message?
   - Fire 20 prompts as fast as you can: does `BUSY` appear?
   - Note the battery % before and after the whole session.
7. **Paste the results** into a table at the end of this file (phone build, AICore version, model name, cold/warm latency per job, JSON validity, placeholder accuracy, type accuracy, errors seen) and decide go or no-go.

The quickstart uses free-text output. It cannot test KSP-constrained output, which needs the local module from the recommendation. If free-text JSON is already valid in nearly every run, constrained output is a bonus rather than a requirement, and a library such as expo-local-llm is enough.

## Proposed privacy rule

> **Proposal for Steven, not applied to PRODUCT.md.** If accepted, it would extend principle 5 and the "Only metadata leaves the machine" line under Capabilities and Constraints.

Proposed wording:

> **What a model may see.** Teseo may use a language model only to word a card and to propose a feature type, and only on the device: the OS model (Gemini Nano through ML Kit on Android) or the browser's built-in model (Chrome's Prompt API on web). Never a cloud model, never a model hosted by Teseo, never in the background.
>
> - Wording a card, the model sees the card's name, its direction and the names of its placeholders. Never the numbers, feature titles, project names or anything else.
> - Proposing a feature type, the model sees that feature's title and its agents' task labels, nothing else. Never `why`, notes, spec links, branch or repository names, prompts, code, diffs or other features.
> - Code computes every number and checks every output. A model's output is a suggestion: a card falls back to its template, and a type stays a proposal until the person accepts it.
> - Model output is cached only in device-local tables (local-only PowerSync tables such as `feature_views`) and is never synced or uploaded. Clearing it loses nothing.
> - No model call is made if the platform cannot guarantee it runs on the device.

Notes for Steven on the wording:

- Feature titles and task labels already sync to Supabase as metadata. The rule is about not sending them anywhere new, and about keeping model output off the server.
- If an accepted feature type should sync, it becomes a raw fact Steven chose, not model output. That fits "store raw facts only", but it needs its own schema decision.
- Keeping numbers out of the card prompt costs little: wording only needs the direction. It also removes the risk of the model restating a wrong number.

## Open questions for Steven

1. Is wording cards by model worth anything to you beyond good templates? The type proposal looks like the more useful job.
2. Would you own a ~150-line Kotlin local module (real constrained output, GA ML Kit, no third-party runtime), or prefer a library (expo-local-llm, validate and retry)?
3. Which browser do you use for Teseo on the Mac, and does the Mac meet Chrome's Prompt API requirements (16 GB RAM, more than 4 GB GPU, 22 GB free)? If it is Safari or a Tauri shell later, the web stays on templates.
4. Should an accepted feature type sync as a raw fact (schema change, later task) or stay device-local?
5. Do you accept the proposed privacy rule as written, in particular "card prompts never see numbers"?

## Sources

- ML Kit GenAI overview, devices, quota and error codes: https://developers.google.com/ml-kit/genai
- Prompt API on Android: https://developers.google.com/ml-kit/genai/prompt/android
- Prompt API get started (context window, minSdk, bootloader, quota): https://developers.google.com/ml-kit/genai/prompt/android/get-started
- Prompt API structured output (KSP, `@Generable`, Experimental): https://developers.google.com/ml-kit/genai/prompt/android/structured-output
- AICore Developer Preview (bypass quota): https://developers.google.com/ml-kit/genai/aicore-dev-preview
- ML Kit GenAI quickstart sample: https://github.com/googlesamples/mlkit/tree/master/android/genai
- Chrome Prompt API: https://developer.chrome.com/docs/ai/prompt-api
- expo-ai-kit: https://github.com/saidkaban/expo-ai-kit, https://www.npmjs.com/package/expo-ai-kit
- expo-local-llm: https://github.com/GijungKim/expo-local-llm, https://www.npmjs.com/package/expo-local-llm
- React Native AI (Callstack), Android provider: https://github.com/callstackincubator/ai, https://www.npmjs.com/package/@react-native-ai/android
- llama.rn: https://github.com/mybigday/llama.rn
- react-native-executorch: https://github.com/software-mansion/react-native-executorch
- react-native-gemini-nano: https://www.npmjs.com/package/react-native-gemini-nano
- npm download counts: `https://api.npmjs.org/downloads/point/last-month/<package>` (queried 2026-12-15)
