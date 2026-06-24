# compile-service

Stateless Tectonic LaTeX compile service for ResuTailor.
Runs as a scale-to-zero Cloud Run container.

## Contract

```
POST /compile
Authorization: Bearer <COMPILE_SERVICE_TOKEN>
Content-Type: application/json
Body: { "tex": "<full LaTeX source>" }

Success → 200 application/pdf   (raw PDF bytes, begins with %PDF)
Failure → 422 application/json  { "error": "...", "log": "<Tectonic output>" }
Auth     → 401                   (empty body — no token detail leaked)
Invalid  → 400 / 413             (validation error)
```

`GET /healthz` → `{"ok": true}` — Cloud Run liveness probe.

## Language choice

Python + Flask. Rationale: Tectonic is invoked as a subprocess; Python's
`subprocess` module handles that trivially and `secrets.compare_digest` (via
`hmac.compare_digest` on SHA-256 digests) gives constant-time bearer-token
comparison without extra dependencies. Flask adds ~2 MB and nothing else.
A Node.js alternative offers no meaningful advantage for this use case.

## Bundle / cold-start approach

Tectonic fetches its TeX package bundle (~100 MB compressed) on first use.
In a scale-to-zero environment every cold container starts fresh, so the
bundle is baked INTO the image at Docker build time (see `Dockerfile` —
the `RUN tectonic … /tmp/prime/prime.tex` step).

The primed document exercises the package set most LaTeX resumes use:
`article` class, `geometry`, `hyperref`, `enumitem`, `fontenc`, `inputenc`,
`xcolor`, `microtype`, `titlesec`, `fancyhdr`, `parskip`, `multirow`,
`booktabs`, `tabularx`, `amsmath`, `amssymb`.

Runtime compilations pass `--only-cached` — no network access at request
time, cold starts are fast (no bundle fetch).

Trade-off: if a user's resume uses a package not in the primed set, the
request returns 422 with the Tectonic log. The M6 repair loop surfaces
a clean error to the user. A v2 enhancement could widen the primed set or
switch to on-demand fetch (remove `--only-cached`).

## Local verification (no Docker required)

These commands verify the server logic without a container.
Tectonic does not need to be installed locally — `_compile_tex` is mocked.

```sh
# Install deps (one-time)
pip3 install flask pytest --break-system-packages

# Run unit tests (28 tests — covers auth, validation, success, 422, magic bytes)
COMPILE_SERVICE_TOKEN=test-token-for-pytest \
  python3 -m pytest compile-service/tests/test_server.py -v

# Run the Next.js-layer compile client tests (38 tests total, 23 for M2)
npm test
```

## Container verification (requires Docker)

Build and run the container locally to perform end-to-end verification:

```sh
# Build
docker build -t resutailor-compile-service ./compile-service

# Run (substitute a real token)
docker run --rm -p 8080:8080 \
  -e COMPILE_SERVICE_TOKEN=my-local-test-token \
  resutailor-compile-service

# In another terminal:

# 1. Known-good .tex → assert 200 and %PDF magic bytes
curl -s -X POST http://localhost:8080/compile \
  -H "Authorization: Bearer my-local-test-token" \
  -H "Content-Type: application/json" \
  -d "{\"tex\": $(cat compile-service/tests/good.tex | python3 -c 'import json,sys; print(json.dumps(sys.stdin.read()))')}" \
  -o /tmp/out.pdf -w "%{http_code}" \
  && echo "" \
  && python3 -c "
f = open('/tmp/out.pdf','rb')
magic = f.read(4)
f.close()
assert magic == b'%PDF', f'Expected %PDF, got {magic!r}'
print('PASS: response starts with %PDF')
"

# 2. Broken .tex → assert 422 and non-empty log
curl -s -X POST http://localhost:8080/compile \
  -H "Authorization: Bearer my-local-test-token" \
  -H "Content-Type: application/json" \
  -d "{\"tex\": $(cat compile-service/tests/broken.tex | python3 -c 'import json,sys; print(json.dumps(sys.stdin.read()))')}" \
  -w "\nHTTP %{http_code}\n" \
  | python3 -c "
import sys, json
lines = sys.stdin.read().splitlines()
http_line = [l for l in lines if l.startswith('HTTP ')][0]
body = '\n'.join(l for l in lines if not l.startswith('HTTP '))
assert '422' in http_line, f'Expected 422, got: {http_line}'
data = json.loads(body)
assert 'log' in data and len(data['log']) > 0, 'Missing non-empty log'
print('PASS: broken tex → 422 + non-empty log')
"

# 3. Missing/wrong bearer token → 401
curl -s -o /dev/null -w "%{http_code}" \
  -X POST http://localhost:8080/compile \
  -H "Authorization: Bearer wrong-token" \
  -H "Content-Type: application/json" \
  -d '{"tex": "hello"}' \
  | python3 -c "
import sys
code = sys.stdin.read().strip()
assert code == '401', f'Expected 401, got {code}'
print('PASS: wrong token → 401')
"

curl -s -o /dev/null -w "%{http_code}" \
  -X POST http://localhost:8080/compile \
  -H "Content-Type: application/json" \
  -d '{"tex": "hello"}' \
  | python3 -c "
import sys
code = sys.stdin.read().strip()
assert code == '401', f'Expected 401, got {code}'
print('PASS: missing token → 401')
"
```

## Deploy to Cloud Run (DO NOT execute — Varun authorises)

Cloud Run project, region, and service name are placeholders — fill in
before running.

```sh
# One-time: create the secret (run once, then reference by name)
echo -n "$(openssl rand -hex 32)" | \
  gcloud secrets create COMPILE_SERVICE_TOKEN \
    --data-file=- \
    --project=YOUR_GCP_PROJECT

# Build and push the image to Artifact Registry
gcloud builds submit ./compile-service \
  --tag us-central1-docker.pkg.dev/YOUR_GCP_PROJECT/resutailor/compile-service:latest \
  --project=YOUR_GCP_PROJECT

# Deploy to Cloud Run
gcloud run deploy resutailor-compile-service \
  --image us-central1-docker.pkg.dev/YOUR_GCP_PROJECT/resutailor/compile-service:latest \
  --region us-central1 \
  --platform managed \
  --no-allow-unauthenticated \
  --min-instances=0 \
  --max-instances=10 \
  --concurrency=4 \
  --memory=1Gi \
  --cpu=1 \
  --timeout=180 \
  --set-secrets="COMPILE_SERVICE_TOKEN=COMPILE_SERVICE_TOKEN:latest" \
  --project=YOUR_GCP_PROJECT
```

`**--min-instances=0` is mandatory** — this is the scale-to-zero guarantee.
Never set it to 1 or higher (PLAN.md cost invariant).

### Environment variables the deployed container needs


| Var                     | Where it comes from                 |
| ----------------------- | ----------------------------------- |
| `COMPILE_SERVICE_TOKEN` | Cloud Run secret (see above)        |
| `PORT`                  | Injected automatically by Cloud Run |


Optional overrides (sensible defaults are set in `server.py`):


| Var               | Default          | Purpose                         |
| ----------------- | ---------------- | ------------------------------- |
| `MAX_TEX_BYTES`   | `5242880` (5 MB) | Max accepted tex payload        |
| `COMPILE_TIMEOUT` | `120`            | Tectonic subprocess timeout (s) |
| `TECTONIC_BIN`    | `tectonic`       | Path to Tectonic binary         |


### App-side env vars (set in Vercel / local .env)

```
COMPILE_SERVICE_URL=https://resutailor-compile-service-HASH-uc.a.run.app
COMPILE_SERVICE_TOKEN=<same value as the secret above>
```

These are already in the validated server schema (`lib/env.schemas.ts`).

### `--no-allow-unauthenticated` note

The `--no-allow-unauthenticated` flag means only authenticated GCP principals
can invoke the URL at the Cloud Run IAM layer.  For the Vercel app to call it,
either:

- Grant the Vercel service account `roles/run.invoker` on this Cloud Run
service, OR
- Switch to `--allow-unauthenticated` and rely solely on the bearer token
for security (acceptable if the token is strong and rotated).

Bearer-token-only (`--allow-unauthenticated`) is simpler for v1. Choose
before deploying.