import { existsSync, readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";
import { facts } from "./src/facts";

const json = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));

/** Fills {{name}} in index.html from the model manifests. An unknown name stops the build, so no number can be missing or typed in. */
const fill = (values: Record<string, string>): Plugin => ({
  name: "vanta-facts",
  transformIndexHtml: { order: "pre", handler: (html) => html.replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
    if (!(key in values)) throw new Error(`index.html asks for {{${key}}}, which no manifest provides`);
    return values[key]!;
  }) },
});

export default defineConfig(({ command }) => {
  const recorded = existsSync(new URL("public/recorded/result.json", import.meta.url)) ? json("public/recorded/result.json") : null;
  // Without a hosted demo the button leads to the instructions for running it, never to a dead address.
  const demo = process.env.VITE_DEMO_URL ?? (command === "serve" ? "http://127.0.0.1:3020" : "https://github.com/MarselOtska/vanta#run-it");
  return {
    base: "./",
    plugins: [fill(facts(json("../../models/manifests/metal_nut-patchcore.json"), json("../../models/manifests/metal_nut-patchcore-lite.json"), recorded, demo))],
  };
});
