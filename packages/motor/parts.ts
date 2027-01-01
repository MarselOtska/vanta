// Kept apart from the scene so that a page can name the parts without loading three.
export const parts = ["housing", "rotor", "stator", "bearings", "fan", "shaft", "terminal-box"] as const;
export type Part = (typeof parts)[number];
export const partLabel: Record<Part, string> = {
  housing: "Outer housing", rotor: "Rotor", stator: "Stator", bearings: "Bearings", fan: "Cooling fan", shaft: "Shaft", "terminal-box": "Terminal box",
};
