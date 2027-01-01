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

## References studied
- Seen as screenshots: Krea, Oz Gultekin, basement.studio, Mage, Matveyan, Novu. Taken from them: hairline structure
  over cards, small mono metadata against a large grotesk, a single accent on near-black.
- Read as page text only, not seen: Linear, Cognex, LandingAI, Rerun, Roboflow, Recent.design. Taken from them: how
  review work is worded.
- Refero and regards.design could not be reached in this session.

For the operations pages: Hugging Face, Blockstream, GitHub Desktop, GitKraken (labels on leader lines), Scale and Krea,
all through the Inspo archive.
