# Ollama in Docker with an NVIDIA GPU

**English** | [Русская версия](ollama-docker.ru.md)

## What a healthy setup looks like

```bash
nvidia-smi
```

You should see an `/usr/lib/ollama/llama-server` process using GPU memory, for example:

```text
| 0  Tesla T4   ...  9377MiB / 16384MiB
|   PID   C   /usr/lib/ollama/llama-server   9374MiB
```

```bash
docker exec ollama ollama ps
```

The `PROCESSOR` column must show `100% GPU`. If it shows `100% CPU` or a mixed `xx% GPU / xx% CPU`, see the diagnostics below.

> `docker inspect ollama --format '{{.HostConfig.Runtime}}'` may return `null` — this is **normal**. With `--gpus all`, the GPU is passed through device requests / NVIDIA hooks, not through the `Runtime` field. The real checks are the `llama-server` process in `nvidia-smi` and `100% GPU` in `ollama ps`.

A real Tesla T4 (16 GB) example: `qwen2.5:14b` uses about 9.7 GB of VRAM, an 8192-token prompt cache adds about 0.75 GB, and generation runs at roughly 13–14 tokens/s. This is expected for a 14B Q4 model on a T4.

## 1. Driver and Container Toolkit on the host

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

Check GPU passthrough:

```bash
docker run --rm --gpus all nvidia/cuda:12.6.0-base-ubuntu22.04 nvidia-smi
```

## 2. Start Ollama

**You cannot add a GPU to an existing container** — recreate it:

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

`OLLAMA_KEEP_ALIVE=30m` keeps the model loaded after a request; `-1` means never unload it. If `ollama ps` shows `UNTIL` as "3 minutes from now", the last client did not send `keep_alive` and the env variable is not set. Our backend sends `keep_alive: 30m` in every `/api/chat` request, but the env variable helps all other clients (n8n, scripts, `ollama run`).

Docker Compose (v2) variant:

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

## 3. Diagnostics

| Symptom | Cause | Fix |
|---|---|---|
| `ollama ps` → `100% CPU` | Container was created without `--gpus all` | Recreate the container |
| `nvidia-smi` inside the container fails | Container Toolkit is missing or Docker was not restarted | Step 1 |
| `CUDA error` / `driver too old` in logs | Host driver is older than the CUDA version in the image | Update the driver |
| `xx% GPU / xx% CPU` | Model does not fit in VRAM | `AI_NUM_CTX=6144`, or `gemma3:12b`, or `qwen2.5:7b`; check `OLLAMA_NUM_PARALLEL=1` |
| Model unloads after 3 minutes | `OLLAMA_KEEP_ALIVE` is not set | Add the env variable, recreate the container |
| Docker Desktop on Windows | Requires WSL2 and a CUDA driver inside WSL | Check `nvidia-smi` in WSL, enable GPU support in Docker Desktop, still pass `--gpus all` |
| Rootless Docker | No CDI configuration | `sudo nvidia-ctk cdi generate --output=/etc/cdi/nvidia.yaml`, then `--gpus all` |

Useful commands:

```bash
docker exec ollama nvidia-smi
docker exec ollama ollama ps
docker logs ollama 2>&1 | tail -80
```

`OLLAMA_FLASH_ATTENTION=1` and `OLLAMA_KV_CACHE_TYPE=q8_0` only save VRAM — they do not enable the GPU. If the GPU is not passed through, they will not help.

## 4. Connecting the backend from this project

- **Backend on the Zimbra host (regular process):** set `AI_OLLAMA_URL=http://<AI_SERVER_IP>:11434` in `/etc/zimbra-ai-reply.env`. Port 11434 must be published (`-p 11434:11434`) and restricted by the firewall to the Zimbra IP.
- **Backend also in Docker on the same host:** `127.0.0.1` inside the container is not Ollama. Use `http://ollama:11434` (shared Docker network) or `http://host.docker.internal:11434` with `extra_hosts: ["host.docker.internal:host-gateway"]`.
- Check from the Zimbra host:

```bash
curl http://<AI_SERVER_IP>:11434/api/tags
```
