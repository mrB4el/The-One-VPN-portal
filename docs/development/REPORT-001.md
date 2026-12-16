# Отчёт по завершённым этапам (формат ТЗ §26)

**Дата:** 2026-12-16 (UTC+7) · **Ветка:** `develop` · **HEAD:** `bcdd767`
**Охват:** этапы 1–2 (серверная основа, hardening SEC-001…014, multi-OIDC, identity linking, исправления REVIEW-001…003).

## 1. Что реализовано

- **Основа:** pnpm-workspace monorepo, `apps/server` (fastify 5, prisma 6, openid-client 6, jose 6, zod 3, vitest 2); Docker multi-stage, контейнер api — non-root (uid 1000); compose: `postgres`, `migrate`, `db-init`, `api`.
- **OIDC:** authorization code + PKCE; проверка JWS-подписи ID-token через JWKS (defense-in-depth, `enableNonRepudiationChecks`); multi-OIDC: primary + `linkOnly`-вторичные IdP, реестр провайдеров, изоляция клиентов и неоднозначные issuer отклоняются.
- **Identity/Directory:** модели `ExternalIdentity` и `DirectoryStatus` (ACTIVE/DISABLED/DELETED/UNKNOWN); фоновый опрос (poll 300s / retry 30s / TTL 900s, watermark против отката статуса); directory-veto запрещает VPN-доступ; сессии отзываются на события каталога, включая непрерывность просрочки свежести (REVIEW-003 №1).
- **Identity linking:** двойной proof (owner + target), подписанный preview, явное подтверждение, confirm/unlink, атомарный отзыв сессий, аудит всех исходов.
- **Сессии:** provenance входа (`sourceIssuer`/`sourceRevision` + миграция) — cookie вторичного IdP отзывается при ротации/удалении источника; сериализованный logout (блокировка владельца, затем сессии, ровно один аудит); общий путь аудита отказа (REVIEW-003 №2/№6/№7).
- **Graph-адаптер:** проверка членства в группах `checkMemberGroups` батчами ≤20; неполный ответ / `@odata.nextLink` / ошибка → fail-closed `UNKNOWN` (REVIEW-003 №3).
- **Роли БД:** `portal` (owner), `portal_migrator`, `portal_runtime` — минимальные grants, новые объекты приватны по умолчанию; проверено отказом runtime-роли на DML-запреты.
- **Hardening:** SEC-001…014 — CSRF-гарды, строгие rate limits, аудит-события, outbox, идемпотентность, отказ-ветки без скрытия ошибок backend.

## 2. Какие файлы изменены

Полная история — `git log --stat` (6 коммитов):

| Коммит | Что |
|---|---|
| `62a3bea` | initial — qwen4 generated |
| `48c052b` | ChatGPT 6.3-astra improved |
| `1080ee9` | ChatGPT 6.3-astra approved (hardening, stage 1) |
| `89e7cea` | drafts — stage 2 (multi-OIDC, external identity, directory status, identity link) + REVIEW-001…003 |
| `bcdd767` | Qwen4 updates — фиксы REVIEW-003 (№2/№3/№5/№6/№7) + регрессии + PROGRESS |

Ключевые зоны: `apps/server/src/{routes,services,providers,auth,plugins}/`, `apps/server/prisma/`, `apps/server/test/`, `scripts/`, `docs/`.

## 3. Какие API/schema добавлены

**HTTP API:**

- `GET /healthz`
- `GET /auth/login?provider=…`, `GET /auth/callback` (на провайдера)
- `POST /auth/logout`
- `GET /api/me`, `GET /api/me/access`
- `POST /api/me/identities/{link|unlink|confirm}` (CSRF + strict rate limit)
- `GET /api/admin/{users,users/:id,jobs,audit}`
- `POST /api/admin/users/:id/{block,unblock,resync}`, `POST /api/admin/reconcile`

**Prisma-модели (12):** `User`, `ExternalIdentity`, `Group`, `UserGroup`, `Backend`, `BackendUser`, `VpnDevice`, `ResyncReceipt`, `SyncJob`, `AuditEvent`, `Session`, `AuthFlow`.

## 4. Какие миграции нужны

7 миграций (применяются `migrate`-контейнером и test global-setup):

1. `20261216041708_init`
2. `20261216084000_outbox`
3. `20261216100000_auth_policy`
4. `20261216110000_external_identity`
5. `20261216120000_directory_status`
6. `20261216123000_identity_link`
7. `20261216130000_session_source` (`Session.sourceIssuer`, `Session.sourceRevision`, nullable — легаси-сессии не ломаются)

Upgrade-сценарий (легаси-схема init+outbox → все 7) проверен compose-smoke `--upgrade`: данные, назначения и подписки сохранены.

## 5. Какие тесты выполнены и их результат

- **Vitest:** 190/190 · 18/18 файлов (PostgreSQL 16, одноразовый). Хронология: 69 → 73 → 83 → 92 → 97 → 118 (REVIEW-002) → 180 (stage 2) → **190** (REVIEW-003).
- **Typecheck:** `pnpm exec tsc --noEmit` — exit 0. **Build:** `pnpm build` — exit 0.
- **Compose smoke `--upgrade`:** SMOKE OK — api uid 1000, миграции **7/7**, legacy-данные сохранены, runtime link/unlink, directory veto, denied-DML, рестарт со стабильными миграциями, `/healthz` ok, `/api/me` 401.
- REGRESSION-тесты на каждый фикс REVIEW-003 добавлены вместе с правками (требование §25).

## 6. Ручные шаги оператору

1. **Authentik:** выбрать **asymmetric (certificate)** ключевую пару (RS256/ES256) для провайдера — симметричный HMAC-ключ не публикует публичную половину в JWKS, и проверка подписи невозможна (см. PROGRESS §4.1).
2. **Entra ID:** работает из коробки (JWKS с ротацией ключей).
3. **Env:** заполнить из `.env.example`: `POSTGRES_PASSWORD`, `MIGRATOR_PASSWORD`, `RUNTIME_PASSWORD`, `PUBLIC_URL`, `OIDC_ISSUER_URL`, `OIDC_CLIENT_ID` + секреты, `OIDC_EXTRA_PROVIDERS`, `DIRECTORY_POLL_SECONDS`/`DIRECTORY_RETRY_SECONDS`/`DIRECTORY_TTL_SECONDS`; `OIDC_ALLOW_INSECURE=true` — только для dev.
4. **Grants:** контейнеры `db-init`/`migrate` применяют `scripts/postgres-init.sql` и `scripts/postgres-grants.sql` — отдельно ничего вручную не нужно.
5. **Тесты:** запускать из **Git Bash** (`bash scripts/test-wsl.sh`) — в WSL-дистрибутиве нет `docker`.

## 7. Известные ограничения

- **Worker и адаптеры панелей не реализованы:** админ-эндпоинты создают `SyncJob` (PENDING), обработчик отсутствует. Главный критерий ТЗ §27 (обрыв существующей CSQTT-сессии при удалении сотрудника в SSO) **не проверен вживую**.
- **Нет фронтенда:** REVIEW-003 №4 — POST с CSRF-заголовком получает 303, callback возвращает JSON; для браузера это известное ограничение серверного прототипа.
- **Реальные IdP/staging не проверены:** только локально подписанные issuer и одноразовые БД.
- **Graph `allowedGroups`:** должны содержать object-id групп Graph (не отображаемые имена) — иначе членство никогда не совпадёт и всё будет `DISABLED` (fail-closed).
- Отдельного lint-скрипта у сервера нет.

## 8. Следующий безопасный этап

1. **Worker + adapter** по контракту §9: обработка `SyncJob`/outbox (provision, revoke, resync) — разблокирует живую проверку §27.
2. **Staging с двумя IdP** (Entra ID + authentik с certificate-ключом) и ограниченный population через `linkOnly`.
3. **UI proof/confirmation** (и заодно закрыть №4: единый формат ответа для браузерных POST).
4. После этого — релизная готовность к деплою.