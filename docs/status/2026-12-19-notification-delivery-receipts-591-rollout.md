# #591 — согласованный выкат квитанций уведомлений

## Перед переключением

1. Зафиксировать резервную копию БД и Redis. Записать текущую версию приложения, Alembic revision, `NOTIFICATION_ENABLED`, `NOTIFICATION_READ_POLL_ENABLED`, `NOTIFICATION_CHANNEL_PRIORITY` и способ запуска обоих процессов. В production compose эти процессы пока не описаны: их запуск и остановку нужно выполнить в действующем менеджере процессов.
2. Остановить **старый worker** и убедиться, что он больше не забирает `notification:tasks`. Дать старому dispatcher обработать уже опубликованные `notification:statuses`, проверить пустой pending списка его consumer group, затем остановить dispatcher. Не запускать старый worker после этого шага.
3. Изолировать старый Redis stream `notification:tasks` вместе с PEL и его consumer group под архивным именем, сохранив возможность инспекции. Старые pending записи не передавать новому worker: их Telegram вызов мог уже состояться с иным `random_id`. Сохранить архив старого `notification:statuses` после его осушения; новые процессы получают свежие stream и group. Не удалять архив до сверки БД.
4. Применить Alembic upgrade до `a591c0de2026`. Проверить выборку `status`, `send_outcome`, `is_legacy` и количество старых попыток. Миграция переводит старые `sending` в `uncertain` и корень в `unknown`; `delivered` становится legacy `sent`, а `not_delivered` без доказанного отказа — `unknown`. Текст и журнал попыток сохраняются.
5. Перезалить из БД только `queued` задачи **без** строки `notification_task_attempts.stage='sending'` и без `sent`/`unknown` у корня. Для них использовать `build_task_payload` новой версии; оператор может дать новому dispatcher выполнить штатный `reenqueue_stale_tasks` после интервала `NOTIFICATION_REENQUEUE_AFTER`. Проверить, что payload Telegram содержит сохранённый `telegram_random_id`. Остальные старые записи оставить для ручного разбора; старые `sent` не переотправлять.
6. Запустить новый dispatcher и worker одной версии. Проверить чтение `notification:statuses`, `notification:tasks` и `notification:receipt_checks`, затем включить read опрос через `NOTIFICATION_READ_POLL_ENABLED`. Первое сообщение Telegram должно создать одну provider-привязку и факт `sent`; отсутствие read не превращается в `delivered` или `delivery_failed`.

## Проверки после запуска

- Сравнить число `notification_tasks.status='uncertain'` и `send_outcome='unknown'` с предмиграционной описью; ни одна такая задача не должна запускать следующий канал автоматически.
- Проверить уникальность `(channel,account,peer,message_id)` в `notification_provider_messages`, отсутствие двух привязок к одной задаче и отсутствие read для legacy сообщений без provider message ID.
- Следить за `check_error`, `check_failures`, `next_check_at` и возрастом read опроса. `FloodWait` откладывает проверку; прочие ошибки получают ограниченный экспоненциальный backoff. После 30 суток опрос прекращается, уже подтверждённые факты сохраняются.
- Проверить отложенный учёт лимита: `sent` с `limit_accounted_at IS NULL` должен быть обработан ежедневным восстановлением по UTC дате `sent_at`; повтор одной операции не увеличивает счётчик второй раз.

## Откат

Если новые отправки, `submitted`/`uncertain` или provider-факты уже появились, **не выполнять Alembic downgrade**: он откажет, чтобы не потерять доказательства. Остановить оба процесса отправки, сохранить БД/Redis и выпустить исправленную новую версию. Отключение `NOTIFICATION_READ_POLL_ENABLED` приостанавливает только новые проверки, не удаляя факты. Downgrade допустим исключительно до появления новых состояний и привязок; старые `unknown` также блокируют его. После любого отката повторно оценить архивированные задачи вручную перед отправкой.
