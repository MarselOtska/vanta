# VANTA

Visual inspection for industrial parts. A trained model marks where a part looks unusual, a person decides, and only then
is a work order created.

VANTA is an open-source engineering project. It covers one part type today, a metal nut:

1. A technician takes or uploads a photo, in the browser or the phone app.
2. A PatchCore model, trained in this repository, returns an anomaly score and a heatmap.
3. The inspection is stored, and the dashboard updates live.
4. A supervisor compares the photo with the heatmap and confirms or rejects.
5. Confirming creates one **simulated** work order.

Around that path there are assets with a 3D twin, **simulated** motor telemetry over MQTT, eight workflows that run in n8n or
without it, accounts with five roles, image retention, and a marketing page.

**The phone app has never run on a phone or simulator.** It builds as a bundle and its inference, queue and marker code is
tested on a computer. [PROGRESS.md](PROGRESS.md) lists what is tested, partly done and missing.

![Model lab, showing the score of every held-out test image](docs/screenshots/model-lab.png)

## Measured results

MVTec AD `metal_nut`, 59 held-out test images (11 normal, 48 anomalous). Thresholds were set on separate validation
images.

| | `patchcore` (used for inspections) | `patchcore-lite` (experimental) |
|---|---|---|
| Missed anomalies | 2 of 48 | 0 of 48 |
| False alarms | 0 of 11 | 3 of 11 |
| Image AUROC | 0.994 | 0.992 |
| Pixel AUROC | 0.988 | 0.984 |
| Model time on CPU, median / P95 | 524 / 952 ms | 65 / 269 ms |
| Peak memory | 1089 MB | 238 MB |
| Model file | 238 MB | 18 MB |
| Time on a phone | Not measured | Not measured |

Timings come from 100 runs on an Apple silicon Mac that was busy with other work (load average about 25), so expect
better on an idle machine. Eleven normal images is a small sample: zero false alarms here does not mean zero in use. See the
[model card](docs/model-cards/metal_nut.md) for the limits.

## How it fits together

| Folder | What it is |
|---|---|
| `apps/web` | Dashboard, Next.js |
| `apps/mobile` | Phone app, Expo. See [docs/mobile.md](docs/mobile.md) |
| `apps/landing` | Marketing page, Vite |
| `services/inspection-api` | ASP.NET Core with PostgreSQL |
| `services/vision-service` | FastAPI with ONNX Runtime |
| `services/telemetry-simulator` | Simulated motor readings over MQTT |
| `packages/edge` | On-device scoring, marker pose and offline queue, shared with the phone app |
| `packages/motor` | The 3D motor used by the twin and the marketing page |
| `automation/n8n` | Eight workflows and their import script |

See [architecture](docs/architecture/README.md) and [decisions](docs/decisions/README.md).

- The **inspection API** owns all state: roles, tenants, review decisions, history and work orders.
- The **vision service** holds no state. It refuses a model whose hash does not match its manifest.
- If the vision service is down, the inspection is marked failed and can be retried. It never passes silently.

## Run it

You need Docker, .NET 10, Node 24 and [uv](https://docs.astral.sh/uv/). No paid services or API keys are used.

**1. Train the model.** Neither the dataset nor the model files are in this repository, because the dataset licence is
non-commercial. Download MVTec AD from [mvtec.com](https://www.mvtec.com/company/research/datasets/mvtec-ad), accept its
terms, and save the archive as `data/mvtec.tar.xz`. Then:

```sh
cd services/vision-service
uv sync --locked
uv run python -m vanta_vision.dataset metal_nut
uv run python -m vanta_vision.train metal_nut
```

Fitting took about 7 minutes on an Apple GPU. Training rewrites the manifest in `models/manifests`.

**2. Start each part in its own terminal,** from the repository root:

```sh
docker compose -f infrastructure/docker/compose.yml up -d --wait
```
```sh
cd services/vision-service
VISION_SERVICE_KEY=local-development-vision-key uv run uvicorn --factory vanta_vision.api:create_app --host 127.0.0.1 --port 8090
```
```sh
cd services/inspection-api
ASPNETCORE_ENVIRONMENT=Development ASPNETCORE_URLS=http://127.0.0.1:5180 dotnet run --no-launch-profile
```
```sh
cd apps/web
npm ci && npm run build && npm start
```

Open <http://127.0.0.1:3020> and pick a role. Use one role to capture and another to review: nobody can approve their own
capture.

Demo sign-in has no password and works only when `Demo:Enabled` is set, as it is in the development settings. Do not expose
it to a network. The keys in `appsettings.Development.json` are for local use only.

**3. Optional parts:**

```sh
# Simulated motor readings. Other scenarios: normal, dropout, out-of-order
(cd services/telemetry-simulator && uv run python simulator.py --scenario bearing-wear --history 30)
```
```sh
# n8n. Afterwards start the API with Workflow__Url=http://127.0.0.1:5679/webhook/
sh automation/n8n/import.sh
```
```sh
# Marketing page on http://127.0.0.1:3030
cd apps/landing && npm ci && npm run build && npm run preview
```

To show a recorded inspection on the marketing page, run `npm run recorded` there before the build, with the vision service
running. The photo comes from MVTec AD, so Git ignores it.

## Test it

```sh
(cd services/vision-service && uv run ruff check . && uv run pytest -q)
dotnet test services/inspection-api.tests          # starts its own PostgreSQL in Docker
(cd services/telemetry-simulator && uv run ruff check . && uv run pytest -q)
(cd packages/edge && npm ci && npm run typecheck && npm test)
(cd apps/mobile && npm ci && npm run typecheck)
(cd apps/web && npx playwright install --only-shell chromium && npx playwright test)
(cd apps/landing && npx playwright test)           # after npm run build
```

The dashboard tests need the full stack and the dataset.

## Safety

The score is a distance from normal examples. It is not a probability, and it does not name a defect. VANTA never controls
a machine or clears one for use. A person decides every case.

## Licence

The code is under the [MIT licence](LICENSE). MVTec AD is under CC BY-NC-SA 4.0 and is not included. Treat models trained
on it as non-commercial too. The marker detector in
`packages/edge/src/vendor` is js-aruco2, under its own [licence](packages/edge/src/vendor/LICENSE.txt).
