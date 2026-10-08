# TeamFlow — Production Multi-Tenant B2B SaaS Platform

TeamFlow is a production-grade, horizontally scalable **B2B SaaS Modular Monolith** built with **Python 3.12, FastAPI, SQLAlchemy 2.x, PostgreSQL, Redis, Celery, Nginx, and React + TypeScript**.

It demonstrates how a real multi-tenant SaaS backend is architected, secured, load-balanced, and operated without premature microservice complexity.

---

## 1. Architecture Overview

```mermaid
graph TD
    Client[Client / React Dashboard / API Consumer] --> Nginx[Nginx Reverse Proxy & Load Balancer]
    Nginx --> API1[FastAPI Instance 1]
    Nginx --> API2[FastAPI Instance 2]
    Nginx --> API3[FastAPI Instance 3]
    API1 --> PG[(PostgreSQL 16)]
    API2 --> PG
    API3 --> PG
    API1 --> Redis[(Redis 7 Shared State)]
    API2 --> Redis
    API3 --> Redis
    Redis --> Celery1[Celery Worker 1]
    Redis --> Celery2[Celery Worker 2]
    Celery1 --> PG
    Celery2 --> PG
    Celery1 --> CustomerWebhook[Customer Webhook Endpoint]
```

### Request Flow

```text
Router -> Authentication -> Organization Membership -> Role -> Permission -> Tenant Ownership -> Service -> Database
```

---

## 2. Technology Stack

| Layer | Technology | Purpose |
| :--- | :--- | :--- |
| **API Framework** | Python 3.12+, FastAPI, Pydantic v2 | Async REST API, OpenAPI `/docs` & `/redoc`, strict schema validation |
| **Database & ORM** | PostgreSQL 16, SQLAlchemy 2.x (`AsyncEngine`), Alembic | Relational multi-tenant persistence, connection pooling, schema migrations |
| **Shared State & Rate Limiting** | Redis 7 | Distributed sliding/fixed-window rate limiting across all FastAPI instances |
| **Background Jobs** | Celery + Redis | Asynchronous webhook delivery with exponential backoff & usage logging |
| **Authentication & Crypto** | Argon2id, PyJWT, SHA-256, HMAC-SHA256 | Password hashing, short-lived JWTs, refresh token rotation, API key hashing |
| **Reverse Proxy** | Nginx 1.27 | Load balancing (`least_conn`), passive health failover, security headers |
| **Frontend Control Plane** | React 19, TypeScript, Tailwind CSS, Vite | Interactive multi-tenant workspace, RBAC tester, API gateway & webhook console |
| **Testing** | Pytest, `pytest-asyncio`, `httpx` | Automated verification of tenant isolation, RBAC, auth, rate limits, and webhooks |

---

## 3. Repository Structure

```text
teamflow/
├── backend/
│   ├── app/
│   │   ├── main.py                # FastAPI application factory & lifespan management
│   │   ├── core/
│   │   │   ├── config.py          # Environment configuration (Pydantic Settings)
│   │   │   ├── database.py        # SQLAlchemy 2.x AsyncEngine & connection pool
│   │   │   ├── security.py        # Argon2id, JWT, SHA-256 refresh & API key hashing
│   │   │   ├── redis.py           # Distributed Redis rate limiter
│   │   │   ├── logging.py         # Structured JSON logging with X-Request-ID
│   │   │   ├── exceptions.py      # Consistent structured error handlers
│   │   │   └── celery_app.py      # Celery broker & worker configuration
│   │   ├── auth/                  # Register, login, refresh rotation, RBAC dependencies
│   │   ├── organizations/         # Multi-tenant organization CRUD & atomic provisioning
│   │   ├── members/               # Organization membership & role management
│   │   ├── projects/              # Organization-scoped project CRUD & pagination
│   │   ├── tasks/                 # Dual-verified project tasks (TODO, IN_PROGRESS, DONE)
│   │   ├── api_keys/              # SHA-256 API key lifecycle & /public-api/projects
│   │   ├── usage/                 # API usage telemetry & summary aggregation
│   │   ├── webhooks/              # Outgoing webhooks, HMAC signing, Celery retry worker
│   │   ├── audit/                 # Immutable security audit logging (restricted to audit:read)
│   │   └── health/                # /health/live and /health/ready probes
│   ├── migrations/                # Alembic migration environment & initial schema
│   ├── tests/                     # Pytest async test suite
│   ├── alembic.ini
│   ├── Dockerfile
│   ├── pyproject.toml
│   └── requirements.txt
├── nginx/
│   └── nginx.conf                 # Upstream load balancer & security headers
├── src/                           # React + TypeScript Admin Dashboard & Control Plane
├── docker-compose.yml             # Complete multi-container production stack
└── .env.example                   # Environment template (no secrets committed)
```

---

## 4. Multi-Tenancy & RBAC Matrix

Every tenant-owned table (`projects`, `tasks`, `api_keys`, `webhooks`, `webhook_deliveries`, `usage_records`, `audit_logs`) contains an indexed `organization_id` foreign key.

A user can belong to multiple organizations with a distinct role in each organization via `organization_members`.

| Role | Granted Permissions |
| :--- | :--- |
| **OWNER** | `organization:read`, `organization:update`, `member:invite`, `member:remove`, `project:*`, `task:*`, `api_key:*`, `audit:read`, `usage:read` |
| **ADMIN** | `organization:read`, `organization:update`, `member:invite`, `member:remove`, `project:*`, `task:*`, `api_key:*`, `audit:read`, `usage:read` |
| **MEMBER** | `organization:read`, `project:create`, `project:read`, `project:update`, `task:create`, `task:read`, `task:update`, `api_key:read`, `usage:read` |
| **VIEWER** | `organization:read`, `project:read`, `task:read` |

---

## 5. Running with Docker Compose & Horizontal Scaling

Start the complete stack (Nginx, 3 FastAPI instances, 2 Celery workers, PostgreSQL 16, Redis 7):

```bash
cp .env.example .env
docker compose up --build --scale api=3
```

Run Alembic database migrations:

```bash
docker compose exec api alembic upgrade head
```

Run the automated Pytest suite:

```bash
docker compose exec api pytest -v
```

---

## 6. Definition of Done Verification

- [x] User registration, login, Argon2id hashing, short-lived JWT, and refresh token rotation work
- [x] Multi-tenant organizations and atomic `OWNER` provisioning work
- [x] Multiple organizations per user and strict cross-tenant isolation (`organization_id`) work
- [x] RBAC roles (`OWNER`, `ADMIN`, `MEMBER`, `VIEWER`) and `require_permission(...)` dependencies work
- [x] Projects and dual-verified Tasks CRUD with pagination (`limit <= 100`) work
- [x] One-time raw API keys (`tf_live_...`) with SHA-256 `key_hash` storage and `/public-api/projects` authentication work
- [x] Distributed Redis rate limiting (`100 req/min` users, `60 req/min` API keys) with `429 Too Many Requests` and `X-RateLimit-*` headers works
- [x] Outgoing webhooks signed with `HMAC-SHA256` (`X-TeamFlow-Signature`), `Idempotency-Key` deduplication, and Celery retries (`5s -> 30s -> DEAD_LETTER`) work
- [x] Usage tracking (`/usage`, `/usage/summary`) and immutable security Audit Logs (`/audit-logs`) work
- [x] `/health/live` and `/health/ready` health checks, Nginx load balancing, and structured JSON logging (`request_id`) work
