import { Geist_400Regular } from "@expo-google-fonts/geist/400Regular";
import { Geist_500Medium } from "@expo-google-fonts/geist/500Medium";
import { Geist_600SemiBold } from "@expo-google-fonts/geist/600SemiBold";
import { IBMPlexMono_400Regular } from "@expo-google-fonts/ibm-plex-mono/400Regular";
import { useFonts } from "expo-font";
import { addNetworkStateListener } from "expo-network";
import { StatusBar } from "expo-status-bar";
import { useEffect, useState } from "react";
import { BackHandler, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { Anchor } from "./Anchor";
import { Capture, useForeground } from "./Capture";
import { History } from "./History";
import { ResultScreen } from "./Result";
import { Settings } from "./Settings";
import { SignIn } from "./SignIn";
import { get, network, start, sync } from "./store";
import { c } from "./theme";
import { Notice } from "./ui";
import { problem } from "./words";

type Screen = { name: "signin" | "camera" | "history" | "settings" | "markers" } | { name: "result"; key: string };

export default function App() {
  const [fonts, fontError] = useFonts({ Geist: Geist_400Regular, "Geist-Medium": Geist_500Medium, "Geist-SemiBold": Geist_600SemiBold, PlexMono: IBMPlexMono_400Regular });
  const [screen, go] = useState<Screen>(() => ({ name: get().session ? "camera" : "signin" }));
  const [failed, setFailed] = useState(""), foreground = useForeground();
  const home = () => go({ name: "camera" });
  useEffect(() => {
    start().catch((e) => setFailed(problem(e)));
    const s = addNetworkStateListener((n) => network(n.isInternetReachable !== false && n.isConnected !== false));
    return () => s.remove();
  }, []);
  // Sends what is due while the app is open. The queue itself spaces out the attempts.
  useEffect(() => {
    if (!foreground) return;
    const id = setInterval(() => { if (get().items.some((i) => i.state === "waiting")) void sync(); }, 15_000);
    return () => clearInterval(id);
  }, [foreground]);
  useEffect(() => {
    const s = BackHandler.addEventListener("hardwareBackPress", () => { if (screen.name === "camera" || screen.name === "signin") return false; home(); return true; });
    return () => s.remove();
  }, [screen.name]);
  return (
    <SafeAreaProvider>
      <GestureHandlerRootView style={{ flex: 1, backgroundColor: c.canvas }}>
        <StatusBar style="light" />
        {failed ? <View style={{ padding: 20, paddingTop: 80 }}><Notice tone="critical">{`The storage of this phone could not be opened: ${failed}`}</Notice></View>
          : !fonts && !fontError ? null
          : screen.name === "signin" ? <SignIn onDone={home} />
          : screen.name === "history" ? <History onBack={home} onOpen={(key) => go({ name: "result", key })} />
          : screen.name === "settings" ? <Settings onBack={home} onSignIn={() => go({ name: "signin" })} />
          : screen.name === "markers" ? <Anchor onBack={home} />
          : screen.name === "result" ? <ResultScreen key={screen.key} itemKey={screen.key} onBack={home} />
          : <Capture onResult={(key) => go({ name: "result", key })} onHistory={() => go({ name: "history" })} onSettings={() => go({ name: "settings" })} onMarkers={() => go({ name: "markers" })} />}
      </GestureHandlerRootView>
    </SafeAreaProvider>
  );
}
