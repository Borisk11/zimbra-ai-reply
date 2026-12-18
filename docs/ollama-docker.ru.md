# Ollama в Docker с GPU NVIDIA (русская инструкция)

[English version](ollama-docker.md) | **Русский**

## Как выглядит нормальная работа

```bash
nvidia-smi
```

Должен быть виден процесс `/usr/lib/ollama/llama-server` с занятой памятью, например:

```text
| 0  Tesla T4   ...  9377MiB / 16384MiB
|   PID   C   /usr/lib/ollama/llama-server   9374MiB
```

```bash
docker exec ollama ollama ps
```

В колонке `PROCESSOR` должно быть `100% GPU`. Если `100% CPU` или `xx% GPU / xx% CPU` — проблема описана ниже.

> `docker inspect ollama --format '{{.HostConfig.Runtime}}'` может вернуть `null` — это **нормально**. При `--gpus all` проброс идёт через device requests / hooks NVIDIA, а не через поле `Runtime`. Главный критерий — процесс `llama-server` в `nvidia-smi` и `100% GPU` в `ollama ps`.

Реальный пример на Tesla T4 (16 ГБ): `qwen2.5:14b` занимает ~9.7 ГБ в VRAM, кэш промпта 8192 токенов добавляет ~0.75 ГБ, генерация ~13–14 токен/с. Это ожидаемо для 14B Q4 на T4.

## 1. Драйвер и Container Toolkit на хосте

```bash
nvidia-smi
```

```bash
curl -fsSL https://nvidia.github.io/libnvidia-container/gpgkey \
  | sudo gpg --dearmor -o /usr/share/keyrings/nvidia-container-toolkit-keyring.gpg
curl -s -L https://nvidia.github.io/libnvidia-container/stable/deb/nvidia-container-toolkit.list \
  | sed 's#deb https://#deb [signed-by=/usr/share/keyrings/nvidia-container-toolkit-keyring.gpg] https://#g' \
  | sudo tee /etc/apt/sources.list.d/nvidia-container-toolkit.list
sudo apt-get update && sudo apt-get install -y nvidia-container-toolkit
sudo nvidia-ctk runtime configure --runtime=docker
sudo systemctl restart docker
```

Проверка проброса:

```bash
docker run --rm --gpus all nvidia/cuda:12.6.0-base-ubuntu22.04 nvidia-smi
```

## 2. Запуск Ollama

**GPU нельзя добавить к уже существующему контейнеру** — пересоздайте его:

```bash
docker rm -f ollama
docker run -d --name ollama --gpus all \
  -p 11434:11434 \
  -e OLLAMA_HOST=0.0.0.0:11434 \
  -e OLLAMA_KEEP_ALIVE=30m \
  -e OLLAMA_FLASH_ATTENTION=1 \
  -e OLLAMA_KV_CACHE_TYPE=q8_0 \
  -e OLLAMA_NUM_PARALLEL=1 \
  -e OLLAMA_MAX_LOADED_MODELS=1 \
  -v ollama:/root/.ollama \
  --restart unless-stopped \
  ollama/ollama
```

`OLLAMA_KEEP_ALIVE=30m` держит модель загруженной после запроса; `-1` — никогда не выгружать. Если в `ollama ps` колонка `UNTIL` показывает «3 minutes from now», значит последний клиент не передал `keep_alive`, и env-переменная не задана. Наш backend передаёт `keep_alive: 30m` в каждом `/api/chat`, но env полезна для всех остальных клиентов (n8n, скрипты, `ollama run`).

Вариант для `docker compose` (compose v2):

```yaml
services:
  ollama:
    image: ollama/ollama
    restart: unless-stopped
    ports:
      - "11434:11434"
    environment:
      OLLAMA_HOST: 0.0.0.0:11434
      OLLAMA_KEEP_ALIVE: 30m
      OLLAMA_FLASH_ATTENTION: "1"
      OLLAMA_KV_CACHE_TYPE: q8_0
      OLLAMA_NUM_PARALLEL: "1"
      OLLAMA_MAX_LOADED_MODELS: "1"
    volumes:
      - ollama:/root/.ollama
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              count: all
              capabilities: [gpu]
volumes:
  ollama:
```

## 3. Диагностика

| Симптом | Причина | Решение |
|---|---|---|
| `ollama ps` → `100% CPU` | Контейнер создан без `--gpus all` | Пересоздать контейнер |
| `nvidia-smi` внутри контейнера не работает | Не стоит Container Toolkit или Docker не перезапущен | Шаг 1 |
| В логах `CUDA error` / `driver too old` | Драйвер хоста старше CUDA в образе | Обновить драйвер |
| `xx% GPU / xx% CPU` | Модель не влезла в VRAM | `AI_NUM_CTX=6144`, или `gemma3:12b`, или `qwen2.5:7b`; проверить, что `OLLAMA_NUM_PARALLEL=1` |
| Модель выгружается через 3 минуты | Не задан `OLLAMA_KEEP_ALIVE` | Добавить env, пересоздать контейнер |
| Docker Desktop на Windows | Нужен WSL2 и драйвер с CUDA внутри WSL | Проверить `nvidia-smi` в WSL, включить GPU support в Docker Desktop, всё равно передавать `--gpus all` |
| Rootless Docker | Нет CDI-конфигурации | `sudo nvidia-ctk cdi generate --output=/etc/cdi/nvidia.yaml`, затем `--gpus all` |

Полезные команды:

```bash
docker exec ollama nvidia-smi
docker exec ollama ollama ps
docker logs ollama 2>&1 | tail -80
```

`OLLAMA_FLASH_ATTENTION=1` и `OLLAMA_KV_CACHE_TYPE=q8_0` только экономят VRAM — они не включают GPU. Если GPU не проброшен, они не помогут.

## 4. Связь с backend из этого проекта

- **Backend на сервере Zimbra (обычный процесс):** в `/etc/zimbra-ai-reply.env` указать `AI_OLLAMA_URL=http://<IP-ai-сервера>:11434`. Порт 11434 должен быть проброшен (`-p 11434:11434`) и открыт файрволом только для IP Zimbra.
- **Backend тоже в Docker на этом же хосте:** `127.0.0.1` внутри контейнера — это не Ollama. Используйте `http://ollama:11434` (общая docker-сеть) либо `http://host.docker.internal:11434` с `extra_hosts: ["host.docker.internal:host-gateway"]`.
- Проверка с хоста Zimbra:

```bash
curl http://<IP-ai-сервера>:11434/api/tags
```
