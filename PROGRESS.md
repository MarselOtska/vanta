# Progress

Last updated 31 December 2026. "Tested" means an automated test covers it.

| Phase | State |
|---|---|
| 1. Train and evaluate a detector | Done and tested, one category |
| 2. FastAPI inference | Done and tested |
| 3. Camera capture and heatmap review | Partly done: in the browser, no native app |
| 4. Store inspections in ASP.NET Core | Done and tested |
| 5. Review dashboard | Partly done: overview, inspections, inspection detail, capture, model lab |
| 6. Human approval and n8n | Partly done: approval and a simulated work order. No n8n |
| 7. Marker AR | Not started |
| 8. On-device inference | Not started. A smaller model is exported but has not run on a phone |
| 9. Digital twin and telemetry simulator | Not started |
| 10. Marketing site, benchmarks, docs | Partly done: benchmarks, README and model card. No marketing site |

## Tested

**Vision service (15 tests):** split without leakage, threshold calibration, committed metrics match the committed scores,
blurred and dark photos get no score, unsupported category, missing model, tampered model, service key.

**Inspection API (14 tests, real PostgreSQL):** capture to one work order, unavailable inference and retry, retake
request, duplicate and concurrent uploads, reviewer-only decisions, no approval of your own capture, stale versions,
tenant isolation, missing token, signed image links, invalid images, EXIF removal.

**Browser (6 tests, full stack, local only):** capture to work order across two roles with live updates, a refused file,
and no overflow or axe violations on the main pages at 390, 768, 1440 and 1920 px wide.

## Partly implemented

- Photo quality: blur and exposure are checked. Framing is not.
- Roles: Technician, Supervisor and Quality Engineer. Plant Manager and Administrator are missing.
- Sign-in: demo roles only. There is no real identity provider.
- Images are stored on local disk, not in object storage.
- Rate limiting exists but no test covers it.

## Not implemented

- Deletion and retention policies
- Protected webhooks, n8n flows, reports, and the assets, compare and digital-twin pages
- Model rollback, offline capture and network-loss recovery
- Terraform, monitoring dashboards and deployment

## Blocked

- Phone timings need a physical device.
- Browser tests in CI need images that may be redistributed.
- CI is written but not published yet. The GitHub login used for the first push may not add workflow files.
