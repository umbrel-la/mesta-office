# Фактические проверки

## Python: HTTP, PostgreSQL и MCP

Финальный локальный прогон 9 декабря 2026 года: **12 passed in 7.74s**; `npm run build` прошёл. Запускался настоящий PostgreSQL 17.9, отдельная БД `mesta_integration_test`; pytest поднимал Uvicorn на loopback и отправлял реальные HTTP-запросы. Проверены валидность и запись, интервалы `[)`, параллельные брони и повторы, права владельца, освобождение ресурса, сохранение сессии и статусов после перезапуска. В тестах чата ответы модели детерминированно подменялись; MCP и PostgreSQL были настоящими. Проверены отказ при подмене ID/времени, недоступность MCP и отсутствующий ключ модели.

Команды для повторения (из корня, bash; хост и порт поменяйте для своей локальной БД):

```bash
python -m venv .venv
source .venv/bin/activate
pip install -r booking-api/requirements.txt -r chat-api/requirements.txt -r tests/requirements.txt
createdb -h localhost -p 5432 -U mesta mesta_integration_test
export TEST_DATABASE_URL='postgresql://mesta:mesta_local@localhost:5432/mesta_integration_test'
python -m pytest -q tests
python tests/check_overlap.py
```

В фактическом прогоне на Windows PostgreSQL слушал `127.0.0.1:55471`, команды выполнялись через `.venv\Scripts\python.exe`, `TEST_DATABASE_URL` задавался в PowerShell. Docker использован в рецепте запуска; в этой машине проверки шли на нативном PostgreSQL.

## Конкурентное бронирование

`tests/check_overlap.py` требует отдельную БД по имени `mesta_integration_test`. Скрипт запускает одну и ту же проверку `python -m pytest -q -s tests/test_booking.py::test_two_guests_compete_for_one_slot`. Два клиента с разными cookie и ключами одновременно подтверждают `A-01`; проверяются коды обоих HTTP-ответов и число активных строк. Ограничение восстанавливается через `finally`.

Фрагмент фактического вывода:

```text
ALTER TABLE deskbook.bookings DROP CONSTRAINT booking_no_overlap;
HTTP statuses=[201, 201]; active rows=2
E       assert ([201, 201], 2) == ([201, 409], 1)
1 failed in 2.78s

ALTER TABLE deskbook.bookings ADD CONSTRAINT booking_no_overlap EXCLUDE USING gist (resource_id WITH =, period WITH &&) WHERE (cancelled_at IS NULL);
Without constraint: pytest exit=1
HTTP statuses=[201, 409]; active rows=1
1 passed in 2.90s
Restored constraint: pytest exit=0
```

## Браузер

Локально: **3 passed, 1 skipped (6.7s)**, Edge/Chromium. Проверены оба этажа, фильтры и масштаб, невалидный интервал, карточка и подтверждение, потеря уже записанного HTTP-ответа с повтором ключа, отмена владельцем после перезагрузки и запрет отмены в другой сессии. Также прошли конфликт предварительного предложения, работа формы при отключённом чате и состояния плана (загрузка, ошибка, повтор, все места заняты). Реальный провайдер в локальном прогоне не использовался.

```bash
cd web
npm ci
npx playwright install chromium
npm run build
npm run test:e2e
```

Тесты браузера используют запущенные Booking API и PostgreSQL. Проверка конфликта использует контролируемый ответ API чата и вторую гостевую сессию. Полный интеграционный прогон без подмены модели запускается отдельно: `E2E_BASE_URL=https://mesta-office.vercel.app E2E_LIVE_AI=1 npm run test:e2e`. В Windows можно использовать предустановленный Edge, задав `PLAYWRIGHT_CHANNEL=msedge`.

## Vercel Production

Публичная страница, Booking API `/health` и Chat API `/health` вернули HTTP `200`. В отдельном проекте Supabase применены обе миграции и загружены два этажа, 22 ресурса и 488 демо-броней; `booking_no_overlap` валидировано. `/api/booking/floors` через фронтенд вернул два этажа и подписанную cookie с флагом `Secure`. Аутентифицированный MCP-клиент получил `find_availability` с `readOnlyHint=true` и типизированным ответом, затем проверил реальную доступность в Supabase: на 10 декабря с 14:00 до 15:00 на 1-м этаже вернулись `R-01` и `R-02`.

Playwright на публичном адресе: **3 passed, 1 skipped (35.0s)**. Бронь из формы, повтор после потери ответа, отмена владельцем после обновления страницы и отказ при отмене из второй сессии работали с реальным Supabase. Пройдены конфликт после предложения чата и независимость формы от недоступного чата (сбой воспроизведён в браузере). У сценария с OpenRouter отдельный флаг `E2E_LIVE_AI=1`.

Дополнительно проверен фактический отказ Chat API без подмены запросов: чат вернул `503` и показал сообщение об ошибке; в том же браузере форма записала бронь (`201`), затем владелец отменил её после обновления страницы (`204`).
