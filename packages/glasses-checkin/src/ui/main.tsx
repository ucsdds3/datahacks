/**
 * Phone screen. It has no hardware access of its own: it asks the background
 * (src/background) over the channels in src/shared/channels.ts.
 */

import { createRoot } from "react-dom/client";
import { MentraProvider } from "@mentra/miniapp/ui";
import "../shared/channels";
import { App } from "./App";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element in index.html");

createRoot(root).render(
  <MentraProvider>
    <App />
  </MentraProvider>,
);
