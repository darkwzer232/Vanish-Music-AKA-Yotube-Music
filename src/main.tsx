import "./tauriInit";
import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import "@fontsource-variable/golos-text";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource-variable/roboto-flex";
import "@fontsource-variable/unbounded";
import "./styles/globals.css";
import "./styles/themes.css";
import "./styles/glass.css";
import "./styles/hifi.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
