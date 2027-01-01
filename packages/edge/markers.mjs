// Writes the printable marker sheets: node packages/edge/markers.mjs
import { writeFileSync } from "node:fs";
import { AR } from "./src/vendor/aruco.js";

const dictionary = new AR.Dictionary("ARUCO_MIP_36h12"), folder = new URL("../../docs/markers/", import.meta.url);
for (const [size, count] of [[40, 12], [60, 6], [100, 2]]) {
  const one = (id) => {
    const svg = dictionary.generateSVG(id), units = Number(svg.match(/viewBox="0 0 (\d+)/)[1]);
    // The SVG has a white margin of one unit. The size that counts is the black square inside it.
    return `<figure>${svg.replace("<svg ", `<svg role="img" aria-label="Marker ${id}" style="width:${size * units / (units - 2)}mm;height:${size * units / (units - 2)}mm" `)}<figcaption>Marker ${id}, ${size} mm. Asset: ____________</figcaption></figure>`;
  };
  writeFileSync(new URL(`markers-${size}mm.html`, folder), `<!doctype html>
<html lang="en"><meta charset="utf-8"><title>VANTA markers ${size} mm</title>
<style>
@page { size: A4; margin: 12mm } body { margin: 0; width: 186mm; font: 9pt system-ui, sans-serif; color: #000; background: #fff }
main { display: flex; flex-wrap: wrap; gap: 5mm 8mm } figure { margin: 0; break-inside: avoid } svg { display: block } figcaption { margin-top: 1mm }
.rule { width: 100mm; border: solid #000; border-width: 0 .3mm .3mm; height: 3mm; margin: 0 0 1mm }
</style>
<div class="rule"></div><p style="margin:0 0 5mm">Print at 100%. This line must measure 100 mm. If it does not, turn off "fit to page".</p>
<main>${Array.from({ length: count }, (_, id) => one(id)).join("\n")}</main></html>
`);
}
