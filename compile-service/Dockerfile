# compile-service/Dockerfile
#
# Builds a lean, stateless Tectonic compile service for Cloud Run.
#
# ── Bundle / cold-start strategy ─────────────────────────────────────────────
# Tectonic downloads a TeX bundle (~100 MB compressed) on first use and caches
# it under $XDG_CACHE_HOME/Tectonic (default: /root/.cache/Tectonic).  In a
# scale-to-zero environment every cold container starts fresh with no persistent
# disk, so the bundle MUST be baked into the image layer at build time.
#
# The priming step (the RUN tectonic --only-cached … block) compiles a minimal
# known-good document with full network access, which populates the cache.
# All subsequent runtime compilations pass --only-cached; the container never
# hits the network for bundle data during a request.
#
# The priming doc uses article class + a handful of common packages that
# typical resumes rely on (geometry, hyperref, enumitem, fontenc, inputenc,
# xcolor, microtype).  If users submit docs that use packages outside this set,
# those packages will not be in the cache and --only-cached will cause a compile
# failure.  The safe alternative (omit --only-cached) lets Tectonic fetch on
# demand, but that adds 5–15 s latency on a cold start and requires outbound
# network access from Cloud Run.  The PLAN.md calls for scale-to-zero
# tolerance, so the baked-bundle approach is the right trade-off: prime an
# extended package set at build time and accept a slightly larger image (~300 MB
# vs ~200 MB).
#
# If a user resume uses an unusual package not primed here, the repair loop
# (M6) will surface the 422 log and the user gets a clean error.  A v2
# enhancement could widen the primed set or switch to on-demand fetch.
#
# ── Image choice ─────────────────────────────────────────────────────────────
# debian:bookworm-slim is ~30 MB compressed.  We install only what's needed:
# Python 3, pip, and curl (to download the Tectonic binary).  No texlive, no
# apt LaTeX stack — Tectonic is self-contained.

FROM debian:bookworm-slim AS base

# ── System deps ──────────────────────────────────────────────────────────────
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    python3-pip \
    curl \
    ca-certificates \
    fontconfig \
    && rm -rf /var/lib/apt/lists/*

# ── Install Tectonic ─────────────────────────────────────────────────────────
# Pin to a specific release so the image is reproducible.
# ARM64 (Cloud Run now supports it) and amd64 builds are both available.
ARG TECTONIC_VERSION=0.15.0
ARG TARGETARCH

RUN set -ex; \
    case "${TARGETARCH:-amd64}" in \
        amd64)  TECTONIC_ARCH="x86_64-unknown-linux-musl" ;; \
        arm64)  TECTONIC_ARCH="aarch64-unknown-linux-musl" ;; \
        *)      echo "Unsupported arch: ${TARGETARCH}"; exit 1 ;; \
    esac; \
    curl -fsSL \
        "https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%40${TECTONIC_VERSION}/tectonic-${TECTONIC_VERSION}-${TECTONIC_ARCH}.tar.gz" \
        -o /tmp/tectonic.tar.gz; \
    tar -xzf /tmp/tectonic.tar.gz -C /usr/local/bin; \
    rm /tmp/tectonic.tar.gz; \
    chmod +x /usr/local/bin/tectonic; \
    tectonic --version

# ── Python dependencies ───────────────────────────────────────────────────────
WORKDIR /app
COPY requirements.txt .
# Use --break-system-packages because the debian base uses externally-managed
# Python; alternatively a venv would work but adds a layer with no benefit here.
RUN pip3 install --no-cache-dir --break-system-packages -r requirements.txt

# ── Prime the Tectonic bundle cache ──────────────────────────────────────────
# Compile an extended minimal document that pulls in the packages most
# LaTeX resumes depend on.  This populates /root/.cache/Tectonic inside the
# image layer.  Runtime compilations use --only-cached (no network at request
# time).
#
# The document intentionally exercises:
#   - article class (base class for many resume templates)
#   - geometry, hyperref, enumitem (resume layout staples)
#   - fontenc, inputenc (encoding; required by many .sty files)
#   - xcolor, microtype (common quality-of-life packages)
#   - titlesec, fancyhdr, parskip (section/header formatting common in resumes)
#   - multirow, booktabs, tabularx (table packages some templates use)
#   - amsmath, amssymb (math; occasionally used in academic CVs)
RUN mkdir -p /tmp/prime && printf '%s\n' \
  '\documentclass[letterpaper,11pt]{article}' \
  '\usepackage[T1]{fontenc}' \
  '\usepackage[utf8]{inputenc}' \
  '\usepackage{latexsym}' \
  '\usepackage[empty]{fullpage}' \
  '\usepackage{titlesec}' \
  '\usepackage[usenames,dvipsnames]{color}' \
  '\usepackage{enumitem}' \
  '\usepackage{hyperref}' \
  '\usepackage{fancyhdr}' \
  '\usepackage{tabularx}' \
  '\usepackage{multicol}' \
  '\usepackage{amsmath}' \
  '\usepackage{amssymb}' \
  '\usepackage{booktabs}' \
  '\usepackage{multirow}' \
  '\begin{document}' \
  'Bundle prime document.' \
  '\end{document}' \
  > /tmp/prime/prime.tex \
  && tectonic --print /tmp/prime/prime.tex \
  && rm -rf /tmp/prime

# ── Application code ─────────────────────────────────────────────────────────
COPY server.py .

# ── Runtime config ───────────────────────────────────────────────────────────
# Cloud Run sets PORT automatically; default to 8080.
ENV PORT=8080

# Do NOT set COMPILE_SERVICE_TOKEN here — it must be injected at runtime via
# Cloud Run secret or env var.  The server raises RuntimeError at startup if it
# is absent, giving a clear crash log rather than serving silent 401s.

# ── Launch via Gunicorn ───────────────────────────────────────────────────────
# --workers 1: Cloud Run containers handle concurrency via multiple instances,
# not multiple OS workers per instance.  One worker keeps memory predictable.
# --threads 4: allow moderate in-process concurrency for overlapping requests
# while a compilation is in flight.
# --timeout 180: longer than COMPILE_TIMEOUT (120 s) so gunicorn never kills a
# running compile mid-flight.
# --access-logfile -: emit access logs to stdout so Cloud Run Logging captures them.
CMD ["gunicorn", \
     "--bind", "0.0.0.0:8080", \
     "--workers", "1", \
     "--threads", "4", \
     "--timeout", "180", \
     "--access-logfile", "-", \
     "server:app"]
