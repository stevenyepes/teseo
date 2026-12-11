# Teseo web: the static Expo export served by unprivileged nginx on port 8080.
# Expo inlines EXPO_PUBLIC_* at build time, so each environment (beta, prod) is its own image.
# These values are public (the browser downloads them anyway); never pass a secret here.
#
#   docker build -f deploy/web/Dockerfile \
#     --build-arg EXPO_PUBLIC_SUPABASE_URL=... --build-arg EXPO_PUBLIC_SUPABASE_ANON_KEY=... \
#     --build-arg EXPO_PUBLIC_POWERSYNC_URL=... -t teseo-web .

FROM node:22-bookworm-slim AS build
WORKDIR /src
COPY package.json package-lock.json ./
COPY apps/app/package.json apps/app/
COPY e2e/package.json e2e/
# Scripts run later, once the app sources (and its postinstall) are in place.
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY apps/app apps/app
RUN npm --workspace apps/app run powersync:assets

ARG APP_VARIANT=production
ARG EXPO_PUBLIC_SUPABASE_URL
ARG EXPO_PUBLIC_SUPABASE_ANON_KEY
ARG EXPO_PUBLIC_POWERSYNC_URL
RUN test -n "$EXPO_PUBLIC_SUPABASE_URL" && test -n "$EXPO_PUBLIC_SUPABASE_ANON_KEY" && test -n "$EXPO_PUBLIC_POWERSYNC_URL" \
  || (echo "EXPO_PUBLIC_* build args are required" >&2; exit 1)
WORKDIR /src/apps/app
RUN APP_VARIANT=$APP_VARIANT npx expo export --platform web --output-dir /out

FROM nginxinc/nginx-unprivileged:1.29-alpine
COPY deploy/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /out /usr/share/nginx/html
EXPOSE 8080
