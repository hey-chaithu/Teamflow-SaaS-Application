# TeamFlow — Multi-Tenant B2B SaaS Platform

## 1. Project Overview

**TeamFlow** is a production-grade multi-tenant B2B SaaS application built around a stateless **Modular Monolith** architecture. It allows companies to create isolated tenant organizations, invite team members with role-based access control (RBAC), manage organization-scoped projects and tasks, issue SHA-256 hashed API keys, enforce distributed rate limiting, deliver HMAC-SHA256 signed webhooks with bounded exponential backoff retries, track API usage telemetry, and maintain immutable security audit logs.

---

## 2. Production Architecture

```mermaid
graph TD
    Client[Client / Admin Dashboard / API Consumer] --> Nginx[Nginx Reverse Proxy & Load Balancer]
    Nginx --> API1[FastAPI Instance 1]
    Nginx --> API2[FastAPI Instance 2]
    Nginx --> API3[FastAPI Instance 3]
    API1 --> PG[(PostgreSQL / Zero-Trust Store)]
    API2 --> PG
    API3 --> PG
    API1 --> Redis[(Redis Shared State & Rate Limiter)]
    API2 --> Redis
    API3 --> Redis
    Redis --> Celery1[Celery Worker 1]
    Redis --> Celery2[Celery Worker 2]
    Celery1 --> PG
    Celery2 --> PG
    Celery1 --> WebhookDest[Customer Webhook Endpoint]
```

---

## 3. Technology Stack

- **Backend**: Python 3.12+, FastAPI, Pydantic v2, SQLAlchemy 2.x (AsyncEngine + Connection Pool), Alembic, Redis, Celery, Pytest, httpx
- **Security & Auth**: Argon2id password hashing, short-lived JWT access tokens + rotated refresh tokens, SHA-256 API key hashing (`tf_live_...`), HMAC-SHA256 webhook signatures (`X-TeamFlow-Signature`)
- **Infrastructure**: Docker, Docker Compose (`docker compose up --scale api=3`), Nginx round-robin/least-conn reverse proxy
- **Interactive Control Plane**: React 19, TypeScript, Tailwind CSS, Firebase Zero-Trust Persistence

---

## 4. Multi-Tenancy & RBAC Flow

Every organization-owned resource contains `organization_id` (`orgId`). Every request passes through the strict dependency chain:

```text
Authentication -> Organization Membership -> Role Lookup -> Permission Check -> Tenant Ownership -> Service
```

### Roles & Permissions

| Role | Granted Permissions |
| :--- | :--- |
| `OWNER` | `organization:read`, `organization:update`, `member:invite`, `member:remove`, `project:*`, `task:*`, `api_key:*`, `webhook:*`, `audit:read`, `usage:read` |
| `ADMIN` | `organization:read`, `organization:update`, `member:invite`, `member:remove`, `project:*`, `task:*`, `api_key:*`, `webhook:*`, `audit:read`, `usage:read` |
| `MEMBER` | `organization:read`, `project:create`, `project:read`, `project:update`, `task:create`, `task:read`, `task:update`, `api_key:read`, `usage:read` |
| `VIEWER` | `organization:read`, `project:read`, `task:read` |

---

## 5. Distributed Redis Rate Limiting & Webhook Reliability

- **Rate Limiting**: Shared sliding-window counter in Redis (`rl:{identifier}:{minute_window}`). Authenticated users are limited to `100 req/min` and API keys to `60 req/min`, returning `429 Too Many Requests` with `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `X-RateLimit-Reset` headers.
- **Webhook Retries**: Outgoing webhooks are queued via Celery and signed using HMAC-SHA256 (`X-TeamFlow-Signature`). Failed deliveries retry at **5 seconds** (Attempt 2) and **30 seconds** (Attempt 3) before transitioning to `DEAD_LETTER`.
