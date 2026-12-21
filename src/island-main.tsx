import "./tauriInit";
import React from "react";
import ReactDOM from "react-dom/client";
import { DynamicIslandApp } from "./island/DynamicIslandApp";
import "@fontsource-variable/golos-text";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource-variable/pixelify-sans";
import "./styles/island.css";

ReactDOM.createRoot(document.getElementById("island-root")!).render(
  <React.StrictMode>
    <DynamicIslandApp />
  </React.StrictMode>
);
