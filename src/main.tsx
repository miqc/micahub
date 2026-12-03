import React from "react";
import ReactDOM from "react-dom/client";
import "@charcoal-ui/theme/css/v2/dark.css";
import "@charcoal-ui/react/dist/index.css";
import "katex/dist/katex.min.css";
import "./index.css";
import App from "./App";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
