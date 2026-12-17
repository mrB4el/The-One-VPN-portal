# Оформление SPA

Публикуйте `/branding/config.json` рядом с web (локально `apps/web/public/branding/`, после сборки `dist/branding/`). Достаточно заменить каталог и перезагрузить страницу. В нём не должно быть секретов. При ошибке пакета используется встроенная тема; диагностическое предупреждение в консоли не содержит содержимого файла.

```json
{
  "productName": "Office VPN",
  "organizationName": "IT Department",
  "locale": "ru",
  "supportUrl": "https://help.example.org/",
  "instructionsUrl": "https://help.example.org/vpn",
  "themes": {"office":{"light":"#164d65","dark":"#94d4f0","radius":10}},
  "appearance": {
    "login":{"layout":"centered","theme":"office"},
    "user":{"layout":"compact","defaultMode":"system"},
    "admin":{"layout":"dashboard","theme":"default","allowThemeSelection":false,"allowModeSelection":true}
  }
}
```

Дополнительно `logo` — имя PNG рядом с JSON, до 256 КиБ и 2048 × 2048, без путей (буквы ASCII, цифры, дефис, подчёркивание). Для проверенного изображения разрешите `img-src 'self' data:` в CSP **web**, не API. Внешние ссылки только HTTPS. JSON до 32 КиБ. Произвольные поля, скрипты, HTML и CSS не поддерживаются.

- Темы `default`, `ocean` и до 12 дополнительных акцентных палитр. Контраст ≥4.5:1 на базовом фоне. Радиус 0–24 px. `defaultMode`: `light`, `dark`, `system`. Выбор темы и режима разрешён по умолчанию, ограничения задаются отдельно для каждого раздела.
- Вход: `centered`, `split`, `compact`. Сотрудник: `minimal`, `compact`, `dashboard`. Администратор: `dashboard`, `compact`. До входа настройки пользователя не читаются. Язык `ru` или `en`: предпочтение сотрудника → браузер → организация. Отдельные настройки API и выдачи см. в [environment.md](environment.md).
- Это подмножество ADR-0005: один JSON, один PNG, без загрузки чужого кода, произвольных шрифтов, цепочек наследования и внешних пакетов переводов. Для отката замените конфигурацию на `{}`.
