import "@fontsource/audiowide/latin-400.css";
import "@fontsource-variable/archivo/wdth.css";
import "@fontsource-variable/cairo";
import { Component, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";
import { isNative } from "./tracker";

/** The phone's tracker runs apart from this screen, so a fault here never stops attendance. */
class Safety extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError = () => ({ failed: true });
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="card-page">
        <h1 dir="auto">حصلت مشكلة في الشاشة</h1>
        <p dir="auto">This screen stopped working. Your attendance is still being recorded.</p>
        <button className="primary big" onClick={() => location.reload()}>↻</button>
      </main>
    );
  }
}

createRoot(document.getElementById("root")!).render(<Safety><App /></Safety>);
if (!isNative && "serviceWorker" in navigator && import.meta.env.PROD) void navigator.serviceWorker.register("/sw.js");
