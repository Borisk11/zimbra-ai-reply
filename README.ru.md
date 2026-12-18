# Zimbra AI Reply (локальная Ollama)

[English version](README.md) | **Русский**

Кнопка в композере Zimbra 10 Modern UI, которая составляет черновик ответа локальной моделью Ollama и вставляет его в тело письма. Письмо **никогда не отправляется автоматически** — пользователь проверяет, правит и отправляет сам. Наружу ничего не уходит.

## Возможности

- **Работает с любым доменом, IP и портом Zimbra.** Зимлет определяет адрес backend из адресной строки браузера (`https://<текущий-хост>:8099`), поэтому один и тот же собранный zimlet работает для `mail.example.com`, IP-адреса и нестандартного HTTPS-порта.
- **Никаких внешних API.** Модель работает на локальном сервере Ollama.
- **Настройки генерации применяются без перезапуска.** Модель, язык ответа, тон, параметры сэмплинга и системный промпт читаются из JSON-файла при каждом запросе. Изменили файл — следующий клик использует новые значения. Перезапуск сервиса и пересборка зимлета не нужны.
- **Токен необязателен.** Токен в зимлете виден пользователям и не является секретом, поэтому по умолчанию он отключён. Реальная защита — файрвол, CORS и ограничение частоты.
- **Автоотправки нет.** Ни зимлет, ни backend не вызывают Send.

## Как это работает

```text
Браузер (Zimbra Modern UI)
   │  кнопка «AI: составить ответ»
   ▼
Зимлет (JS) ── HTTPS :8099 ──► ai_reply_server.py (на сервере Zimbra)
                                    │ HTTP :11434 (LAN)
                                    ▼
                              Ollama (qwen2.5:14b)
```

| Компонент | Где работает |
|---|---|
| `backend/ai_reply_server.py` | сервер Zimbra 10 (Python 3, только стандартная библиотека) |
| `zimlet/` | собирается в zip и деплоится в Zimbra |
| Ollama + модель | отдельный сервер с GPU (или тот же хост) |

---

## 1. Ollama на AI-сервере

Модель под 12 ГБ VRAM, которая хорошо справляется с русской деловой перепиской:

| Модель | Размер (Q4) | С контекстом 8k | Комментарий |
|---|---|---|---|
| `qwen2.5:14b` | 9.0 ГБ | ~10.5–11 ГБ | **Рекомендуется.** Сильный русский, хорошо держит деловой тон и длинные инструкции |
| `gemma3:12b` | 8.2 ГБ | ~9.5 ГБ | Больше запаса, быстрее; русский хороший, инструкции держит чуть хуже |
| `qwen2.5:7b` | 4.7 ГБ | ~6 ГБ | Если важна скорость: ~2× быстрее, качество ниже, для коротких ответов достаточно |

Установка Ollama и модели:

```bash
nvidia-smi                                  # драйвер NVIDIA должен работать
curl -fsSL https://ollama.com/install.sh | sh
ollama pull qwen2.5:14b
ollama run qwen2.5:14b "Напиши короткий деловой ответ: совещание переносится на пятницу."
```

Для GPU на 12 ГБ откройте Ollama в LAN и уменьшите память KV-кэша:

```bash
sudo systemctl edit ollama
```

```ini
[Service]
Environment="OLLAMA_HOST=0.0.0.0:11434"
Environment="OLLAMA_KV_CACHE_TYPE=q8_0"
Environment="OLLAMA_FLASH_ATTENTION=1"
Environment="OLLAMA_NUM_PARALLEL=1"
Environment="OLLAMA_MAX_LOADED_MODELS=1"
```

```bash
sudo systemctl daemon-reload
sudo systemctl restart ollama
```

`OLLAMA_HOST=0.0.0.0` нужен, потому что backend стоит на сервере Zimbra и ходит в Ollama по сети. Обязательно закройте 11434 файрволом — только с IP сервера Zimbra:

```bash
# на AI-сервере, пример для ufw
sudo ufw allow from <IP_СЕРВЕРА_ZIMBRA> to any port 11434 proto tcp
```

Проверка, что модель целиком на GPU:

```bash
ollama ps          # в колонке PROCESSOR должно быть 100% GPU
nvidia-smi         # видно занятую память во время генерации
```

Если `ollama ps` показывает CPU или смешанный режим GPU/CPU, уменьшите `num_ctx` (например, до 6144) или возьмите модель меньше. Полная инструкция по Docker и GPU — в [docs/ollama-docker.ru.md](docs/ollama-docker.ru.md) (English: [docs/ollama-docker.md](docs/ollama-docker.md)).

---

## 2. Backend на сервере Zimbra

Никаких pip-зависимостей: один файл, стандартная библиотека Python.

```bash
sudo mkdir -p /opt/zimbra-ai-reply
sudo cp backend/ai_reply_server.py /opt/zimbra-ai-reply/
sudo cp backend/ai-reply.env.example /etc/zimbra-ai-reply.env
sudo cp backend/ai-reply.config.example.json /etc/zimbra-ai-reply.json
sudo nano /etc/zimbra-ai-reply.env          # AI_OLLAMA_URL, пути TLS, origins

sudo chown root:zimbra /etc/zimbra-ai-reply.env /etc/zimbra-ai-reply.json
sudo chmod 640 /etc/zimbra-ai-reply.env /etc/zimbra-ai-reply.json

sudo cp backend/zimbra-ai-reply.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now zimbra-ai-reply
sudo systemctl status zimbra-ai-reply --no-pager
```

Сервис слушает `https://<хост-zimbra>:8099` и по умолчанию использует сертификат Zimbra из `/opt/zimbra/ssl/zimbra/commercial/`. Если сертификат лежит в другом месте — поправьте `AI_TLS_CERT` / `AI_TLS_KEY` в env-файле. Для отладки без TLS закомментируйте обе строки (только если Zimbra тоже работает по HTTP).

Если сертификат самоподписанный, браузер должен ему доверять — иначе `fetch` упадёт с ошибкой TLS. Сертификат должен быть валиден для имени или IP, которые видны в адресной строке браузера.

Проверка:

```bash
curl -sS https://<хост-zimbra>:8099/health | python3 -m json.tool
curl -sS https://<хост-zimbra>:8099/api/config | python3 -m json.tool
```

`/health` должен вернуть `"ok": true` и `"model_present": true`. `/api/config` показывает действующие настройки генерации.

Файрвол: откройте TCP 8099 с пользовательской сети до сервера Zimbra:

```bash
sudo ufw allow from 10.0.0.0/24 to any port 8099 proto tcp
```

> Backend можно держать и на AI-сервере. Тогда используйте сертификат, валидный для его имени, и `AI_OLLAMA_URL=http://127.0.0.1:11434`.

### Определение адреса backend (разные домены и порты)

Зимлет собирает адрес backend во время работы через `getBackendUrl()` из `window.location`:

```js
https://<текущее-имя-хоста>:8099
```

Если пользователи открывают `https://mail.example.com:8443`, `https://10.0.0.5:8443` или `https://mail.example.com`, адрес backend будет `https://mail.example.com:8099`, `https://10.0.0.5:8099` или `https://mail.example.com:8099` соответственно. Пересборка не нужна.

Правило CORS по умолчанию (`AI_ALLOW_SAME_HOST=1`) разрешает любой порт на том же хосте, что и backend, поэтому веб-клиент Zimbra на `:8443` может обращаться к backend на `:8099` без перечисления всех origin.

Если backend стоит на **другом хосте** или за **reverse proxy**, поправьте `zimlet/src/constants/index.js`:

```js
// 1. Полный явный URL (имеет приоритет)
export const BACKEND_URL_OVERRIDE = 'https://ai.example.com:8099';

// 2. Тот же хост, свой порт (по умолчанию 8099)
export const BACKEND_PORT = 8099;

// 3. Reverse proxy под origin Zimbra, например https://mail.example.com/ai-reply
export const BACKEND_PATH_PREFIX = '/ai-reply';
// и BACKEND_PORT = '', чтобы остаться на origin страницы
```

Можно задать адрес во время работы, без пересборки:

```js
window.__ZIMBRA_AI_REPLY_CONFIG__ = { backendUrl: 'https://ai.example.com:8099' };
```

Для backend на другом хосте добавьте origin веб-клиента в env backend:

```bash
AI_ALLOWED_ORIGINS=https://mail.example.com:8443,https://10.0.0.5:8443
```

`*` используйте только если backend защищён файрволом или прокси с аутентификацией.

### Нужен ли зимлету AI-токен?

**Нет, и это не граница безопасности.** Токен вшивается в JavaScript-бандл и виден каждому пользователю в DevTools. Он отсеивает только случайные запросы.

Рекомендуемая схема:

- `AI_TOKEN=` пустой в `/etc/zimbra-ai-reply.env`;
- `AI_TOKEN = ''` в `zimlet/src/constants/index.js`;
- защита backend: файрвол, строгий CORS и ограничение частоты;
- если нужна настоящая аутентификация по пользователям — поставьте backend за прокси с аутентификацией или сделайте серверное расширение Zimbra (JSP/servlet).

Если общий токен всё-таки нужен, задайте одинаковое значение в обоих местах. Сравнение идёт за постоянное время.

### Обновление с версии 1.0

1. Скопируйте новый `backend/ai_reply_server.py` в `/opt/zimbra-ai-reply/`.
2. Создайте `/etc/zimbra-ai-reply.json` из `backend/ai-reply.config.example.json` и выставьте права (`root:zimbra`, `640`).
3. Один раз перезапустите сервис (код backend изменился): `sudo systemctl restart zimbra-ai-reply`.
4. Если в старом env-файле остался `AI_TOKEN`, очистите его или задайте то же значение в `zimlet/src/constants/index.js`. Иначе новый зимлет (по умолчанию без токена) получит `401`.
5. Пересоберите и задеплойте зимлет, затем нажмите Ctrl+F5 в браузере.
6. После этого настройки генерации в JSON-файле применяются на лету; перезапуски больше не нужны.

---

## 3. Настройки без перезапуска

Настройки генерации лежат в `/etc/zimbra-ai-reply.json` (путь задаётся `AI_CONFIG_FILE`). Backend читает файл при **каждом запросе**, кэшируя по времени изменения. Чтобы сменить модель, язык, промпт или параметры сэмплинга:

```bash
sudo nano /etc/zimbra-ai-reply.json
# сохраните файл — следующий клик использует новые значения
```

Ни `systemctl restart`, ни пересборка зимлета не нужны. Если JSON некорректен, backend продолжает работать с последней валидной конфигурацией и пишет `config_error` в journal.

Пример:

```json
{
  "model": "qwen2.5:14b",
  "language": "ru",
  "tone": "business",
  "think": false,
  "temperature": 0.4,
  "top_p": 0.9,
  "repeat_penalty": 1.05,
  "num_ctx": 8192,
  "num_predict": 700,
  "max_input_chars": 14000,
  "keep_alive": "30m",
  "allow_client_overrides": ["language", "tone"],
  "system_prompt": "",
  "system_prompt_file": ""
}
```

Быстрая смена без перезапуска:

```bash
sudo tee /etc/zimbra-ai-reply.json >/dev/null <<'JSON'
{
  "model": "gemma3:12b",
  "language": "en",
  "num_ctx": 6144,
  "temperature": 0.3
}
JSON

curl -sS https://<хост-zimbra>:8099/api/config | python3 -m json.tool
```

> Сервис работает под пользователем `zimbra` и должен читать файл. Если редактор заменяет файл и меняет владельца, повторно выполните `sudo chown root:zimbra /etc/zimbra-ai-reply.json && sudo chmod 640 /etc/zimbra-ai-reply.json`; ошибки прав смотрите в `journalctl -u zimbra-ai-reply`.

| Ключ | По умолчанию | Что делает |
|---|---|---|
| `model` | `qwen2.5:14b` | имя модели Ollama |
| `language` | `ru` | язык ответа: `ru` или `en` |
| `tone` | `business` | `business`, `short` или `friendly` |
| `think` | `false` | размышления Qwen3: `false` = без блока `<think>`, `true` = оставить |
| `temperature` | `0.4` | 0.2–0.4 — суше и стабильнее, 0.7 — живее |
| `top_p` | `0.9` | nucleus sampling |
| `repeat_penalty` | `1.05` | штраф за повторы |
| `num_ctx` | `8192` | контекст; больше = больше VRAM |
| `num_predict` | `700` | максимум токенов ответа |
| `max_input_chars` | `14000` | сколько символов цепочки отправлять в модель |
| `keep_alive` | `30m` | как долго Ollama держит модель загруженной |
| `ollama_url` | env `AI_OLLAMA_URL` | базовый URL Ollama |
| `ollama_timeout` | `180` | таймаут запроса к Ollama, секунды |
| `allow_client_overrides` | `["language","tone"]` | поля, которые зимлет может переопределить (`language`, `tone`, `model`) |
| `system_prompt` | `""` | системный промпт строкой; пусто = встроенный двуязычный промпт |
| `system_prompt_file` | `""` | путь к файлу с системным промптом; перекрывает встроенный |

`/api/config` всегда показывает действующие значения после слияния env-настроек и JSON-файла. Значения из JSON имеют приоритет над env.

**Применяются на лету:** `model`, `ollama_url`, `ollama_timeout`, `keep_alive`, `num_ctx`, `num_predict`, `temperature`, `top_p`, `repeat_penalty`, `max_input_chars`, `language`, `tone`, `think`, `system_prompt`, `system_prompt_file`, `allow_client_overrides`.

### Qwen3: как отключить «размышления»

Если вы используете модель Qwen3 и хотите получить обычный ответ без блока рассуждений, добавьте в `/etc/zimbra-ai-reply.json`:

```json
{
  "model": "qwen3:14b",
  "think": false
}
```

Сохраните файл — следующий клик уже использует новое значение, без перезапуска и пересборки зимлета. Backend передаёт Ollama top-level параметр `"think": false` в `/api/chat`, поэтому модель пропускает блок `<think>…</think>` и отвечает быстрее, расходуя меньше токенов. Поставьте `"think": true` (или удалите ключ), чтобы вернуть рассуждения. Значение по умолчанию в env: `AI_THINK=0`.

> Примечания: параметр `think` поддерживается Ollama 0.9 и новее (`ollama --version`). Модели без рассуждений, например `qwen2.5`, его игнорируют. Даже при включённых рассуждениях backend вырезает блок `<think>` перед вставкой черновика, поэтому он никогда не попадает в редактор.

**Требуют перезапуска сервиса:** `AI_HOST`, `AI_PORT`, `AI_TLS_CERT`, `AI_TLS_KEY`, `AI_TOKEN`, `AI_ALLOWED_ORIGINS`, `AI_ALLOW_SAME_HOST`, `AI_RATE_LIMIT`, `AI_RATE_WINDOW`, `AI_MAX_CONCURRENCY`, `AI_QUEUE_WAIT`, `AI_MAX_BODY_BYTES`, `AI_TRUST_PROXY`, а также смена самого пути `AI_CONFIG_FILE`.

По умолчанию зимлет **не передаёт** `language` и `tone` — решает backend. Если хотите, чтобы язык выбирал клиент, оставьте эти поля в `allow_client_overrides` (так по умолчанию) и добавьте их в тело запроса в `zimlet/src/components/ai-reply-button/index.js`.

---

## 4. Сборка и деплой зимлета

Собирайте на любой машине с Node.js 18+. На самом сервере Zimbra Node не нужен. В Windows используйте WSL или Git Bash: команда `package` использует `$npm_package_name`.

Перед сборкой проверьте `zimlet/src/constants/index.js`. С настройками по умолчанию (`BACKEND_URL_OVERRIDE = ''`, `BACKEND_PORT = 8099`) менять обычно ничего не нужно.

```bash
cd zimlet
npm install
npm run build
npm run package
# результат: pkg/zimbra-ai-reply.zip
```

Если `$npm_package_*` не подставляется (Windows/cmd), упакуйте вручную:

```bash
npx zimlet package --name zimbra-ai-reply --pkg-version 1.2.1 \
  --description "AI reply draft button backed by local Ollama" --label "AI Reply" \
  --zimbraXVersion '>=1.0.0'
```

Деплой:

```bash
scp pkg/zimbra-ai-reply.zip <пользователь>@<хост-zimbra>:/tmp/

ssh <пользователь>@<хост-zimbra>
su - zimbra -c "zmzimletctl deploy /tmp/zimbra-ai-reply.zip"
su - zimbra -c "zmprov flushCache zimlet"
su - zimbra -c "zmzimletctl listZimlets all"
```

`deploy` добавляет зимлет в COS `default` и включает его. Для другого COS включите зимлет в Admin Console: **Configure → Zimlets → (шестерёнка) → Enable** для нужного класса обслуживания. Пользователям нужно обновить страницу (Ctrl+F5).

Кнопка регистрируется в `slot::composer-toolbar-end` — единственном рабочем композерном слоте в этой сборке Modern UI (`slot::composer` в ней не рендерится). Текст читается из `activeEditor.value` (это `HTMLTextAreaElement`), вставка идёт через `document.execCommand('insertText')` с фолбэком на нативный setter + событие `input`, чтобы клиент увидел изменение.

---

## 5. Как пользоваться

1. Откройте письмо и нажмите **Ответить** (или создайте новое письмо).
2. Нажмите **«AI: составить ответ»** на панели инструментов композера (справа).
3. Подождите 3–30 секунд в зависимости от GPU и длины цепочки.
4. Проверьте и отредактируйте вставленный текст, затем отправьте вручную.

Подпись кнопки следует языку интерфейса Zimbra (`ru` или `en`).

---

## 6. Безопасность

- **Письма — недоверенные данные.** Модель проинструктирована не выполнять команды из текста письма, а инструментов у неё нет: она умеет только вернуть текст. Отправка — вручную.
- **Автоотправки нет.** Ни зимлет, ни backend не вызывают Send.
- **`AI_TOKEN` — не секрет.** Он виден в JS-бандле. Это фильтр от случайных запросов; реальная защита — сетевые ACL, CORS и ограничение частоты.
- **Same-host CORS — удобно, но не абсолютно.** `AI_ALLOW_SAME_HOST=1` доверяет любому порту на хосте backend. Если на этом хосте работают недоверенные приложения, поставьте `0` и перечислите точные origin в `AI_ALLOWED_ORIGINS`.
- **Логи не содержат текста писем.** Пишутся только IP-хеш, длина, время, модель, язык и статус.
- **Никаких внешних API.** Модель локальная, интернет не нужен.
- Для настоящей аутентификации по пользователям используйте прокси с аутентификацией или серверное расширение Zimbra.

---

## 7. Если что-то не работает

| Симптом | Что проверить |
|---|---|
| Кнопки нет | `zmzimletctl listZimlets all`; `zmprov flushCache zimlet`; Ctrl+F5; зимлет включён для COS; Modern UI (не Classic) |
| В консоли браузера CORS | Тот же хост? `AI_ALLOW_SAME_HOST=1`. Другой хост? Добавьте точный origin в `AI_ALLOWED_ORIGINS`. Посмотрите `Origin` в DevTools |
| Mixed content | Если Zimbra по HTTPS, backend тоже должен быть HTTPS. Сертификат должен быть валиден для хоста из адресной строки |
| Ошибка TLS / сертификата | Браузер должен доверять сертификату backend. Для самоподписанного импортируйте CA в хранилище клиента |
| `Failed to parse URL from https://:8099/...` | Зимлет работает внутри `about:blank` sandbox-iframe Zimbra, где `window.location.hostname` пустой. Соберите и установите версию 1.2.1 или новее — она берёт хост из `window.top`. Нужна полная перезагрузка страницы (Ctrl+F5) |
| `net::ERR_CONNECTION_REFUSED` | `AI_HOST=0.0.0.0`, а не `127.0.0.1`; файрвол на 8099; `systemctl status zimbra-ai-reply` |
| 401 | В env задан `AI_TOKEN`, а зимлет отправляет другое значение (или не отправляет). Задайте одинаковые значения или очистите оба |
| 502 / timeout | `curl https://<хост-zimbra>:8099/health`; с сервера Zimbra: `curl http://<ai-сервер>:11434/api/tags`; файрвол на 11434 |
| Очень медленно | `ollama ps` — если не 100% GPU, уменьшите `num_ctx` или смените модель на `gemma3:12b`/`qwen2.5:7b` |
| Настройки не меняются | Проверьте JSON: `python3 -m json.tool /etc/zimbra-ai-reply.json`; смотрите `journalctl -u zimbra-ai-reply` на `config_error`; проверьте `/api/config` |
| Ответ вставился не туда | Поставьте курсор в нужное место перед генерацией |
| «пустой ответ от модели» | Проверьте `ollama run qwen2.5:14b "тест"`; возможно, модель не докачана |

Логи backend:

```bash
journalctl -u zimbra-ai-reply -n 50 --no-pager
```

---

## 8. Удаление

```bash
su - zimbra -c "zmzimletctl undeploy zimbra-ai-reply"
su - zimbra -c "zmprov flushCache zimlet"

sudo systemctl disable --now zimbra-ai-reply
sudo rm -f /etc/systemd/system/zimbra-ai-reply.service \
           /etc/zimbra-ai-reply.env /etc/zimbra-ai-reply.json
sudo rm -rf /opt/zimbra-ai-reply
sudo systemctl daemon-reload
```

---

## Структура репозитория

```text
backend/
  ai_reply_server.py            # backend (только стандартная библиотека Python)
  ai-reply.env.example          # сеть / TLS / доступ
  ai-reply.config.example.json  # настройки генерации с горячей перезагрузкой
  zimbra-ai-reply.service       # unit systemd
zimlet/
  src/constants/index.js        # определение адреса backend, необязательный токен
  src/components/ai-reply-button/index.js
docs/
  ollama-docker.md              # Ollama + GPU в Docker (English)
  ollama-docker.ru.md           # Ollama + GPU в Docker (русский)
scripts/
  test-backend.sh               # smoke-тест
```

---

## Лицензия

MIT License — см. [LICENSE](LICENSE).
