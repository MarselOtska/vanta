# Decisions

| Decision | Reason | Cost |
|---|---|---|
| PatchCore for detection | Needs only photos of good parts, and shows where it looked | Does not name the defect. The large model is slow on a CPU |
| The score is shown against a threshold, never as a percentage | A distance is not a probability | Needs a sentence of explanation |
| One API owns all state | One place to check tenants and permissions | The API is the single point of failure |
| Signed image links that expire | Images never have a public address | Links in an old page stop working |
| n8n is optional | The demo must run without it, and a stopped n8n must not stop a decision | The API has to run the same steps |
| The phone result is preliminary | The small model raised 3 false alarms on 11 good parts | The user waits for the server to be sure |
| Marker-based AR with a small JavaScript detector | No paid SDK, works offline, can be tested without a phone | No placement without a marker |
| Plain functions instead of GSAP on the landing page | The scroll position alone decides the picture, which takes two short functions | No timeline editor |
| Images on local disk | The smallest thing that works for one machine | Needs object storage before a second API instance |
