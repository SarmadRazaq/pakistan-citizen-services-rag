# Deploying the service

One API process per container, one Qdrant, one web frontend, on a single host. Chat and embeddings are hosted
(OpenAI API); only Tesseract OCR runs locally, so no GPU is needed.

For a public URL on AWS, follow "Deploy on AWS (one server)" below. It uses the same images, plus Caddy for
HTTPS. The numbered sections after it are the reference for configuring and running the stack on any host.

## Deploy on AWS (one server)

The whole stack (Qdrant, API, web app, and Caddy for HTTPS) runs with Docker Compose on one Lightsail or EC2
instance. One public origin serves the web app and the API docs:
- `https://<site>/` is the web app (its `/api/*` routes call the API from inside the server);
- `https://<site>/docs` is Swagger UI;
- `https://<site>/health/ready` is the readiness check.

Files: [docker-compose.public.yml](../docker-compose.public.yml) (adds Caddy and the trusted network) and
[docker/Caddyfile](../docker/Caddyfile).

### What it costs (approximate, check current prices before you start)

| Item | Approximate cost |
|---|---|
| Lightsail Linux instance, 4 GB RAM (reranker off) | about $24 a month |
| Lightsail instance, 8 GB RAM (to run the reranker on the CPU) | about $44 a month |
| EC2 instead (`t3.medium` 4 GB), plus disk and a public IPv4 address | about $30–35 a month |
| Domain | $0 with DuckDNS or sslip.io (below); about $13–15 a year for a `.com` on Route 53 |
| HTTPS certificate | $0 (Let's Encrypt, obtained by Caddy) |
| OpenAI | about $0.002 per question, so about $2 per 1,000 questions, plus about $0.10 once to embed the corpus |

New AWS accounts get free-plan credits that can cover a small instance for the grading period. Lightsail
plans include the disk, data transfer and a static IP. **Delete the instance after grading**, or it keeps
billing once the credits run out.

### The reranker: off on a 4 GB server

The local reranker needs a GPU, or about 8 GB of RAM to run slowly on the CPU, and the API image has no torch.
On a 4 GB server, run with `RERANKER_PROVIDER=none` (the compose default). The evaluation measured what that
costs ([EVAL.md](../EVAL.md), "Winner and what it means", 33 test questions):

| | Hybrid + reranker (local default) | Dense only, no reranker | Hybrid, no reranker |
|---|---|---|---|
| Answers the judge marks incorrect | 3 | 6 | 8 |
| Answerable questions refused | 6 | 0 | 0 |
| p50 latency | 10.5 s | 5.7 s | 5.4 s |

Without the reranker the deployment answers more often and faster, and is wrong about twice as often. State this
in the README next to the URL.

### Steps

1. **Create the server.** In the Lightsail console: Linux/Unix, Ubuntu 24.04 LTS, the 4 GB plan. Attach a static
   IP. In the instance's Networking tab, allow TCP 22 (SSH), 80 and 443.
2. **Get a hostname.** Either:
   - DuckDNS (free): sign in at duckdns.org, create a subdomain such as `citizen-rag`, and set it to the static
     IP. The site is `citizen-rag.duckdns.org`.
   - sslip.io (free, nothing to register): the site is the IP with dashes, e.g. `13-233-1-2.sslip.io`.
3. **Install Docker** on the server (SSH in as `ubuntu`):
   ```bash
   curl -fsSL https://get.docker.com | sudo sh
   sudo usermod -aG docker ubuntu && exit   # log in again so the group applies
   ```
   On 4 GB, add swap so building the web app does not run out of memory:
   ```bash
   sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
   ```
4. **Get the code and the data.** On the server: `git clone https://github.com/SarmadRazaq/pakistan-citizen-services-rag.git`.
   The raw corpus and the evaluation results are not in git, so copy them from your machine (PowerShell):
   ```powershell
   scp -r corpus ubuntu@<static-ip>:~/pakistan-citizen-services-rag/
   scp -r evals/results ubuntu@<static-ip>:~/pakistan-citizen-services-rag/evals/
   ```
5. **Configure.** `cp .env.example .env`, then set at least (put the OpenAI key in yourself, on the server only):
   ```
   APP_ENV=prod
   OPENAI_API_KEY=sk-...
   JWT_SECRET=<python3 -c "import secrets; print(secrets.token_urlsafe(48))">
   SITE_ADDRESS=citizen-rag.duckdns.org
   CORS_ORIGINS=https://citizen-rag.duckdns.org
   COOKIE_SECURE=1
   LOG_QUESTION_TEXT=false
   RERANKER_PROVIDER=none
   ```
   Keep `EVAL_OVERRIDES_ENABLED` unset. `FORWARDED_ALLOW_IPS` is set by `docker-compose.public.yml` to the
   stack's private network, so the API's per-IP rate limits see each visitor (Caddy sets `X-Forwarded-For`,
   and the web app passes it on).
6. **Start.**
   ```bash
   docker compose -f docker-compose.yml -f docker-compose.public.yml --profile api up -d --build
   ```
   The first build takes several minutes. Caddy gets the HTTPS certificate on the first request to the site.
7. **Create the admin** (the password is prompted):
   ```bash
   docker compose -f docker-compose.yml -f docker-compose.public.yml --profile api exec api python scripts/create_admin.py admin@example.org
   ```
8. **Seed the official corpus** inside the API container, with the copied corpus mounted:
   ```bash
   docker compose -f docker-compose.yml -f docker-compose.public.yml --profile api run --rm \
     -v "$PWD/corpus:/srv/corpus:ro" api python scripts/seed_corpus.py
   ```
9. **Check.** Open `https://<site>/` and ask a question. Check `https://<site>/docs` and
   `https://<site>/health/ready`. Then add the URL to the README.
10. **Cap the spend.** In the OpenAI dashboard, set a monthly budget for the project's key (Settings, Limits). The
    site is public and anyone can chat as a guest; the app's rate limits slow abuse but do not cap your bill.

### After grading

- Stop and **delete** the instance, release the static IP, and delete any snapshots, so nothing keeps billing.
- Revoke the OpenAI key used on the server, or rotate it ("Rotating secrets" below).

## Prerequisites

- Docker with Compose v2.
- An OpenAI API key with credit (starts with `sk-`).
- A reverse proxy for TLS (Caddy, nginx, Traefik) on the host.

## 1. Configure

```bash
cp .env.example .env
```

Set at least these in `.env` (the API refuses to start in `prod` otherwise, and lists every problem):

```
APP_ENV=prod
OPENAI_API_KEY=sk-...                   # chat and embeddings; or LLM_API_KEY for chat, see "Model setup" below
JWT_SECRET=<python -c "import secrets; print(secrets.token_urlsafe(48))">   # >= 32 chars
CORS_ORIGINS=https://rag.example.org      # no *
LOG_QUESTION_TEXT=false
COOKIE_SECURE=1
FORWARDED_ALLOW_IPS=127.0.0.1             # address(es) of your reverse proxy
```

Leave `EVAL_OVERRIDES_ENABLED` unset (false) in production: it makes `/ask` and `/search` honour the
`X-Eval-Config` header (dense-only, no rerank, another generation model) for admin callers, and exists only
for the evaluation harness.

Use `QDRANT_API_KEY` (and `QDRANT_URL`) only for Qdrant Cloud; compose sets `QDRANT_URL` for the bundled Qdrant.

## 2. Check the models

```bash
python scripts/check_models.py --probe
```

Confirms the key and that each configured model id exists on the configured endpoint, probes the OpenAI embeddings at the configured dimension and reports whether the local reranker can run; skipped ones are listed.

## 3. Start

```bash
docker compose --profile api up -d --build
```

This starts `qdrant`, `api` (127.0.0.1:8000) and `web` (127.0.0.1:3000). The API image bakes the BGE-M3
tokenizer, so no Hugging Face download happens at runtime.

## 4. Create the admin

Interactive: the password is prompted, never passed as an argument.

```bash
docker compose --profile api exec api python scripts/create_admin.py admin@example.org
```

Add `-it` (`docker compose --profile api exec -it api ...`) if your Compose version does not allocate a TTY by
default. Use `--demote` to remove the role.

## 5. Seed the Official corpus

After `scripts/collect_corpus.py` has produced `corpus/raw` and `corpus/manifest.csv`:

```bash
.venv/Scripts/python scripts/seed_corpus.py            # Windows; use python on Linux
```

It is idempotent: re-running reports unchanged, replaced and new documents. It writes through the normal ingestion
path to the same database and Qdrant, so run it where the data stores are reachable (point `QDRANT_URL` at
`http://127.0.0.1:6333`, and `DATABASE_URL` at the SQLite file in the `api_data` volume or run it inside the
container with the corpus mounted).

## Health

- `GET /health/live`: process is up (used by the container healthcheck).
- `GET /health/ready`: Qdrant and the LLM endpoint (`llm_api`) are reachable, plus `openai_embeddings` when `EMBEDDING_PROVIDER=openai`; 503 otherwise. Ollama is optional.

## Model setup (OpenAI)

Chat runs on `gpt-4.1-mini` and `gpt-4o-mini`, the judge on `gpt-4o`, and embeddings on
`text-embedding-3-large` (requested at 1024 dimensions, which is the Qdrant collection size). One OpenAI key
serves all of it. The reranker is a local BGE model (`RERANKER_PROVIDER=local`, needs a GPU) or is switched
off (`none`: retrieval gates on dense similarity, as in the `rerank=false` eval override; re-tune `TAU_KEEP` /
`TAU_REFUSE`). The Docker image has no torch or GPU, so compose defaults the container to
`RERANKER_PROVIDER=none`. Prompt-injection screening is by the heuristic input guards and the output checks.

```
LLM_BASE_URL=https://api.openai.com/v1
OPENAI_API_KEY=sk-...        # used for chat and embeddings while LLM_BASE_URL is OpenAI's
EMBEDDING_PROVIDER=openai
RERANKER_PROVIDER=none       # in the container; local on a GPU machine
```

The full block (models, prices, rate limit) is in `.env.example`. `LLM_BASE_URL` and `LLM_API_KEY` select the
chat endpoint, and `LLM_API_KEY` wins over `OPENAI_API_KEY` for chat. `APP_ENV=prod` requires the LLM key and, with
`EMBEDDING_PROVIDER=openai`, an OpenAI key (it may be the same key). OpenAI usage is billed, so `cost_usd` counts
it (set `MODEL_PRICES`). Switching embedding provider changes the vectors: use a new collection and re-seed.

## TLS

Terminate TLS in a reverse proxy on the host and forward to `127.0.0.1:3000` (web) and, if the API is public,
`127.0.0.1:8000`. Send `X-Forwarded-For` and `X-Forwarded-Proto`, and list the proxy address in
`FORWARDED_ALLOW_IPS`, or rate limits will see the proxy as the only client. In `prod` the API adds
`Strict-Transport-Security`; keep `COOKIE_SECURE=1`.

## Backups

State lives in two Docker volumes: `api_data` (SQLite database and uploaded files) and `qdrant_storage` (vectors).
Stop the stack (or snapshot the volumes) and archive both, for example:

```bash
docker compose --profile api stop api web
docker run --rm -v <project>_api_data:/v -v "$PWD":/b alpine tar czf /b/api_data.tgz -C /v .
docker run --rm -v <project>_qdrant_storage:/v -v "$PWD":/b alpine tar czf /b/qdrant_storage.tgz -C /v .
docker compose --profile api start api web
```

The Qdrant index can be rebuilt by re-ingesting, but the SQLite database and uploads cannot.

## Scaling

Run exactly one API process per container (the Dockerfile pins `--workers 1`). Document locks, ingestion jobs and
rate limits are in process memory. Do not raise workers or replicas of `api` without moving that state out first.

Large uploads (above `SYNC_INGEST_MAX_MB` or `SYNC_INGEST_MAX_PAGES`) are ingested by background jobs inside the API
process (`BACKGROUND_INGEST_WORKERS` at a time, `BACKGROUND_INGEST_QUEUE_MAX` in flight). A graceful stop marks running
jobs FAILED ("interrupted"). A crash or kill mid-job leaves the document PROCESSING (or UPDATING) until the ISSUE-012
reconciler exists; delete and re-upload it.

## Rotating secrets

- `JWT_SECRET`: change it in `.env` and `docker compose --profile api up -d api`. All sessions are invalidated.
- `OPENAI_API_KEY` / `LLM_API_KEY`, `QDRANT_API_KEY`: update `.env`, recreate `api` the same way, then revoke the old key.
