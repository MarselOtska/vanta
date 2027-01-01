// From a photo file to a decision, on the phone.
import { active, assess, framed, heatmap, inspect, type Manifest, type Pixels, type Quality, resize, type Result, SIZE } from "@vanta/edge";
import { AlphaType, ColorType, ImageFormat, Skia, type SkImage } from "@shopify/react-native-skia";
import { File } from "expo-file-system";
import { InferenceSession, Tensor } from "onnxruntime-react-native";
import { files, get, modelFile, photo } from "./store";

export type Local = Result & { manifest: Manifest };
/** Heatmaps of this run of the app. They are not stored: the server makes its own. */
export const results = new Map<string, Local>();

async function decode(uri: string) {
  const image = Skia.Image.MakeImageFromEncoded(Skia.Data.fromBytes(await new File(uri).bytes()));
  if (!image) throw new Error("This image cannot be opened. Use a JPEG or PNG photo.");
  return image;
}
/** Cuts the photo to what the corners showed and stores it. The stored file is both inspected here and sent, so phone and server judge the same pixels. */
export async function prepare(uri: string, key: string, screen: { width: number; height: number } | null, side: number) {
  const image = await decode(uri), width = image.width(), height = image.height();
  const cut = screen ? framed({ width, height }, screen, side) : { x: 0, y: 0, side: Math.min(width, height) };
  if (cut.side < SIZE) throw new Error(`The part inside the corners is only ${cut.side} pixels wide. Move closer or use a larger photo; ${SIZE} is the minimum.`);
  const w = screen ? cut.side : width, h = screen ? cut.side : height, scale = Math.min(1, 1600 / Math.max(w, h));
  const surface = Skia.Surface.Make(Math.round(w * scale), Math.round(h * scale));
  if (!surface) throw new Error("There is not enough memory for this photo.");
  surface.getCanvas().drawImageRect(image, Skia.XYWHRect(screen ? cut.x : 0, screen ? cut.y : 0, w, h), Skia.XYWHRect(0, 0, Math.round(w * scale), Math.round(h * scale)), Skia.Paint());
  surface.flush();
  const name = key + ".jpg";
  // Encoding again also drops location and camera data.
  await photo(name).write(surface.makeImageSnapshot().encodeToBytes(ImageFormat.JPEG, 95));
  return name;
}
function pixels(image: SkImage): Pixels {
  const width = image.width(), height = image.height();
  const data = image.readPixels(0, 0, { width, height, colorType: ColorType.RGBA_8888, alphaType: AlphaType.Unpremul });
  if (!data) throw new Error("The photo could not be read.");
  return { width, height, data, channels: 4 };
}

let loaded: { version: string; session: InferenceSession } | null = null;
let chosen: { category: string; key: string; manifest: Manifest } | null = null;
/** Hashing the file takes time, so the check runs once per start and after every change of the installed versions. */
export async function model(category: string) {
  const { installed, settings } = get(), key = installed.map((m) => m.modelVersion).join() + "|" + settings.blocked.join();
  if (chosen?.category === category && chosen.key === key) return chosen.manifest;
  const manifest = await active(files, category, settings.blocked);
  chosen = manifest && { category, key, manifest };
  return manifest;
}
export async function onPhone(name: string, category: string): Promise<Local> {
  const manifest = await model(category);
  if (!manifest) throw new Error(`No intact model for "${category}" is installed on this phone. Install one in Settings, or switch to Server.`);
  const image = pixels(await decode(photo(name).uri));
  const result = await inspect(image, manifest, async (input, dims) => {
    if (loaded?.version !== manifest.modelVersion) {
      const old = loaded; loaded = null;
      await old?.session.release();
      loaded = { version: manifest.modelVersion, session: await InferenceSession.create(modelFile(manifest.modelVersion).uri) };
    }
    const out = Object.values(await loaded!.session.run({ image: new Tensor("float32", input, dims) })).map((t) => t.data as Float32Array);
    const score = out.find((d) => d.length === 1), map = out.find((d) => d.length === SIZE * SIZE);
    if (!score || !map) throw new Error("The model returned an unusable result");
    return { score: score[0], map };
  });
  return { ...result, manifest };
}
/** Light and sharpness, with the limits of the installed model. Null when no model is installed: then the server checks. */
export async function quality(name: string, category: string): Promise<Quality | null> {
  const manifest = await model(category);
  return manifest && assess(resize(pixels(await decode(photo(name).uri))), manifest.quality);
}
export function overlay(r: Local) {
  return r.map && Skia.Image.MakeImage({ width: SIZE, height: SIZE, colorType: ColorType.RGBA_8888, alphaType: AlphaType.Unpremul }, Skia.Data.fromBytes(heatmap(r.map, r.manifest.heatmapRange)), SIZE * 4);
}
