# goszakup-automation

Автоматизация подачи заявок на портале [goszakup.gov.kz](https://goszakup.gov.kz).
Проект на NestJS (TypeScript): авторизация на портале по ЭЦП, мониторинг избранных объявлений,
автоматическое создание заявок, загрузка файлов лотов, служебные кроны.

Проект состоит из нескольких независимых сервисов (отдельных Node-процессов), каждый на своём порту.
Общаются они через Redis, PostgreSQL и HTTP (monitor → основной API).

## Сервисы

| Сервис | Точка входа | Порт (переменная, по умолчанию) | Что делает |
|---|---|---|---|
| **main** — основной API | `src/main.ts` | `PORT`, 3000 | HTTP API с префиксом `/api`: авторизация на портале, подача заявки, обработка документов и файлов. При старте инициализирует сессию на портале. |
| **monitor** — мониторинг объявлений | `src/main-monitor.ts` | `MONITOR_PORT`, 3003 | Каждую секунду проверяет избранные объявления (`/ru/favorites`). Когда статус становится «Опубликовано (прием заявок)», вызывает `POST http://localhost:$PORT/api/applications/start` основного API и шлёт уведомление в Telegram. Отключается `ANNOUNCE_MONITOR_ENABLED=false`. **Требует запущенного main.** |
| **cabinet-cron** — крон кабинета | `src/main-cabinet-cron.ts` | `CABINET_CRON_PORT`, 3004 | Каждый час (в 00 минут) обновляет в личном кабинете сведения о налоговой задолженности (`/ru/cabinet/tax_debts`) и разрешительные документы (`permits`). Отключается `CABINET_CRON_ENABLED=false`. |
| **file-downloader** — загрузка файлов | `src/main-file-downloader.ts` | `FILE_DOWNLOADER_PORT`, 3005 | Каждую минуту берёт опубликованные объявления из избранного, скачивает документы и подписи лотов и кладёт их в Redis (base64, TTL 24 ч). Подробнее — [FILE_DOWNLOADER.md](./FILE_DOWNLOADER.md). Отключается `FILE_DOWNLOADER_ENABLED=false`. |
| **http-log-cron** — перенос логов | `src/main-http-log-cron.ts` | `HTTP_LOG_CRON_PORT`, 3007 | Каждую минуту переносит HTTP-логи и ошибки из Redis (`http:requests:log`) в PostgreSQL. Отключается `HTTP_LOG_CRON_ENABLED=false`. |
| **favorites-cron** — история избранного | `src/main-favorites-cron.ts` | `FAVORITES_CRON_PORT`, 3008 | Каждую секунду запрашивает `/ru/favorites` и записывает объявления и их статусы в PostgreSQL. Отключается `FAVORITES_CRON_ENABLED=false`. |

### Эндпоинты основного API (`main`)

| Метод и путь | Назначение |
|---|---|
| `GET /api/health` | Проверка, что сервис жив |
| `POST /api/auth/login`, `GET /api/auth/status`, `POST /api/auth/check`, `POST /api/auth/logout` | Авторизация на портале |
| `POST /api/applications/start` (тело `{ "number": "<номер объявления>" }`) | Подать заявку на объявление |
| `POST /api/applications/:announceId/:applicationId/process-documents` | Обработать документы заявки |
| `POST /api/file-processor/process`, `/process-parallel`, `/cleanup` | Обработка файлов |

На эндпоинтах нет авторизации, а CORS открыт для всех источников — не открывайте порты сервисов наружу.

## Что нужно для запуска

- Node.js 16+ и yarn
- PostgreSQL (`DB_*`)
- Redis (`REDIS_HOST`, `REDIS_PORT`, `REDIS_DB`, `REDIS_PASSWORD`)
- NCANode / NCALayer для подписи (`NCANODE_URL`, `NCANODE_PORT`) и сертификат ЭЦП `.p12` (`CERT_PATH`, `CERT_PASSWORD`)
- Для уведомлений — Telegram-бот (`TELEGRAM_*`)

## Настройка

```bash
yarn install
cp .env.example .env   # и заполнить значения
```

Все сервисы читают один и тот же `.env` из корня проекта.

При `NODE_ENV`, отличном от `production`, TypeORM сам создаёт и меняет таблицы (`synchronize`).
В `production` схема базы должна быть уже готова.

## Запуск всех сервисов одной командой

```bash
yarn start:all          # собрать (nest build) и запустить все сервисы
# или, если уже собрано:
yarn build
yarn start:all:prod
```

Команда запускает `scripts/start-all.js`, который:

- стартует все 6 сервисов из `dist/`, каждый на своём порту (порты из окружения или `.env`, иначе значения по умолчанию из таблицы выше);
- выводит логи всех сервисов в одну консоль с префиксом `[имя-сервиса]`;
- перезапускает упавший сервис с паузой 1, 2, 4 … до 60 секунд;
- по Ctrl+C / SIGTERM корректно останавливает все сервисы;
- не стартует, если `dist/` не собран или два сервиса получили один порт;
- выставляет `NODE_ENV=production`, если он не задан.

Запустить только часть сервисов:

```bash
START_SERVICES=main,monitor yarn start:all:prod
```

Имена: `main`, `monitor`, `cabinet-cron`, `file-downloader`, `http-log-cron`, `favorites-cron`.

Скрипт держит сервисы, пока жив сам. Чтобы всё поднималось после перезагрузки сервера,
поставьте `yarn start:all:prod` на автозапуск (systemd в Linux, служба в Windows).

## Запуск сервисов по отдельности

Каждый сервис — в своём терминале.

| Сервис | Разработка (из `src/`) | Прод (из `dist/`, после `yarn build`) |
|---|---|---|
| main | `yarn start:dev` | `yarn start:prod` |
| monitor | `yarn monitor:start:dev` | `yarn monitor:start:prod` |
| cabinet-cron | `yarn cabinet-cron:start:dev` | `yarn cabinet-cron:start:prod` |
| file-downloader | `yarn file-downloader:start:dev` | `yarn file-downloader:start:prod` |
| http-log-cron | `yarn http-log-cron:start:dev` | `yarn http-log-cron:start:prod` |
| favorites-cron | `yarn favorites-cron:start:dev` | `yarn favorites-cron:start:prod` |

Порт задаётся переменной из таблицы сервисов, например `MONITOR_PORT=3013 yarn monitor:start:dev`.
`yarn start:dev` (main) пересобирает и перезапускает сервис при изменении кода.

Для Windows есть варианты `start:dev:win` и `file-downloader:start:win`; подробнее — [WINDOWS_SERVER_SETUP.md](./WINDOWS_SERVER_SETUP.md).

## Прочие документы

- [FILE_DOWNLOADER.md](./FILE_DOWNLOADER.md) — сервис загрузки файлов
- [SERVER_REQUIREMENTS.md](./SERVER_REQUIREMENTS.md) — требования к серверу
- [START_SERVICE_OPTIMIZATION.md](./START_SERVICE_OPTIMIZATION.md) — оптимизация подачи заявки
- [WINDOWS_SERVER_SETUP.md](./WINDOWS_SERVER_SETUP.md), [WINDOWS_SETUP.md](./WINDOWS_SETUP.md) — запуск на Windows

## Устаревшее

`index.js`, `input-service.js`, `test-service.js`, `install.sh`, `fix-install.sh`, `check-permissions.sh`
и [INSTALL.md](./INSTALL.md) относятся к ранней версии на robotjs (ввод данных кликами по координатам экрана)
и в текущих сервисах не используются.
