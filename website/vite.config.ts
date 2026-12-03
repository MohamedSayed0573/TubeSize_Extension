import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig(({ command }) => ({
    base: command === "build" ? "/TubeSize_Extension/" : "/",
    plugins: [react(), tailwindcss()],
}));
