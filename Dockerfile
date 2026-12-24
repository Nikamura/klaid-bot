FROM --platform=linux/amd64 node:24-trixie-slim

ENV DEBIAN_FRONTEND="noninteractive" \
    LANGUAGE="en_US.UTF-8" \
    LANG="en_US.UTF-8" \
    LC_ALL="en_US.UTF-8" \
    TERM="xterm"

RUN apt-get update && \
    apt-get --no-install-recommends install -y curl ca-certificates binutils xz-utils python3 python3-pip python3-venv unzip fontconfig fonts-dejavu-core && \
    curl -fsSL https://deno.land/install.sh | DENO_INSTALL=/usr/local sh && \
    python3 -m venv /opt/yt-dlp-plain && \
    /opt/yt-dlp-plain/bin/pip install --no-cache-dir -U "yt-dlp[default] @ https://github.com/yt-dlp/yt-dlp-nightly-builds/releases/latest/download/yt-dlp.tar.gz" && \
    python3 -m pip install -U "yt-dlp[default,curl-cffi] @ https://github.com/yt-dlp/yt-dlp-nightly-builds/releases/latest/download/yt-dlp.tar.gz" gallery-dl --break-system-packages && \
    curl -Ls https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linux64-gpl.tar.xz | tar Jx -C /usr/local/bin --transform='s:.*/::' --wildcards '*/ffmpeg' '*/ffplay' '*/ffprobe' && \
    chmod a+rx /usr/local/bin/ffmpeg && \
    chmod a+rx /usr/local/bin/ffplay && \
    chmod a+rx /usr/local/bin/ffprobe

WORKDIR /usr/src/app

ENV PNPM_HOME="/pnpm"

ENV KLAID_TIKTOK_YT_DLP="/opt/yt-dlp-plain/bin/yt-dlp"

ENV PATH="/usr/local/bin:$PNPM_HOME:$PATH"

RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

RUN pnpm install --frozen-lockfile

COPY . .

RUN pnpm run lint && pnpm run build

CMD [ "node", "dist/index.js" ]
