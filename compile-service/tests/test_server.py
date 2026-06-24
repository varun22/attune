"""
compile-service/tests/test_server.py

Unit tests for the compile service that run WITHOUT Docker or Tectonic.
They exercise:
  - Auth enforcement (missing token, wrong token, correct token)
  - Input validation (missing field, wrong type, empty, oversized)
  - Successful compile path (mocked Tectonic → fake PDF bytes)
  - Failed compile path (mocked Tectonic returns non-zero)
  - %PDF magic-byte sanity check

Run: python3 -m pytest compile-service/tests/test_server.py -v
(from the project root, with COMPILE_SERVICE_TOKEN already exported or
 the monkeypatch below will handle it)
"""

from __future__ import annotations

import importlib
import os
import sys
import types
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

# ---------------------------------------------------------------------------
# Bootstrap: set a test token before importing server.py so the boot-time
# guard doesn't raise.
# ---------------------------------------------------------------------------
TEST_TOKEN = "test-token-for-pytest"
os.environ.setdefault("COMPILE_SERVICE_TOKEN", TEST_TOKEN)

# Add the compile-service directory to sys.path so `import server` works
# regardless of where pytest is invoked from.
SERVICE_DIR = Path(__file__).parent.parent
sys.path.insert(0, str(SERVICE_DIR))

import server  # noqa: E402  (must come after sys.path manipulation)

# Reload so the env var we set above is respected even if server was already
# imported with a different token value in a previous test session.
os.environ["COMPILE_SERVICE_TOKEN"] = TEST_TOKEN
importlib.reload(server)


# ---------------------------------------------------------------------------
# Pytest fixture: Flask test client
# ---------------------------------------------------------------------------

@pytest.fixture()
def client():
    server.app.config["TESTING"] = True
    with server.app.test_client() as c:
        yield c


def _auth_headers(token: str = TEST_TOKEN) -> dict:
    return {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
    }


# ---------------------------------------------------------------------------
# Auth tests
# ---------------------------------------------------------------------------

class TestAuth:
    def test_missing_authorization_header_returns_401(self, client):
        resp = client.post(
            "/compile",
            json={"tex": r"\documentclass{article}\begin{document}x\end{document}"},
        )
        assert resp.status_code == 401

    def test_wrong_token_returns_401(self, client):
        resp = client.post(
            "/compile",
            json={"tex": r"\documentclass{article}\begin{document}x\end{document}"},
            headers={
                "Authorization": "Bearer wrong-token",
                "Content-Type": "application/json",
            },
        )
        assert resp.status_code == 401

    def test_malformed_scheme_returns_401(self, client):
        resp = client.post(
            "/compile",
            json={"tex": r"\documentclass{article}\begin{document}x\end{document}"},
            headers={
                "Authorization": "Basic dXNlcjpwYXNz",
                "Content-Type": "application/json",
            },
        )
        assert resp.status_code == 401

    def test_correct_token_passes_auth_gate(self, client):
        # Mock _compile_tex so we don't need Tectonic; just prove auth succeeds.
        with patch.object(server, "_compile_tex", return_value=(b"%PDF-1.4 fake", "")):
            resp = client.post(
                "/compile",
                json={"tex": r"\documentclass{article}\begin{document}x\end{document}"},
                headers=_auth_headers(),
            )
        # 200 means auth passed (compile was mocked to succeed)
        assert resp.status_code == 200

    def test_401_body_is_empty(self, client):
        """401 must not leak any token details in the body."""
        resp = client.post(
            "/compile",
            json={"tex": "hello"},
        )
        assert resp.status_code == 401
        assert resp.data == b""


# ---------------------------------------------------------------------------
# Input validation tests
# ---------------------------------------------------------------------------

class TestInputValidation:
    def test_non_json_content_type_returns_400(self, client):
        resp = client.post(
            "/compile",
            data="not json",
            headers={"Authorization": f"Bearer {TEST_TOKEN}"},
        )
        assert resp.status_code == 400

    def test_missing_tex_field_returns_400(self, client):
        resp = client.post(
            "/compile",
            json={"not_tex": "oops"},
            headers=_auth_headers(),
        )
        assert resp.status_code == 400
        data = resp.get_json()
        assert "tex" in data["error"].lower()

    def test_non_string_tex_returns_400(self, client):
        resp = client.post(
            "/compile",
            json={"tex": 12345},
            headers=_auth_headers(),
        )
        assert resp.status_code == 400
        data = resp.get_json()
        assert "string" in data["error"].lower()

    def test_empty_tex_returns_400(self, client):
        resp = client.post(
            "/compile",
            json={"tex": ""},
            headers=_auth_headers(),
        )
        assert resp.status_code == 400

    def test_oversized_tex_returns_413(self, client):
        # MAX_TEX_BYTES defaults to 5 MB; send 6 MB.
        big_tex = "x" * (6 * 1024 * 1024)
        resp = client.post(
            "/compile",
            json={"tex": big_tex},
            headers=_auth_headers(),
        )
        assert resp.status_code == 413
        data = resp.get_json()
        assert "exceeds" in data["error"].lower()

    def test_invalid_json_body_returns_400(self, client):
        resp = client.post(
            "/compile",
            data=b"{ bad json }",
            headers={
                "Authorization": f"Bearer {TEST_TOKEN}",
                "Content-Type": "application/json",
            },
        )
        assert resp.status_code == 400


# ---------------------------------------------------------------------------
# Successful compile path
# ---------------------------------------------------------------------------

FAKE_PDF = b"%PDF-1.4 fake-pdf-content"
GOOD_TEX = r"""\documentclass{article}
\begin{document}
Hello, world.
\end{document}"""


class TestSuccessfulCompile:
    def test_200_returned_with_pdf_content_type(self, client):
        with patch.object(server, "_compile_tex", return_value=(FAKE_PDF, "ok log")):
            resp = client.post(
                "/compile",
                json={"tex": GOOD_TEX},
                headers=_auth_headers(),
            )
        assert resp.status_code == 200
        assert resp.content_type == "application/pdf"

    def test_response_body_starts_with_pdf_magic_bytes(self, client):
        with patch.object(server, "_compile_tex", return_value=(FAKE_PDF, "ok log")):
            resp = client.post(
                "/compile",
                json={"tex": GOOD_TEX},
                headers=_auth_headers(),
            )
        assert resp.data.startswith(b"%PDF")

    def test_content_length_header_matches_body(self, client):
        with patch.object(server, "_compile_tex", return_value=(FAKE_PDF, "ok log")):
            resp = client.post(
                "/compile",
                json={"tex": GOOD_TEX},
                headers=_auth_headers(),
            )
        assert int(resp.headers["Content-Length"]) == len(FAKE_PDF)

    def test_request_id_header_present(self, client):
        with patch.object(server, "_compile_tex", return_value=(FAKE_PDF, "ok log")):
            resp = client.post(
                "/compile",
                json={"tex": GOOD_TEX},
                headers=_auth_headers(),
            )
        assert "X-Request-Id" in resp.headers


# ---------------------------------------------------------------------------
# Failed compile path (Tectonic non-zero exit)
# ---------------------------------------------------------------------------

BROKEN_TEX = r"""\documentclass{article}
\begin{document}
\undefinedcommand
\end{document}"""

FAKE_LOG = "Error: undefined control sequence \\undefinedcommand at line 3"


class TestFailedCompile:
    def test_422_on_tectonic_failure(self, client):
        with patch.object(server, "_compile_tex", return_value=(None, FAKE_LOG)):
            resp = client.post(
                "/compile",
                json={"tex": BROKEN_TEX},
                headers=_auth_headers(),
            )
        assert resp.status_code == 422

    def test_422_body_has_error_and_log_fields(self, client):
        with patch.object(server, "_compile_tex", return_value=(None, FAKE_LOG)):
            resp = client.post(
                "/compile",
                json={"tex": BROKEN_TEX},
                headers=_auth_headers(),
            )
        data = resp.get_json()
        assert "error" in data
        assert "log" in data

    def test_422_log_is_non_empty(self, client):
        with patch.object(server, "_compile_tex", return_value=(None, FAKE_LOG)):
            resp = client.post(
                "/compile",
                json={"tex": BROKEN_TEX},
                headers=_auth_headers(),
            )
        data = resp.get_json()
        assert len(data["log"]) > 0

    def test_422_log_contains_diagnostic_text(self, client):
        with patch.object(server, "_compile_tex", return_value=(None, FAKE_LOG)):
            resp = client.post(
                "/compile",
                json={"tex": BROKEN_TEX},
                headers=_auth_headers(),
            )
        data = resp.get_json()
        assert "undefined" in data["log"]


# ---------------------------------------------------------------------------
# %PDF magic byte sanity check (compile returned bytes but not a valid PDF)
# ---------------------------------------------------------------------------

class TestPdfMagicByteCheck:
    def test_422_when_output_missing_pdf_magic(self, client):
        """If Tectonic returns success but output isn't a PDF, return 422."""
        with patch.object(
            server, "_compile_tex", return_value=(b"not a pdf", "weird log")
        ):
            resp = client.post(
                "/compile",
                json={"tex": GOOD_TEX},
                headers=_auth_headers(),
            )
        assert resp.status_code == 422
        data = resp.get_json()
        assert "magic" in data["error"].lower() or "pdf" in data["error"].lower()


# ---------------------------------------------------------------------------
# Health check
# ---------------------------------------------------------------------------

class TestHealthCheck:
    def test_healthz_returns_200(self, client):
        resp = client.get("/healthz")
        assert resp.status_code == 200

    def test_healthz_returns_ok_true(self, client):
        resp = client.get("/healthz")
        assert resp.get_json() == {"ok": True}


# ---------------------------------------------------------------------------
# _authorised helper (unit tests, no HTTP layer)
# ---------------------------------------------------------------------------

class TestAuthorisedHelper:
    def test_none_header_returns_false(self):
        assert server._authorised(None) is False

    def test_empty_string_returns_false(self):
        assert server._authorised("") is False

    def test_basic_scheme_returns_false(self):
        assert server._authorised("Basic dXNlcjpwYXNz") is False

    def test_correct_token_returns_true(self):
        assert server._authorised(f"Bearer {TEST_TOKEN}") is True

    def test_wrong_token_returns_false(self):
        assert server._authorised("Bearer wrong") is False

    def test_bearer_prefix_only_returns_false(self):
        assert server._authorised("Bearer ") is False


# ---------------------------------------------------------------------------
# M4: X-Page-Count header tests
# ---------------------------------------------------------------------------

class TestPageCountHeader:
    """M4: Verify that the X-Page-Count response header is set on successful
    compiles and that _count_pdf_pages works correctly.
    """

    def test_x_page_count_header_present_on_success(self, client):
        """A successful compile includes an X-Page-Count header when pages > 0."""
        # Build a fake PDF with two /Type /Page entries to simulate a 2-page doc.
        fake_pdf = b"%PDF-1.4\n/Type /Page\n/Type /Page\n%%EOF"
        with patch.object(server, "_compile_tex", return_value=(fake_pdf, "ok log")):
            resp = client.post(
                "/compile",
                json={"tex": GOOD_TEX},
                headers=_auth_headers(),
            )
        assert resp.status_code == 200
        assert "X-Page-Count" in resp.headers
        assert resp.headers["X-Page-Count"] == "2"

    def test_x_page_count_header_absent_when_count_is_zero(self, client):
        """If page count is 0 (unrecognised PDF structure), the header is omitted."""
        # A PDF with no /Type /Page entries.
        fake_pdf = b"%PDF-1.4\n%%EOF"
        with patch.object(server, "_compile_tex", return_value=(fake_pdf, "ok log")):
            resp = client.post(
                "/compile",
                json={"tex": GOOD_TEX},
                headers=_auth_headers(),
            )
        assert resp.status_code == 200
        assert "X-Page-Count" not in resp.headers

    def test_x_page_count_header_absent_on_compile_failure(self, client):
        """A 422 failure response must NOT carry an X-Page-Count header."""
        with patch.object(server, "_compile_tex", return_value=(None, FAKE_LOG)):
            resp = client.post(
                "/compile",
                json={"tex": BROKEN_TEX},
                headers=_auth_headers(),
            )
        assert resp.status_code == 422
        assert "X-Page-Count" not in resp.headers

    def test_x_page_count_matches_actual_page_entries(self, client):
        """Header value equals the count of /Type /Page entries in the PDF."""
        # 3 page entries.
        fake_pdf = b"%PDF-1.4\n/Type /Page\n/Type /Page\n/Type /Page\n%%EOF"
        with patch.object(server, "_compile_tex", return_value=(fake_pdf, "ok log")):
            resp = client.post(
                "/compile",
                json={"tex": GOOD_TEX},
                headers=_auth_headers(),
            )
        assert resp.status_code == 200
        assert resp.headers.get("X-Page-Count") == "3"


class TestCountPdfPages:
    """Unit tests for _count_pdf_pages without the HTTP layer."""

    def test_two_page_entries(self):
        pdf = b"/Type /Page\n/Type /Page\n"
        assert server._count_pdf_pages(pdf) == 2

    def test_one_page_entry(self):
        pdf = b"%PDF-1.4\n/Type /Page\n%%EOF"
        assert server._count_pdf_pages(pdf) == 1

    def test_no_page_entries_returns_zero(self):
        pdf = b"%PDF-1.4\n%%EOF"
        assert server._count_pdf_pages(pdf) == 0

    def test_type_page_with_no_space(self):
        """Both '/Type /Page' and '/Type/Page' should match."""
        pdf = b"/Type/Page\n"
        assert server._count_pdf_pages(pdf) == 1

    def test_empty_bytes_returns_zero(self):
        assert server._count_pdf_pages(b"") == 0

    def test_non_pdf_bytes_returns_zero(self):
        assert server._count_pdf_pages(b"hello world") == 0
