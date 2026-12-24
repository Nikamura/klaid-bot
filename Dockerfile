# Checks and builds the bot
FROM --platform=linux/amd64 node:24-trixie-slim AS build
WORKDIR /usr/src/app
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm lint && pnpm test && pnpm build && rm -rf dist/__tests__ && pnpm prune --prod

# Downloads the newest downloaders
FROM --platform=linux/amd64 node:24-trixie-slim AS tools
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl python3-venv xz-utils
# This file changes with every yt-dlp release, so a rebuild fetches new downloaders instead of using the cache.
ADD https://github.com/yt-dlp/yt-dlp-nightly-builds/releases/latest/download/SHA2-256SUMS /tmp/yt-dlp-release
RUN set -eu; cd /tmp; \
    yt_dlp=https://github.com/yt-dlp/yt-dlp-nightly-builds/releases/latest/download; \
    curl -fsSLO "$yt_dlp/yt-dlp.tar.gz"; \
    curl -fsSL "$yt_dlp/SHA2-256SUMS" | grep ' yt-dlp.tar.gz$' | sha256sum -c -; \
    # Packages from PyPI have to be a day old, by when most malicious releases have been taken down.
    install() { \
      venv=$1; shift; python3 -m venv "$venv"; "$venv/bin/pip" install -q --no-cache-dir -U pip; \
      "$venv/bin/pip" install -q --no-cache-dir --uploaded-prior-to "$(date -u -d '1 day ago' +%Y-%m-%dT%H:%M:%SZ)" "$@"; \
      "$venv/bin/pip" uninstall -q -y pip; \
    }; \
    install /opt/yt-dlp "yt-dlp[default,curl-cffi] @ file:///tmp/yt-dlp.tar.gz" gallery-dl; \
    install /opt/yt-dlp-plain "yt-dlp[default] @ file:///tmp/yt-dlp.tar.gz"
RUN set -eu; cd /tmp; \
    ffmpeg=https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest; \
    archive=ffmpeg-master-latest-linux64-gpl.tar.xz; \
    curl -fsSLO "$ffmpeg/$archive"; \
    curl -fsSL "$ffmpeg/checksums.sha256" | grep " $archive\$" | sha256sum -c -; \
    mkdir /opt/ffmpeg; \
    tar xJf "$archive" -C /opt/ffmpeg --no-same-owner --transform='s:.*/::' --wildcards '*/bin/ffmpeg' '*/bin/ffprobe'

FROM --platform=linux/amd64 node:24-trixie-slim
ENV LANG=C.UTF-8 \
    NODE_ENV=production \
    KLAID_TIKTOK_YT_DLP=/opt/yt-dlp-plain/bin/yt-dlp \
    PATH=/opt/yt-dlp/bin:/opt/ffmpeg:$PATH
RUN apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates python3 fontconfig fonts-dejavu-core && \
    rm -rf /var/lib/apt/lists/* /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx \
      /usr/local/bin/corepack /opt/yarn* /usr/local/bin/yarn* && \
    # YouTube needs a JavaScript runtime; yt-dlp runs its scripts without access to files or other programs.
    echo '--js-runtimes node' > /etc/yt-dlp.conf
COPY --from=tools /opt/ffmpeg /opt/ffmpeg
COPY --from=tools /opt/yt-dlp /opt/yt-dlp
COPY --from=tools /opt/yt-dlp-plain /opt/yt-dlp-plain
WORKDIR /usr/src/app
COPY --from=build /usr/src/app/package.json ./
COPY --from=build /usr/src/app/node_modules ./node_modules
COPY --from=build /usr/src/app/dist ./dist
USER node
CMD ["node", "dist/index.js"]
