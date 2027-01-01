import { Alert, Image, Pressable, Text, View } from "react-native";
import { discard, photo, sync, useStore } from "./store";
import { c, type } from "./theme";
import { Button, Page } from "./ui";
import { DECISION, partName, QUEUE, when } from "./words";

export function History({ onOpen, onBack }: { onOpen: (key: string) => void; onBack: () => void }) {
  const { items, assets, online } = useStore();
  const waiting = items.some((i) => i.state === "waiting");
  return (
    <Page title="On this phone" onBack={onBack}>
      <Text style={type.small}>Sent photos are removed from this phone after seven days. The server keeps its own copy.</Text>
      {waiting ? <Button kind="primary" disabled={!online} onPress={() => { void sync(true); }}>{online ? "Send now" : "Sends when online"}</Button> : null}
      {items.length ? null : <Text style={type.body}>No inspections yet. Take a photo to start.</Text>}
      {items.map((i) => (
        <View key={i.key} style={{ borderTopWidth: 1, borderColor: c.border, paddingTop: 14, gap: 10 }}>
          <Pressable onPress={() => onOpen(i.key)} accessibilityRole="button" style={{ flexDirection: "row", gap: 14 }}>
            <Image source={{ uri: photo(i.image).uri }} style={{ width: 72, height: 72, backgroundColor: c.surface }} />
            <View style={{ flex: 1 }}>
              <Text style={type.body}>{assets.find((a) => a.id === i.assetId)?.tag ?? "Asset"}, {partName(i.component)}</Text>
              <Text style={type.small}>{when(i.capturedAt)}, {i.source}</Text>
              <Text style={[type.small, i.state === "refused" && { color: c.critical }]}>{QUEUE[i.state]}{i.edge ? `, preliminary: ${DECISION[(JSON.parse(i.edge) as { decision: keyof typeof DECISION }).decision]}` : ""}</Text>
            </View>
          </Pressable>
          {i.state === "waiting" || i.state === "refused" ? <Button kind="danger" onPress={() => Alert.alert("Delete this photo?", "It has not been sent. Deleting cannot be undone.", [{ text: "Keep it", style: "cancel" }, { text: "Delete", style: "destructive", onPress: () => { void discard(i); } }])}>Delete</Button> : null}
        </View>
      ))}
    </Page>
  );
}
