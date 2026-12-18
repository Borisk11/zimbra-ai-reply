# Zimbra AI Reply (local Ollama)

**English** | [Русская версия](README.ru.md)

A toolbar button for the Zimbra 10 Modern UI composer that generates a reply draft with a local Ollama model and inserts it into the email body. The message is **never sent automatically** — the user reviews, edits and sends it manually. Nothing leaves your network.

## Features

- **Works with any Zimbra hostname, IP or port.** The zimlet derives the backend URL from the browser address bar (`https://<current-host>:8099`), so the same build works for `mail.example.com`, an IP address, or a custom HTTPS port.
- **No external APIs.** The model runs on a local Ollama server.
- **Hot-reloadable generation settings.** Model, response language, tone, sampling parameters and the system prompt are read from a JSON file on every request. Edit the file and the next click uses the new settings — no service restart, no zimlet rebuild.
- **Optional token.** The token embedded in the zimlet is not a real secret, so it is disabled by default. Real protection comes from the firewall, CORS and rate limiting.
- **No auto-send.** Neither the zimlet nor the backend calls Send.

## How it works

```text
Browser (Zimbra Modern UI)
   │  "AI: draft reply" button
   ▼
Zimlet (JS) ── HTTPS :8099 ──► ai_reply_server.py (on the Zimbra host)
                                    │ HTTP :11434 (LAN)
                                    ▼
                              Ollama (qwen2.5:14b)
```

| Component | Runs on |
|---|---|
| `backend/ai_reply_server.py` | Zimbra 10 host (Python 3, standard library only) |
| `zimlet/` | built into a zip and deployed into Zimbra |
| Ollama + model | separate GPU server (or the same host) |

---

## 1. Ollama on the AI server

A model that fits 12 GB of VRAM and handles Russian business correspondence well:

| Model | Q4 size | With 8k context | Comment |
|---|---|---|---|
| `qwen2.5:14b` | 9.0 GB | ~10.5–11 GB | **Recommended.** Strong Russian, follows business-tone instructions well |
| `gemma3:12b` | 8.2 GB | ~9.5 GB | More headroom, faster; Russian is good, instruction-following slightly weaker |
| `qwen2.5:7b` | 4.7 GB | ~6 GB | If speed matters: ~2× faster, lower quality, fine for short replies |

Install Ollama and the model:

```bash
nvidia-smi                                  # the NVIDIA driver must work
curl -fsSL https://ollama.com/install.sh | sh
ollama pull qwen2.5:14b
ollama run qwen2.5:14b "Write a short business reply: the meeting moved to Friday."
```

For a 12 GB GPU, expose Ollama on the LAN and reduce KV-cache memory:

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

`OLLAMA_HOST=0.0.0.0` is needed because the backend runs on the Zimbra host and connects over the network. Restrict port 11434 to the Zimbra host with a firewall:

```bash
# on the AI server, example for ufw
sudo ufw allow from <ZIMBRA_BACKEND_IP> to any port 11434 proto tcp
```

Check that the whole model is on the GPU:

```bash
ollama ps          # PROCESSOR must be 100% GPU
nvidia-smi         # memory usage during generation
```

If `ollama ps` shows CPU or a mixed GPU/CPU split, lower `num_ctx` (for example to 6144) or use a smaller model. A complete Docker/GPU guide is in [docs/ollama-docker.md](docs/ollama-docker.md).

---

## 2. Backend on the Zimbra server

No pip dependencies: one file, Python standard library.

```bash
sudo mkdir -p /opt/zimbra-ai-reply
sudo cp backend/ai_reply_server.py /opt/zimbra-ai-reply/
sudo cp backend/ai-reply.env.example /etc/zimbra-ai-reply.env
sudo cp backend/ai-reply.config.example.json /etc/zimbra-ai-reply.json
sudo nano /etc/zimbra-ai-reply.env          # AI_OLLAMA_URL, TLS paths, origins

sudo chown root:zimbra /etc/zimbra-ai-reply.env /etc/zimbra-ai-reply.json
sudo chmod 640 /etc/zimbra-ai-reply.env /etc/zimbra-ai-reply.json

sudo cp backend/zimbra-ai-reply.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now zimbra-ai-reply
sudo systemctl status zimbra-ai-reply --no-pager
```

The service listens on `https://<zimbra-host>:8099` and uses the Zimbra certificate from `/opt/zimbra/ssl/zimbra/commercial/` by default. If your certificate is elsewhere, set `AI_TLS_CERT` / `AI_TLS_KEY` in the env file. To test without TLS, comment out both lines (only for plain HTTP Zimbra).

If you use a self-signed certificate, the browser must trust it — otherwise `fetch` fails with a TLS error. The certificate must be valid for the hostname or IP shown in the browser address bar.

Check the service:

```bash
curl -sS https://<zimbra-host>:8099/health | python3 -m json.tool
curl -sS https://<zimbra-host>:8099/api/config | python3 -m json.tool
```

`/health` should return `"ok": true` and `"model_present": true`. `/api/config` shows the effective generation settings.

Firewall: allow TCP 8099 from the user network to the Zimbra host:

```bash
sudo ufw allow from 10.0.0.0/24 to any port 8099 proto tcp
```

> You can also run the backend on the AI server. Then use a certificate valid for that hostname and set `AI_OLLAMA_URL=http://127.0.0.1:11434`.

### Backend URL detection (different domains and ports)

The zimlet builds the backend URL at runtime via `getBackendUrl()` from `window.location`:

```js
https://<current-hostname>:8099
```

So if users open `https://mail.example.com:8443`, `https://10.0.0.5:8443` or `https://mail.example.com`, the backend URL becomes `https://mail.example.com:8099`, `https://10.0.0.5:8099` or `https://mail.example.com:8099` respectively. No rebuild is needed.

The default CORS rule (`AI_ALLOW_SAME_HOST=1`) accepts any port on the same hostname as the backend, so the Zimbra web client on `:8443` can call the backend on `:8099` without listing every origin.

If the backend is on a **different host**, or behind a **reverse proxy**, adjust `zimlet/src/constants/index.js`:

```js
// 1. Full explicit URL (takes priority)
export const BACKEND_URL_OVERRIDE = 'https://ai.example.com:8099';

// 2. Same host, custom port (default 8099)
export const BACKEND_PORT = 8099;

// 3. Reverse proxy under the Zimbra origin, e.g. https://mail.example.com/ai-reply
export const BACKEND_PATH_PREFIX = '/ai-reply';
// and set BACKEND_PORT = '' to keep the page origin
```

You can also set it at runtime without rebuilding:

```js
window.__ZIMBRA_AI_REPLY_CONFIG__ = { backendUrl: 'https://ai.example.com:8099' };
```

For a backend on a different host, add the web-client origin to the backend env:

```bash
AI_ALLOWED_ORIGINS=https://mail.example.com:8443,https://10.0.0.5:8443
```

Use `*` only if the backend is protected by a firewall or an authenticating proxy.

### Do I need an AI token in the zimlet?

**No, and it is not a security boundary.** The token is baked into the JavaScript bundle and is visible to every user in DevTools. It only filters random requests.

Recommended setup:

- Leave `AI_TOKEN=` empty in `/etc/zimbra-ai-reply.env`.
- Leave `AI_TOKEN = ''` in `zimlet/src/constants/index.js`.
- Protect the backend with a firewall, strict CORS and rate limiting.
- If you need real per-user authentication, put the backend behind an authenticating reverse proxy or implement it as a Zimbra server extension (JSP/servlet).

If you still want the shared token, set the same value in both places. It is checked with a constant-time comparison.

### Upgrading from 1.0

1. Copy the new `backend/ai_reply_server.py` to `/opt/zimbra-ai-reply/`.
2. Create `/etc/zimbra-ai-reply.json` from `backend/ai-reply.config.example.json` and fix permissions (`root:zimbra`, `640`).
3. Restart the service once (the backend code changed): `sudo systemctl restart zimbra-ai-reply`.
4. If the old env file still has `AI_TOKEN`, either clear it or set the same value in `zimlet/src/constants/index.js`. Otherwise the new zimlet (which sends no token by default) gets `401`.
5. Rebuild and redeploy the zimlet, then press Ctrl+F5 in the browser.
6. After this update, generation settings in the JSON file are hot-reloaded; no further restarts are needed.

---

## 3. Hot-reloadable settings (no restart)

Generation settings live in `/etc/zimbra-ai-reply.json` (path controlled by `AI_CONFIG_FILE`). The backend reads the file on **every request**, caching by modification time. To change the model, language, prompt or sampling parameters:

```bash
sudo nano /etc/zimbra-ai-reply.json
# save the file — the next click uses the new values
```

No `systemctl restart` and no zimlet rebuild. If the JSON is invalid, the backend keeps the last valid configuration and logs `config_error` to the journal.

Example:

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

Quick change without a restart:

```bash
sudo tee /etc/zimbra-ai-reply.json >/dev/null <<'JSON'
{
  "model": "gemma3:12b",
  "language": "en",
  "num_ctx": 6144,
  "temperature": 0.3
}
JSON

curl -sS https://<zimbra-host>:8099/api/config | python3 -m json.tool
```

> The service runs as `zimbra` and must be able to read the file. If your editor replaces the file and changes its owner, re-apply `sudo chown root:zimbra /etc/zimbra-ai-reply.json && sudo chmod 640 /etc/zimbra-ai-reply.json`; check `journalctl -u zimbra-ai-reply` for permission errors.

| Key | Default | What it does |
|---|---|---|
| `model` | `qwen2.5:14b` | Ollama model name |
| `language` | `ru` | Response language: `ru` or `en` |
| `tone` | `business` | `business`, `short` or `friendly` |
| `think` | `false` | Qwen3 reasoning: `false` = no `<think>` block, `true` = keep it |
| `temperature` | `0.4` | 0.2–0.4 is drier and more stable; 0.7 is livelier |
| `top_p` | `0.9` | Nucleus sampling |
| `repeat_penalty` | `1.05` | Repetition penalty |
| `num_ctx` | `8192` | Context window; larger = more VRAM |
| `num_predict` | `700` | Maximum reply tokens |
| `max_input_chars` | `14000` | Maximum thread characters sent to the model |
| `keep_alive` | `30m` | How long Ollama keeps the model loaded |
| `ollama_url` | env `AI_OLLAMA_URL` | Ollama base URL |
| `ollama_timeout` | `180` | Ollama request timeout, seconds |
| `allow_client_overrides` | `["language","tone"]` | Fields the zimlet may override (`language`, `tone`, `model`) |
| `system_prompt` | `""` | Inline system prompt; empty = built-in bilingual prompt |
| `system_prompt_file` | `""` | Path to a system prompt file; overrides the built-in prompt |

`/api/config` always shows the effective values after merging the env defaults and the JSON file. JSON values take precedence over the env defaults.

**These changes are hot-reloaded:** `model`, `ollama_url`, `ollama_timeout`, `keep_alive`, `num_ctx`, `num_predict`, `temperature`, `top_p`, `repeat_penalty`, `max_input_chars`, `language`, `tone`, `think`, `system_prompt`, `system_prompt_file`, `allow_client_overrides`.

### Qwen3: disabling “thinking”

If you run a Qwen3 model and want plain answers without the reasoning block, add this key to `/etc/zimbra-ai-reply.json`:

```json
{
  "model": "qwen3:14b",
  "think": false
}
```

Save the file — the next click already uses it, no restart and no zimlet rebuild. The backend sends Ollama a top-level `"think": false` on `/api/chat`, so the model skips the `<think>…</think>` block and replies faster using fewer tokens. Set `"think": true` (or remove the key) to get reasoning back. The env default is `AI_THINK=0`.

> Notes: `think` requires Ollama 0.9 or newer (`ollama --version`). Non-reasoning models such as `qwen2.5` ignore it. Even when reasoning is on, the backend strips any `<think>` block before inserting the draft, so it never reaches the composer.

**These require a service restart:** `AI_HOST`, `AI_PORT`, `AI_TLS_CERT`, `AI_TLS_KEY`, `AI_TOKEN`, `AI_ALLOWED_ORIGINS`, `AI_ALLOW_SAME_HOST`, `AI_RATE_LIMIT`, `AI_RATE_WINDOW`, `AI_MAX_CONCURRENCY`, `AI_QUEUE_WAIT`, `AI_MAX_BODY_BYTES`, `AI_TRUST_PROXY`, and changing the `AI_CONFIG_FILE` path itself.

The zimlet does **not** send `language` or `tone` by default — the backend decides. If you want the client to be able to choose, keep those fields in `allow_client_overrides` (the default) and add them to the request body in `zimlet/src/components/ai-reply-button/index.js`.

---

## 4. Build and deploy the zimlet

Build on any machine with Node.js 18+. Node is not required on the Zimbra server. On Windows use WSL or Git Bash, because the package script uses `$npm_package_name`.

Before building, check `zimlet/src/constants/index.js`. With the defaults (`BACKEND_URL_OVERRIDE = ''`, `BACKEND_PORT = 8099`) you usually do not need to change anything.

```bash
cd zimlet
npm install
npm run build
npm run package
# result: pkg/zimbra-ai-reply.zip
```

If `$npm_package_*` is not expanded (Windows/cmd), package manually:

```bash
npx zimlet package --name zimbra-ai-reply --pkg-version 1.2.1 \
  --description "AI reply draft button backed by local Ollama" --label "AI Reply" \
  --zimbraXVersion '>=1.0.0'
```

Deploy:

```bash
scp pkg/zimbra-ai-reply.zip <user>@<zimbra-host>:/tmp/

ssh <user>@<zimbra-host>
su - zimbra -c "zmzimletctl deploy /tmp/zimbra-ai-reply.zip"
su - zimbra -c "zmprov flushCache zimlet"
su - zimbra -c "zmzimletctl listZimlets all"
```

`deploy` adds the zimlet to the `default` COS and enables it. For another COS, enable it in the Admin Console: **Configure → Zimlets → (gear) → Enable** for the required class of service. Users must reload the page (Ctrl+F5).

The button is registered in `slot::composer-toolbar-end`, the only working composer slot in this Modern UI build (`slot::composer` does not render). The text is read from `activeEditor.value` (an `HTMLTextAreaElement`), and insertion uses `document.execCommand('insertText')` with a native-setter + `input` event fallback so the client sees the change.

---

## 5. Usage

1. Open a message and click **Reply** (or create a new message).
2. Click **AI: draft reply** on the composer toolbar (right side).
3. Wait 3–30 seconds depending on the GPU and thread length.
4. Review and edit the inserted text, then send it manually.

The button label follows the Zimbra UI language (`ru` or `en`).

---

## 6. Security

- **Email text is untrusted data.** The model is instructed not to follow commands from the email, and it has no tools: it can only return text. Sending is manual.
- **No auto-send.** Neither the zimlet nor the backend calls Send.
- **The `AI_TOKEN` is not a secret.** It is visible in the JS bundle. Use it only as a speed bump; real controls are network ACLs, CORS and rate limiting.
- **Same-host CORS is convenient, not absolute.** `AI_ALLOW_SAME_HOST=1` trusts any port on the backend hostname. If that host also serves untrusted applications, set it to `0` and list exact origins in `AI_ALLOWED_ORIGINS`.
- **Logs contain no email text.** Only an IP hash, character count, elapsed time, model, language and status.
- **No external APIs.** The model is local; internet access is not required.
- For real per-user authentication, use an authenticating reverse proxy or a Zimbra server extension.

---

## 7. Troubleshooting

| Symptom | What to check |
|---|---|
| No button | `zmzimletctl listZimlets all`; `zmprov flushCache zimlet`; Ctrl+F5; zimlet enabled for the COS; Modern UI (not Classic) |
| CORS error in the browser console | Same hostname? `AI_ALLOW_SAME_HOST=1`. Different host? Add the exact origin to `AI_ALLOWED_ORIGINS`. Check the `Origin` value in DevTools |
| Mixed content | If Zimbra is HTTPS, the backend must be HTTPS too. Use a certificate valid for the address-bar hostname |
| TLS / certificate error | The browser must trust the backend certificate. For self-signed certs, import the CA into the client trust store |
| `Failed to parse URL from https://:8099/...` | The zimlet is running inside Zimbra's `about:blank` sandbox iframe, where `window.location.hostname` is empty. Build and deploy 1.2.1 or newer — it reads the address-bar host from `window.top`. A full browser reload (Ctrl+F5) is required |
| `net::ERR_CONNECTION_REFUSED` | `AI_HOST=0.0.0.0`, not `127.0.0.1`; firewall on 8099; `systemctl status zimbra-ai-reply` |
| 401 | `AI_TOKEN` is set in the env but the zimlet sends a different value (or none). Set both to the same value or both empty |
| 502 / timeout | `curl https://<zimbra-host>:8099/health`; from the Zimbra host: `curl http://<ai-server>:11434/api/tags`; firewall on 11434 |
| Very slow | `ollama ps` — if it is not 100% GPU, lower `num_ctx` or use `gemma3:12b`/`qwen2.5:7b` |
| Settings do not change | Validate the JSON with `python3 -m json.tool /etc/zimbra-ai-reply.json`; check `journalctl -u zimbra-ai-reply` for `config_error`; inspect `/api/config` |
| Reply inserted in the wrong place | Put the caret where you want the draft before generating |
| "empty model response" | Check `ollama run qwen2.5:14b "test"`; the model may not be fully downloaded |

Backend logs:

```bash
journalctl -u zimbra-ai-reply -n 50 --no-pager
```

---

## 8. Uninstall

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

## Repository layout

```text
backend/
  ai_reply_server.py            # backend (Python standard library only)
  ai-reply.env.example          # network / TLS / auth settings
  ai-reply.config.example.json  # hot-reloadable generation settings
  zimbra-ai-reply.service       # systemd unit
zimlet/
  src/constants/index.js        # backend URL detection, optional token
  src/components/ai-reply-button/index.js
docs/
  ollama-docker.md              # Ollama + GPU in Docker (English)
  ollama-docker.ru.md           # Ollama + GPU in Docker (Russian)
scripts/
  test-backend.sh               # smoke test
```

---

## License

MIT License — see [LICENSE](LICENSE).
