# Несколько OIDC-провайдеров — этап 2а

Основной `default` использует прежние `OIDC_*`, `VPN_ALLOWED_GROUPS`, `GROUP_ROLE_MAP` и `/auth/callback`. Дополнительные провайдеры используют тот же OIDC-клиент, но отдельные экземпляры, discovery, JWKS и правила. Для самого выбора провайдера миграция не нужна. Начиная с этапа 2б обязательна [миграция ExternalIdentity](external-identity.md).

Пример `.env` при основном Authentik и дополнительном Entra ID (замените tenant, client и ID группы):

```dotenv
OIDC_EXTRA_PROVIDERS='[{"id":"office","issuer":"https://login.microsoftonline.com/TENANT-ID/v2.0","clientId":"CLIENT-ID","clientSecretRef":"OIDC_SECRET_OFFICE","allowedGroups":"GROUP-ID"}]'
```

В Compose укажите в `compose.override.yaml` только нужные ссылки, передайте файл вместе с `docker-compose.yml` через `-f` для всех команд. Не передавайте API весь `.env`: там есть доступ администратора БД.

```yaml
services:
  api:
    environment:
      OIDC_SECRET_OFFICE: "${OIDC_SECRET_OFFICE:?Set OIDC_SECRET_OFFICE}"
```

- Вход: `GET /auth/login` или `GET /auth/login?provider=office`. Неверный или повторяющийся параметр — 400. Зарегистрируйте точный HTTPS callback `<origin>/auth/callback/office`. У основного — `<origin>/auth/callback` без суффикса. Один браузер хранит один незавершённый вход. Выбор из query callback не используется.
- До 32 дополнительных записей. Уникальные HTTPS issuer и `id` (`^[a-z][a-z0-9-]{0,47}$`, кроме `default`). Обязателен `clientId`. `clientSecretRef` — имя переменной `OIDC_SECRET_[A-Z0-9_]+`; без ссылки клиент публичный, с ней — `client_secret_post`. Оба используют PKCE S256. В Authentik выбрать асимметричный ключ подписи, в Entra — конкретный tenant и выдачу ID групп в ID token. Проверить поддержку выбранной регистрации перед запуском.
- `oidcScopes` по умолчанию `openid profile email`, `groupsClaim` — `groups`. `allowedGroups` и `roleMap` — строки в формате основных переменных, по умолчанию пусты: нет допуска и нет повышения роли. При неполном наборе групп вход запрещён, проверка групп через Graph не подключена.
- Перед изменением остановите старые реплики. Удаление провайдера при перезапуске отзывает его веб-сессии и ставит задания приостановки для назначений, но не подтверждает отзыв на панели. Не меняйте issuer для переноса аккаунтов.
- Для пересекающихся пользователей нужен [режим linkOnly](identity-linking.md). По умолчанию профили разных issuer независимы.
