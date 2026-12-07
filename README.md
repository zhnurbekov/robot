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
| **http-log-cron** — перенос логов | `src/main-http-log-cron.ts` | `HTTP_LOG_CRON_PORT`, 3009 | Каждую минуту переносит HTTP-логи и ошибки из Redis (`http:requests:log`) в PostgreSQL. Отключается `HTTP_LOG_CRON_ENABLED=false`. |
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
- robotogo на порту 3007 — ввод цены в окно криптопровайдера (см. «Ввод цены через robotogo»)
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

## Переменные окружения

**Обяз.** — без этой переменной сервис не заработает как нужно, задайте её обязательно.
Для остальных есть значение по умолчанию из кода, указывать их нужно, только если умолчание не подходит.

### Портал и ЭЦП

| Переменная | Обяз. | По умолчанию | Для чего | Сервисы |
|---|---|---|---|---|
| `CERT_PATH` | да | — | Путь к сертификату ЭЦП `.p12` (абсолютный или от корня проекта). Им подписывается вход на портал и документы заявки | все, кроме http-log-cron |
| `CERT_PASSWORD` | да | — | Пароль от сертификата `.p12` | все, кроме http-log-cron |
| `AUTH_PASSWORD` | да | — | Пароль пользователя портала для подтверждения входа (`auth_confirm`) после авторизации по ЭЦП. Если не задан, подтверждение пропускается | все, кроме http-log-cron |
| `PORTAL_BASE_URL` | | `https://v3bl.goszakup.gov.kz` | Адрес портала госзакупок | все, кроме http-log-cron |
| `APPLICATION_ID` | | задано в коде | Номер заявки, страница которой открывается сразу после входа (проверка, что сессия рабочая) | все, кроме http-log-cron |
| `HTTP_TIMEOUT` | | `60000` | Таймаут HTTP-запросов к порталу, мс | все, кроме http-log-cron |
| `RETRY_ATTEMPTS` | | `3` | Сколько раз повторять неудачный запрос к порталу | все, кроме http-log-cron |
| `RETRY_DELAY` | | `1000` | Пауза между повторами, мс | все, кроме http-log-cron |
| `USER_AGENT` | | Chrome на macOS | User-Agent запросов к порталу | все, кроме http-log-cron |
| `SESSION_TTL` | | `120000` | Сколько хранится сессия портала (в Redis или памяти), мс | все, кроме http-log-cron |

### Подпись: NCANode / NCALayer / TumarCSP

| Переменная | Обяз. | По умолчанию | Для чего |
|---|---|---|---|
| `NCANODE_URL` | да | `http://localhost:14579` | Адрес NCANode — сервиса, который подписывает данные сертификатом |
| `CRYPTO_SOCKET_HOST` | | `127.0.0.1` | Хост WebSocket криптопровайдера (TumarCSP) |
| `CRYPTO_SOCKET_PORT` | | `6127` | Порт криптопровайдера |
| `CRYPTO_SOCKET_PATH` | | `/tumarcsp/` | Путь WebSocket криптопровайдера |
| `CRYPTO_SOCKET_ORIGIN` | | `PORTAL_BASE_URL` | Заголовок Origin при подключении к криптопровайдеру |
| `CRYPTO_SOCKET_RECONNECT_INTERVAL` | | `5000` | Пауза перед переподключением, мс |
| `CRYPTO_SOCKET_MAX_RECONNECT_ATTEMPTS` | | `10` | Максимум попыток переподключения |
| `NCALAYER_SOCKET_PORT`, `NCALAYER_WS_PORT` | | `13579` / `13580` | Порты локальной эмуляции NCALayer |
| `NCALAYER_USE_HTTPS` | | `false` | Поднимать эмуляцию NCALayer по WSS |
| `NCALAYER_SSL_CERT_PATH`, `NCALAYER_SSL_KEY_PATH` | | — | Сертификат и ключ для WSS (если `NCALAYER_USE_HTTPS=true`) |
| `NCALAYER_ORIGIN` | | `https://v3bl.goszakup.gov.kz` | Origin для подключения к NCALayer |

### Данные заявки (что подставляется при подаче)

Эти значения — идентификаторы из вашего кабинета на портале (адрес, счёт, телефон) и данные
бенефициарного владельца. Их нужно задать под свою организацию: в коде есть умолчания,
но они относятся к конкретной организации и вам не подойдут.

| Переменная | Обяз. | Для чего |
|---|---|---|
| `CREATE_APP_SUBJECT_ADDRESS` | да | ID юридического адреса организации в кабинете (поле «Адрес» при создании заявки) |
| `CREATE_APP_IIK` | да | ID банковского счёта (ИИК) в кабинете |
| `CREATE_APP_CONTACT_PHONE` | да | ID контактного телефона в кабинете |
| `CREATE_APP_TAX_PAYER_TYPE` | | Тип налогоплательщика, по умолчанию `UL` (юрлицо) |
| `CREATE_APP_DEFAULT_ANNO_NUMBER` | да | Номер объявления (например `15880798-1`), из заявки на которое копируется квалификационная информация |
| `BENEFICIARY_NAME` | да | ФИО бенефициарного владельца |
| `BENEFICIARY_CITIZENSHIP` | | Код гражданства, по умолчанию `398` (Казахстан) |
| `BENEFICIARY_RES_COUNTRY` | | Код страны резидентства, по умолчанию `398` |
| `BENEFICIARY_DOC_NUMBER` | да | Номер удостоверения личности бенефициара |
| `BENEFICIARY_DOC_DATE` | да | Дата выдачи удостоверения, `ГГГГ-ММ-ДД` |
| `BENEFICIARY_OPTION_1` … `BENEFICIARY_OPTION_4` | | Ответы на вопросы формы бенефициара, по умолчанию `1`, `1`, `1`, `2` |

### PostgreSQL

Нужен сервисам main, favorites-cron и http-log-cron.

| Переменная | Обяз. | По умолчанию | Для чего |
|---|---|---|---|
| `DB_HOST` | да | `localhost` | Хост PostgreSQL |
| `DB_PORT` | | `5432` | Порт |
| `DB_USERNAME` | да | `postgres` | Пользователь |
| `DB_PASSWORD` | да | `postgres` | Пароль |
| `DB_DATABASE` | | `goszakup` | Имя базы |
| `DB_LOGGING` | | `false` | `true` — печатать SQL-запросы в лог |
| `NODE_ENV` | | — | `production` отключает автоматическое изменение схемы (`synchronize`) |

### Redis

Нужен всем сервисам: сессии, кэш, файлы, очередь логов.

| Переменная | Обяз. | По умолчанию | Для чего |
|---|---|---|---|
| `REDIS_HOST` | да | `localhost` | Хост Redis |
| `REDIS_PORT` | | `6379` | Порт |
| `REDIS_PASSWORD` | | — | Пароль, если задан |
| `REDIS_DB` | | `0` | Номер базы Redis |
| `ENABLE_REDIS_SESSION_CACHE` | | `true` | Хранить сессию портала в Redis (общая для всех сервисов). `false` — в памяти каждого процесса |
| `ENABLE_REDIS_CERT_CACHE` | | `true` | Кэшировать данные сертификата в Redis |
| `ENABLE_REDIS_FILE_CACHE` | | `false` | Кэшировать файлы документов заявки в Redis |
| `ENABLE_HTML_CACHE` | | `false` | Кэшировать HTML-страницы портала |

Флаги `ENABLE_*` код читает как строку: любое непустое значение, **включая `false`**, включает кэш.
Чтобы выключить кэш, не задавайте переменную вовсе (для `SESSION` и `CERT` выключить через `.env` сейчас нельзя).

| `LOG_HTTP_TO_REDIS` | | `false` | monitor пишет журнал своих HTTP-запросов в Redis (переносит в БД http-log-cron) |
| `LOG_ERRORS_TO_REDIS` | | `true` | Писать ошибки всех сервисов в Redis (переносит в БД http-log-cron) |

### Порты и включение сервисов

| Переменная | По умолчанию | Для чего |
|---|---|---|
| `PORT` | `3000` | Порт main. Его же monitor использует, чтобы вызывать `/api/applications/start` |
| `MONITOR_PORT` | `3003` | Порт monitor |
| `CABINET_CRON_PORT` | `3004` | Порт cabinet-cron |
| `FILE_DOWNLOADER_PORT` | `3005` | Порт file-downloader |
| `HTTP_LOG_CRON_PORT` | `3009` | Порт http-log-cron. Порт 3007 занят robotogo |
| `FAVORITES_CRON_PORT` | `3008` | Порт favorites-cron |
| `ANNOUNCE_MONITOR_ENABLED` | `true` | `false` — monitor запущен, но не проверяет объявления |
| `CABINET_CRON_ENABLED` | `true` | `false` — отключить cabinet-cron |
| `FILE_DOWNLOADER_ENABLED` | `true` | `false` — отключить file-downloader |
| `HTTP_LOG_CRON_ENABLED` | `true` | `false` — отключить перенос логов |
| `FAVORITES_CRON_ENABLED` | `true` | `false` — отключить favorites-cron |
| `START_SERVICES` | все | Какие сервисы запускает `yarn start:all` (через запятую) |
| `CRON_INTERVAL_MS` | `120000` | Сейчас ни на что не влияет: интервал крона заявок в main зашит в коде (40 мин) |
| `CRON_ENABLED` | `false` | Сейчас ни на что не влияет: проверка в коде закомментирована, крон заявок в main работает всегда |

### Telegram

Уведомления от monitor о поданных заявках.

| Переменная | Обяз. | По умолчанию | Для чего |
|---|---|---|---|
| `TELEGRAM_ENABLED` | | `true` | `false` — не отправлять уведомления |
| `TELEGRAM_BOT_TOKEN` | да, если включено | — | Токен бота от @BotFather |
| `TELEGRAM_CHAT_ID` | да, если включено | — | ID чата или группы, куда слать уведомления |

### Ввод цены через robotogo

robotogo — отдельный сервис (не в этом репозитории), который кликает по экрану. При каждой подаче заявки
на шаге `setPrice` main шифрует ценовое предложение через криптопровайдер, и тот открывает окно ввода цены.
Затем main отправляет `POST $ROBOTOGO_URL` с телом
`{input_x, input_y, text: <цена − 1000>, button_x, button_y, button: "left"}`, и robotogo вводит цену в поле и нажимает кнопку.
Если robotogo недоступен, делается вторая попытка через 5 секунд. Если и она не прошла, цена не вводится.

| Переменная | Обяз. | По умолчанию | Для чего |
|---|---|---|---|
| `ROBOTOGO_URL` | | `http://localhost:3007/api/robotogo/fill-and-click` | Адрес robotogo |
| `INPUT_X`, `INPUT_Y` | да | `790`, `322` | Координаты поля ввода цены на экране, в пикселях |
| `BUTTON_X`, `BUTTON_Y` | да | `828`, `432` | Координаты кнопки подтверждения на экране |

Координаты зависят от разрешения и масштаба экрана машины, где работает robotogo: подберите их под свой экран.
Порт 3007 занят robotogo, поэтому http-log-cron по умолчанию слушает 3009.

Переменные `PORTAL_TIMEOUT`, `NCANODE_PORT`, `LOG_LEVEL`, `LOG_FILE` из `.env.example` текущие сервисы не читают.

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
- не стартует, если `dist/` не собран, два сервиса получили один порт или сервис занял порт robotogo из `ROBOTOGO_URL`;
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
и в текущих сервисах не используются. Клики по экрану теперь выполняет отдельный сервис robotogo.
