# Progress

Last updated 1 January 2027. "Tested" means an automated test covers it.

| Phase | State |
|---|---|
| 1. Train and evaluate a detector | Done and tested, one category |
| 2. FastAPI inference | Done and tested |
| 3. Camera capture and heatmap review | Browser: done and tested. Phone: written, never run on a device |
| 4. Store inspections in ASP.NET Core | Done and tested |
| 5. Review dashboard | Done and tested |
| 6. Human approval and n8n | Done. Approval and steps tested; n8n itself was run by hand |
| 7. Marker AR | Written. Pose and tracking tested with generated pictures, never with a camera |
| 8. On-device inference | Written. Scoring tested on a computer against the Python service, never on a phone |
| 9. Digital twin and telemetry simulator | Done and tested. All telemetry is simulated |
| 10. Marketing site, benchmarks, docs | Done and tested. The site is not hosted |

## Tested

- **Vision service, 15 tests:** split without leakage, calibration, metrics match the scores, photo quality, unsupported
  category, missing and tampered models, service key.
- **Inspection API, 32 tests, real PostgreSQL:** capture to one work order, retries, duplicates, tenant isolation, roles,
  sign-in and accounts, signed links, image deletion and retention, telemetry, workflows and repeated deliveries.
- **Simulator, 7 tests.**
- **Edge package, 36 tests:** same answers as the Python service, model install and rollback, offline queue, marker pose,
  tracking loss.
- **Dashboard, 11 browser tests** and **marketing page, 10 browser tests:** both include axe and overflow checks at 390, 768,
  1440 and 1920 px wide.

## Checked by hand

- The eight workflows import into n8n and run, except error recovery, which has not been triggered there.
- The MQTT broker drops messages from the simulator to another tenant and from the API account, and refuses anonymous clients.

## Partly implemented

- Photo quality: blur and exposure are checked. Framing is not.
- Sign-in: accounts with passwords, and demo roles. No external identity provider.
- Images are stored on local disk, not in object storage.
- Rate limiting exists but no test covers it.
- The link between a marker and an asset is stored on one phone only.

## Not implemented

- The assistant that answers questions from documents
- Terraform, monitoring dashboards and deployment
- Automated tests of the phone screens

## Blocked

- Running the phone app, phone timings and AR alignment need Xcode or the Android SDK, and a device.
- CI is written but not published. The GitHub login used for the push may not add workflow files.
