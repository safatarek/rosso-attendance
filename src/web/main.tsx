import "@fontsource/audiowide/latin-400.css";
import "@fontsource-variable/archivo/wdth.css";
import "@fontsource-variable/cairo";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";
import { isNative } from "./tracker";

createRoot(document.getElementById("root")!).render(<App />);
if (!isNative && "serviceWorker" in navigator && import.meta.env.PROD) void navigator.serviceWorker.register("/sw.js");
