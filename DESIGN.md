# VANTA design direction

## Personality
An inspection bench, not a marketing dashboard. The photograph is the evidence and gets the most space. Everything
else exists to help one person decide about one image.

## Principles
1. **Evidence first.** The image is the largest thing on every screen that has one. Overlays can always be turned off.
2. **One signature element: the score rule.** A ruler with the calibrated threshold as a fixed tick and the score as a
   marker. It shows distance from the threshold and never a percentage, because the score is not a probability.
3. **Lime means "act here".** Signal green marks the primary action, focus and the score marker. It never means "good".
4. **State is written out.** Every state has a word and a shape. Colour only repeats it.
5. **Provenance is visible.** Live, recorded, synthetic and simulated data carry that word next to the data.

## Tokens
| Role | Value |
|---|---|
| Canvas / Surface / Raised | `#080B0E` / `#101419` / `#171D23` |
| Border | `#28313A` |
| Text / Secondary / Muted | `#F1F4F7` / `#A1ACB7` / `#8593A1` |
| Signal / Info / Warning / Critical | `#B9F55B` / `#65BFFF` / `#FFB454` / `#FF626D` |

Radii 6, 10 and 16. Easing `cubic-bezier(0.22, 1, 0.36, 1)`. Content is capped at 1680px.

## Type
Geist Sans for reading. IBM Plex Mono only for values someone would copy or compare: codes, scores, versions, times.

## Layout
Desktop: a 200px text rail, then content divided by rules rather than cards. The inspection page is a wide image with a
360px decision column. Below 900px the rail becomes a bottom bar and the decision column follows the image.

## Motion
Only state changes move: the heatmap fades and the score marker slides once. `prefers-reduced-motion` removes both.

## Operations pages
- Live readings are small multiples with one shared time axis, never a wall of gauges. Limits are drawn as ticks, like the score rule.
- The twin is the largest thing on its page. Parts are named in a list beside it, so nothing depends on hitting a small mesh.
  The exploded view takes 1200 ms, or is instant with reduced motion.
- Workflows are an ordered list of steps with the last real execution, not a decorative node graph.
- Below 900px the bottom bar keeps the four daily pages and a More menu holds the rest.

## Phone app
- One hand, 390x844 first. The live picture fills the screen; everything touchable sits in the bottom third.
- The four corners are not decoration: what is inside them is exactly the square that gets inspected and sent.
- The mode (Server, Phone, Replay) is always written at the top. It says where the answer comes from.
- A result made on the phone is called preliminary everywhere, until the server has decided.
- Anchored labels exist only while a marker is tracked. When it is lost they fade within half a second and the status says so.
  A heatmap is only ever drawn on a still photo.
- 20px gutters, 48px targets, 76px shutter, 28px corners with a 2px line, 24px sheet radius. Words instead of unlabelled icons.

## Marketing page
- One machine, one scroll. The same motor as in the twin is the only hero object; type stays at the left edge and never sits on it.
- Six chapters, each proves one thing. The detection chapter shows a recorded result with its real numbers, or says that none is
  installed. No invented customers, counters or percentages.
- Scroll position alone decides the picture, so scrolling back looks the same. Reduced motion and weak devices get still chapters.
- Numbers are read from the model manifests at build time, never typed in.

## References studied
- Seen as screenshots: Krea, Oz Gultekin, basement.studio, Mage, Matveyan, Novu. Taken from them: hairline structure
  over cards, small mono metadata against a large grotesk, a single accent on near-black.
- Read as page text only, not seen: Linear, Cognex, LandingAI, Rerun, Roboflow, Recent.design. Taken from them: how
  review work is worded.
- Refero and regards.design could not be reached in this session.

For the operations pages: Hugging Face, Blockstream, GitHub Desktop, GitKraken (labels on leader lines), Scale and Krea,
all through the Inspo archive.

For the marketing page, seen as thumbnails through Inspo: GitHub Features, Superlist, GitHub Desktop, Warp, Newglyph. Read
as text only: Liveblocks, n8n Features. Taken from them: left-aligned display type, a hero that is complete inside the
first viewport, one vertical rhythm, and no centred gradient hero.
