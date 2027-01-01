import { StyleSheet } from "react-native";

export const c = {
  canvas: "#080B0E", surface: "#101419", raised: "#171D23", border: "#28313A", text: "#F1F4F7", secondary: "#A1ACB7", muted: "#8593A1",
  signal: "#B9F55B", info: "#65BFFF", warning: "#FFB454", critical: "#FF626D", scrim: "rgba(8,11,14,0.78)",
} as const;
export const GUTTER = 20;
export const type = StyleSheet.create({
  title: { fontFamily: "Geist-SemiBold", fontSize: 28, lineHeight: 34, color: c.text, letterSpacing: -0.5 },
  heading: { fontFamily: "Geist-SemiBold", fontSize: 18, lineHeight: 24, color: c.text },
  body: { fontFamily: "Geist", fontSize: 16, lineHeight: 23, color: c.text },
  small: { fontFamily: "Geist", fontSize: 14, lineHeight: 20, color: c.secondary },
  mono: { fontFamily: "PlexMono", fontSize: 13, lineHeight: 18, color: c.secondary },
});
