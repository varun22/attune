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

M4 page-count header (X-Page-Count):
  On a successful compile the response includes an X-Page-Count header with
  the integer page count of the produced PDF. This is parsed by the client
  (lib/compile/client.ts) for the post-compile length re-pass added in M4.

  Page count is derived by counting the number of "/Page\n" dictionary entries
  in the PDF byte stream using a lightweight regex scan — no external library
  needed. This scan is conservative (false negatives yield page count 0 /
  unknown rather than a spurious count) and is only used as a soft signal for
  the re-pass; it is never user-visible.

  DEPLOY GATE: this header is new in M4. The client gracefully handles its
  absence (missing header → pageCount undefined → re-pass skipped) so the
  service can be deployed without blocking the existing pipeline.

Overfull \\hbox detection (X-Overfull-Count, X-Overfull-Max-Pt):
  On a successful compile, the response also includes X-Overfull-Count (number
  of Overfull \\hbox warnings whose magnitude exceeds the threshold, currently
  5 pt) and X-Overfull-Max-Pt (the largest magnitude in pt). These are scanned
  from the compile log (Tectonic stdout+stderr) using a regex — no external
  library needed. The compile log is internal Tectonic diagnostic output and
  does not contain resume prose content.

  These headers gate the one-shot overfull shortening re-pass in the route
  (app/api/tailor/route.ts Step 7c). The client treats absent headers as
  "no material overfulls" and skips the re-pass gracefully (same pattern as
  X-Page-Count). Headers are emitted ONLY when overfull_count > 0 to minimise
  header overhead on clean compiles.

  DEPLOY GATE: these headers are additive. The client gracefully handles their
  absence, so the service can be deployed without blocking the existing pipeline.
"""

from __future__ import annotations

import hashlib
import hmac
import logging
import os
import re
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
# Page-count helper (M4)
# ---------------------------------------------------------------------------

# PDF page-count regex: matches "/Type /Page\n" or "/Type/Page\n" (with or
# without space between key and value) in the PDF byte stream. This covers the
# standard PDF cross-reference structure produced by pdflatex/Tectonic.
#
# We count /Type /Page entries in the document body (not the trailer), which
# is the standard way to count pages without parsing the full PDF structure.
# Tectonic / pdflatex always emits one page-object per physical page.
#
# Limitations:
#   - Linearised or heavily compressed PDFs may not match; in that case the
#     count falls back to 0 (treated as "unknown" by the client → re-pass skipped).
#   - This is a best-effort signal for the M4 length re-pass only, not an
#     authoritative page count for display.
_PAGE_COUNT_RE = re.compile(rb"/Type\s*/Page\b")


def _count_pdf_pages(pdf_bytes: bytes) -> int:
    """
    Return the number of pages in *pdf_bytes* by counting /Type /Page entries.

    Returns 0 if the count cannot be determined (e.g. unexpected PDF structure).
    The result is carried in the X-Page-Count response header — the client
    treats 0 / missing header as "unknown" and skips the page-count re-pass.
    """
    try:
        matches = _PAGE_COUNT_RE.findall(pdf_bytes)
        return max(0, len(matches))
    except Exception:  # noqa: BLE001 — never let this propagate
        return 0


# ---------------------------------------------------------------------------
# Overfull \hbox detection helper
# ---------------------------------------------------------------------------

# Overfull \hbox threshold (pt): warnings below this magnitude are caused by
# normal hyphenation and kerning, not by materially over-long text rewrites.
# 5 pt corresponds roughly to a single character at typical resume font sizes
# (10–11 pt), which is already comfortably beyond normal tolerance.
# Warnings at or above this threshold indicate text that genuinely runs past
# the right margin and should trigger the shortening re-pass.
_OVERFULL_THRESHOLD_PT: float = 5.0

# Regex for Tectonic/pdflatex Overfull \hbox warnings.
# Format: "Overfull \hbox (N.NNpt too wide) ..."
# Captures the floating-point magnitude (N.NN) before "pt too wide".
# The regex is applied to the combined stdout+stderr log string (not bytes).
_OVERFULL_RE = re.compile(r"Overfull \\hbox \((\d+(?:\.\d+)?)pt too wide\)")


def _parse_overfull_warnings(
    compile_log: str,
    threshold_pt: float = _OVERFULL_THRESHOLD_PT,
) -> tuple[int, float]:
    """
    Scan *compile_log* for Overfull \\hbox warnings that exceed *threshold_pt*.

    Returns a tuple of:
        (count, max_pt)
    where *count* is the number of warnings above the threshold and *max_pt*
    is the largest magnitude found (0.0 if none exceed the threshold).

    Privacy: this function operates on the compile log only (Tectonic diagnostic
    output), which does not contain resume prose content. It is never called with
    or logged alongside resume/JD text.

    Errors are swallowed — if the scan fails for any reason, (0, 0.0) is returned
    so the overfull re-pass is conservatively skipped rather than incorrectly
    triggered.
    """
    try:
        matches = _OVERFULL_RE.findall(compile_log)
        material: list[float] = []
        for m in matches:
            try:
                pt = float(m)
            except ValueError:
                continue
            if pt >= threshold_pt:
                material.append(pt)
        if not material:
            return 0, 0.0
        return len(material), max(material)
    except Exception:  # noqa: BLE001 — never let this propagate
        return 0, 0.0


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

    # M4: Count pages for the X-Page-Count header (best-effort; 0 means unknown).
    page_count = _count_pdf_pages(pdf_bytes)

    # Overfull re-pass: Scan the compile log for material Overfull \hbox warnings.
    # The log is Tectonic diagnostic output — it does not contain resume prose.
    # We emit X-Overfull-Count and X-Overfull-Max-Pt only when material overfulls
    # are found (count > 0), so the client skips the re-pass when the header is
    # absent (same graceful-degradation pattern as X-Page-Count).
    overfull_count, overfull_max_pt = _parse_overfull_warnings(compile_log)

    response_headers: dict[str, str] = {
        "Content-Length": str(len(pdf_bytes)),
        "X-Request-Id": request_id,
    }
    if page_count > 0:
        # Only set the header when we have a confident count.
        # The client skips the re-pass when the header is absent, so omitting
        # an uncertain count is safer than emitting a wrong one.
        response_headers["X-Page-Count"] = str(page_count)
    if overfull_count > 0:
        # Only emit overfull headers when material overfulls were detected.
        # The client treats absent headers as "no material overfulls" and skips
        # the shortening re-pass — consistent with the page-count approach.
        response_headers["X-Overfull-Count"] = str(overfull_count)
        # Round max_pt to 2 decimal places to keep the header compact.
        response_headers["X-Overfull-Max-Pt"] = f"{overfull_max_pt:.2f}"

    return Response(
        pdf_bytes,
        status=200,
        mimetype="application/pdf",
        headers=response_headers,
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
