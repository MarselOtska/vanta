import { type ReactNode, useState } from "react";
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, type TextInputProps, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { c, GUTTER, type } from "./theme";

export function Button({ children, onPress, kind = "plain", disabled, busy, label }: { children: string; onPress: () => void; kind?: "primary" | "plain" | "danger"; disabled?: boolean; busy?: boolean; label?: string }) {
  const color = kind === "primary" ? c.canvas : kind === "danger" ? c.critical : c.text;
  return (
    <Pressable onPress={onPress} disabled={disabled || busy} accessibilityRole="button" accessibilityLabel={label ?? children} accessibilityState={{ disabled: !!disabled, busy: !!busy }}
      style={({ pressed }) => [s.button, kind === "primary" ? s.primary : s.plain, (pressed || disabled) && { opacity: disabled ? 0.45 : 0.75 }]}>
      {busy ? <ActivityIndicator color={color} /> : <Text style={[s.buttonText, { color }]}>{children}</Text>}
    </Pressable>
  );
}
export function Choice<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; name: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <View style={s.choice} accessibilityRole="radiogroup" accessibilityLabel={label}>
      {options.map((o) => (
        <Pressable key={o.value} onPress={() => onChange(o.value)} accessibilityRole="radio" accessibilityState={{ checked: o.value === value }} style={[s.option, o.value === value && s.chosen]}>
          <Text style={[s.buttonText, { color: o.value === value ? c.text : c.secondary }]}>{o.name}</Text>
        </Pressable>
      ))}
    </View>
  );
}
export function Row({ title, detail, chosen, onPress, children }: { title: string; detail?: string; chosen?: boolean; onPress?: () => void; children?: ReactNode }) {
  const body = (
    <>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={type.body}>{title}</Text>
        {detail ? <Text style={type.small}>{detail}</Text> : null}
      </View>
      {chosen ? <Text style={[type.small, { color: c.signal }]}>Chosen</Text> : children}
    </>
  );
  return onPress ? <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ selected: !!chosen }} style={({ pressed }) => [s.row, pressed && { backgroundColor: c.raised }]}>{body}</Pressable> : <View style={s.row}>{body}</View>;
}
export function Notice({ children, tone = "info" }: { children: ReactNode; tone?: "info" | "warning" | "critical" }) {
  return <View accessibilityRole="alert" accessibilityLiveRegion="polite" style={[s.notice, { borderLeftColor: c[tone] }]}><Text style={type.small}>{children}</Text></View>;
}
export function Field({ label, ...rest }: TextInputProps & { label: string }) {
  const [focused, setFocused] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      <Text style={type.small}>{label}</Text>
      <TextInput {...rest} accessibilityLabel={label} placeholderTextColor={c.muted} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} style={[s.input, focused && { borderColor: c.signal }]} />
    </View>
  );
}
export function Page({ title, onBack, children }: { title: string; onBack?: () => void; children: ReactNode }) {
  const safe = useSafeAreaInsets();
  return (
    <View style={{ flex: 1, backgroundColor: c.canvas }}>
      <ScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={{ padding: GUTTER, paddingTop: safe.top + 24, paddingBottom: 32, gap: 20, width: "100%", maxWidth: 640, alignSelf: "center" }}>
        <Text accessibilityRole="header" style={type.title}>{title}</Text>
        {children}
      </ScrollView>
      {/* The way back sits where the thumb is. */}
      {onBack ? <View style={{ padding: GUTTER, paddingTop: 12, paddingBottom: Math.max(safe.bottom, 12), borderTopWidth: 1, borderColor: c.border }}><Button onPress={onBack}>Back to camera</Button></View> : null}
    </View>
  );
}
export function Section({ title, children }: { title: string; children: ReactNode }) {
  return <View style={{ gap: 12, borderTopWidth: 1, borderColor: c.border, paddingTop: 20 }}><Text accessibilityRole="header" style={type.heading}>{title}</Text>{children}</View>;
}
export function Sheet({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  const safe = useSafeAreaInsets();
  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={{ flex: 1 }} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" />
      <View style={[s.sheet, { paddingBottom: safe.bottom + 16 }]} accessibilityViewIsModal>
        <Text accessibilityRole="header" style={type.heading}>{title}</Text>
        <ScrollView style={{ flexGrow: 0 }}>{children}</ScrollView>
        <Button onPress={onClose}>Done</Button>
      </View>
    </Modal>
  );
}
/** Distance of the score from the threshold. Never a percentage: the score is not a probability. */
export function ScoreRule({ score, threshold }: { score: number; threshold: number }) {
  const top = Math.max(threshold * 2, score * 1.1), at = (v: number) => `${Math.min(100, Math.max(0, v / top * 100))}%` as const;
  return (
    <View accessible accessibilityLabel={`Score ${score.toFixed(2)}, threshold ${threshold.toFixed(2)}`} style={{ gap: 6 }}>
      <View style={{ height: 28, justifyContent: "flex-end" }}>
        <View style={{ height: 1, backgroundColor: c.secondary }} />
        <View style={{ position: "absolute", left: at(threshold), bottom: 0, width: 2, height: 24, backgroundColor: c.text }} />
        <View style={{ position: "absolute", left: at(score), bottom: 0, width: 4, marginLeft: -1, height: 14, backgroundColor: c.signal }} />
      </View>
      <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
        <Text style={type.mono}>score {score.toFixed(2)}</Text><Text style={type.mono}>threshold {threshold.toFixed(2)}</Text>
      </View>
    </View>
  );
}
const s = StyleSheet.create({
  button: { minHeight: 48, borderRadius: 10, paddingHorizontal: 18, alignItems: "center", justifyContent: "center" },
  primary: { backgroundColor: c.signal }, plain: { backgroundColor: c.raised, borderWidth: 1, borderColor: c.border },
  buttonText: { fontFamily: "Geist-Medium", fontSize: 16 },
  choice: { flexDirection: "row", backgroundColor: c.surface, borderRadius: 10, borderWidth: 1, borderColor: c.border, padding: 3 },
  option: { flex: 1, minHeight: 48, alignItems: "center", justifyContent: "center", borderRadius: 7 }, chosen: { backgroundColor: c.border },
  row: { minHeight: 56, flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10, borderBottomWidth: 1, borderColor: c.border },
  notice: { borderLeftWidth: 3, paddingLeft: 12, paddingVertical: 4 },
  input: { minHeight: 48, borderRadius: 10, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface, color: c.text, paddingHorizontal: 14, fontFamily: "Geist", fontSize: 16 },
  sheet: { maxHeight: "75%", backgroundColor: c.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: GUTTER, gap: 16, borderTopWidth: 1, borderColor: c.border },
});
