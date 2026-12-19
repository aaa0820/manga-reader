import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";

// Tauri 2 推荐的 Vite 配置：固定端口、忽略 src-tauri 变更
export default defineConfig({
  plugins: [vue()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**"] },
  },
  envPrefix: ["VITE_", "TAURI_ENV_*"],
  build: {
    // pdf.js 用顶层 await，safari13 目标过不去；安卓 WebView/桌面 WebView2 均支持 es2022
    target: "es2022",
    minify: !process.env.TAURI_ENV_DEBUG ? "esbuild" : false,
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
  },
});
