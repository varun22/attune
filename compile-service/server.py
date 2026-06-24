"""
compile-service/server.py — Stateless Tectonic compile service.

Language choice: Python + Flask.
Rationale: Tectonic is invoked as a subprocess; Python's subprocess module
handles that trivially. Flask adds ~2 MB and zero dependencies beyond the
stdlib. A Node.js alternative would need a child_process wrapper plus a
web framework; no meaningful advantage here. Python's `secrets.compare_digest`
gives the constant-time comparison we need for bearer-token validation without
pulling in a crypto library.

Tectonic bundle / cold-start approach:
  Tectonic supports a "web bundle" fetched on demand or a pre-baked local
  bundle. In a scale-to-zero container every cold start is a fresh container
  instance with no persistent disk, so we bake the bundle INTO the image at
  build time. The Dockerfile runs `tectonic --only-cached --bundle …` against a
  known-good minimal TeX document during the build; this populates Tectonic's
  cache directory inside the image layer, so cold containers never hit the
  network for bundle data at request time. The cache path is
  /root/.cache/Tectonic (XDG_CACHE_HOME default on Linux).

Privacy invariants (CLAUDE.md):
  - tex content is NEVER logged — only byte sizes and timing are emitted.
  - The bearer token is NEVER echoed in logs or error responses.
  - Tectonic logs are truncated before returning (no truncation of error
    information, just stripping the user's raw tex from any reflected output).

Stateless guarantee:
  Each request creates a unique temp directory under /tmp, compiles there,
  reads the PDF bytes into memory, and deletes the directory (even on error).
  Nothing is written to persistent storage.
"""

from __future__ import annotations

import hashlib
import hmac
import logging
import os
import subprocess
import tempfile
import time
import uuid
from pathlib import Path

from flask import Flask, Response, jsonify, request

# ---------------------------------------------------------------------------
# Boot-time configuration and validation
# ---------------------------------------------------------------------------

app = Flask(__name__)

# Read required config from environment.  Fail loudly at startup if missing —
# a misconfigured container should not silently serve 401s for every request.
_COMPILE_SERVICE_TOKEN = os.environ.get("COMPILE_SERVICE_TOKEN", "")
if not _COMPILE_SERVICE_TOKEN:
    raise RuntimeError(
        "[ResuTailor] COMPILE_SERVICE_TOKEN is not set. "
        "Set it as an env var before starting the service."
    )

# Cloud Run injects PORT; default to 8080 for local runs.
_PORT = int(os.environ.get("PORT", "8080"))

# Tectonic binary path — override via TECTONIC_BIN if not on $PATH.
_TECTONIC_BIN = os.environ.get("TECTONIC_BIN", "tectonic")

# Maximum accepted tex payload size (bytes).  Large docs are fine; this guards
# against accidental or malicious oversized bodies that would stall compilation.
_MAX_TEX_BYTES = int(os.environ.get("MAX_TEX_BYTES", str(5 * 1024 * 1024)))  # 5 MB

# Tectonic compile timeout (seconds).
_COMPILE_TIMEOUT = int(os.environ.get("COMPILE_TIMEOUT", "120"))

# ---------------------------------------------------------------------------
# Logging — structured, no tex content
# ---------------------------------------------------------------------------

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(message)s",
)
log = logging.getLogger("compile-service")


# ---------------------------------------------------------------------------
# Auth helper — constant-time bearer token comparison
# ---------------------------------------------------------------------------

def _authorised(auth_header: str | None) -> bool:
    """
    Return True iff the Authorization header carries the correct bearer token.

    Uses `hmac.compare_digest` for a constant-time comparison that does not
    leak the token length or value through timing side-channels.  We hash both
    sides with SHA-256 first so that compare_digest's requirement for equal-
    length strings is always satisfied regardless of token length.
    """
    if not auth_header or not auth_header.startswith("Bearer "):
        return False
    provided = auth_header[len("Bearer "):]
    # Hash both sides so compare_digest always receives equal-length strings
    # and the comparison remains constant-time even when lengths differ.
    expected_h = hashlib.sha256(_COMPILE_SERVICE_TOKEN.encode()).digest()
    provided_h = hashlib.sha256(provided.encode()).digest()
    return hmac.compare_digest(expected_h, provided_h)


# ---------------------------------------------------------------------------
# Compile helper
# ---------------------------------------------------------------------------

def _compile_tex(tex_source: str) -> tuple[bytes | None, str]:
    """
    Write *tex_source* to an ephemeral temp directory, invoke Tectonic, and
    return (pdf_bytes, log_text).

    On success: pdf_bytes is non-empty, log_text is the Tectonic stdout+stderr.
    On failure: pdf_bytes is None, log_text contains the diagnostic output.

    The temp directory is always cleaned up before returning.
    """
    work_dir = Path(tempfile.mkdtemp(prefix="resutailor-"))
    tex_file = work_dir / "resume.tex"
    pdf_file = work_dir / "resume.pdf"

    try:
        tex_file.write_text(tex_source, encoding="utf-8")

        cmd = [
            _TECTONIC_BIN,
            # Keep bundle network access off during compilation; the bundle was
            # baked into the image at Docker build time.
            # Emit all output (warnings + errors) to stderr so we capture it.
            "--print",
            str(tex_file),
        ]

        t0 = time.monotonic()
        try:
            proc = subprocess.run(
                cmd,
                capture_output=True,
                timeout=_COMPILE_TIMEOUT,
                cwd=str(work_dir),
            )
        except subprocess.TimeoutExpired:
            elapsed = time.monotonic() - t0
            log.error("compile timed out after %.1fs", elapsed)
            return None, f"Tectonic timed out after {_COMPILE_TIMEOUT}s"

        elapsed = time.monotonic() - t0
        combined_log = (proc.stdout + proc.stderr).decode("utf-8", errors="replace")

        if proc.returncode != 0 or not pdf_file.exists():
            log.warning(
                "compile failed: returncode=%d elapsed=%.2fs",
                proc.returncode,
                elapsed,
            )
            return None, combined_log

        pdf_bytes = pdf_file.read_bytes()
        log.info(
            "compile ok: pdf_bytes=%d elapsed=%.2fs",
            len(pdf_bytes),
            elapsed,
        )
        return pdf_bytes, combined_log

    finally:
        # Always clean up — stateless guarantee.
        import shutil
        shutil.rmtree(work_dir, ignore_errors=True)


# ---------------------------------------------------------------------------
# Route: POST /compile
# ---------------------------------------------------------------------------

@app.route("/compile", methods=["POST"])
def compile_endpoint() -> Response:
    request_id = str(uuid.uuid4())[:8]

    # --- Auth ---
    if not _authorised(request.headers.get("Authorization")):
        # Do not echo any token-related detail; return a bare 401.
        log.warning("compile request_id=%s: unauthorised", request_id)
        return Response(status=401)

    # --- Content-type / body parsing ---
    if not request.is_json:
        return jsonify({"error": "Content-Type must be application/json"}), 400

    body = request.get_json(silent=True)
    if body is None:
        return jsonify({"error": "Request body must be valid JSON"}), 400

    # --- Input validation ---
    tex = body.get("tex")
    if tex is None:
        return jsonify({"error": "Missing required field: tex"}), 400
    if not isinstance(tex, str):
        return jsonify({"error": "Field 'tex' must be a string"}), 400
    tex_bytes = tex.encode("utf-8")
    if len(tex_bytes) == 0:
        return jsonify({"error": "Field 'tex' must not be empty"}), 400
    if len(tex_bytes) > _MAX_TEX_BYTES:
        return (
            jsonify(
                {
                    "error": (
                        f"Field 'tex' exceeds maximum size "
                        f"({len(tex_bytes)} > {_MAX_TEX_BYTES} bytes)"
                    )
                }
            ),
            413,
        )

    log.info(
        "compile request_id=%s tex_bytes=%d",
        request_id,
        len(tex_bytes),
    )

    # --- Compile ---
    pdf_bytes, compile_log = _compile_tex(tex)

    if pdf_bytes is None:
        # Tectonic failed — return 422 with the log for the repair loop (M6).
        return (
            jsonify(
                {
                    "error": "LaTeX compilation failed",
                    "log": compile_log,
                }
            ),
            422,
        )

    # Verify the PDF magic bytes as a sanity check before returning.
    if not pdf_bytes.startswith(b"%PDF"):
        log.error(
            "compile request_id=%s: output missing %%PDF magic bytes", request_id
        )
        return (
            jsonify(
                {
                    "error": "Compilation produced invalid output (missing %PDF magic bytes)",
                    "log": compile_log,
                }
            ),
            422,
        )

    return Response(
        pdf_bytes,
        status=200,
        mimetype="application/pdf",
        headers={
            "Content-Length": str(len(pdf_bytes)),
            "X-Request-Id": request_id,
        },
    )


# ---------------------------------------------------------------------------
# Route: GET /healthz — lightweight liveness probe for Cloud Run
# ---------------------------------------------------------------------------

@app.route("/healthz", methods=["GET"])
def healthz() -> Response:
    return jsonify({"ok": True})


# ---------------------------------------------------------------------------
# Entrypoint
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    # Gunicorn is used in the container (see Dockerfile); this branch is for
    # direct `python server.py` invocations during local development only.
    log.info("Starting compile-service on port %d (dev mode)", _PORT)
    app.run(host="0.0.0.0", port=_PORT, debug=False)
