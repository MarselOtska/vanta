# Architecture

```mermaid
flowchart LR
  web["apps/web<br>dashboard"] -->|HTTPS, SignalR| api
  mobile["apps/mobile<br>phone app"] -->|HTTPS, offline queue| api
  api["services/inspection-api<br>ASP.NET Core"] -->|service key| vision["services/vision-service<br>FastAPI, ONNX Runtime"]
  api --> db[(PostgreSQL)]
  sim["services/telemetry-simulator"] -->|MQTT| broker[Mosquitto] -->|MQTT| api
  api -->|webhook + key| n8n["n8n, optional"]
  n8n -->|workflow key| api
  landing["apps/landing"] -. reads at build time .-> manifests["models/manifests"]
  vision --> manifests
```

## Who owns what

- **Inspection API.** The only place with state: tenants, roles, decisions, history, work orders, telemetry. Every
  permission is checked here. Clients hide buttons as a courtesy.
- **Vision service.** No state. It refuses a model whose hash differs from its manifest, and refuses to score a photo that
  is too blurred or too dark.
- **Phone app.** Can score a photo itself with the small model. That result is sent as *preliminary* and is never the
  decision. Photos taken offline wait in a local queue, and each carries a key made at capture, so sending twice stores one.
- **n8n.** Runs workflow steps when it is configured. Rules live once, in `Workflows.All` in the API. Without n8n the API runs
  the same steps itself, and a step already done is not repeated.
- **Simulator.** Publishes made-up motor readings. They are labelled "simulated" everywhere they are shown.

## When something fails

| Failure | What happens |
|---|---|
| Vision service down | Inspection is marked failed and can be retried. It never passes. |
| Model file changed or missing | The service refuses to score with it. |
| n8n down | The API takes the run over. |
| Same webhook or photo twice | The second one changes nothing. |
| Phone offline | Photos wait in the queue and are retried with growing pauses. |
| Marker out of sight | The label fades. |
| New phone model is bad | The user blocks it in the app settings, and the newest intact earlier version is used. |
