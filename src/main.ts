// 必须第一个 import：其它模块写 localStorage 之前先判断是不是全新安装
import "./firstLaunch";
import { createApp } from "vue";
import App from "./App.vue";
import { isAndroid, isTauri } from "./platform";
import { applyTheme } from "./store";
import "./style.css";

// 安卓 WebView 里 env(safe-area-inset-top) 常为 0，内容会压到状态栏下；
// 给一个最小顶部安全区兜底（桌面端不设，不受影响）。
if (isTauri && isAndroid) {
  document.documentElement.style.setProperty("--safe-top-min", "36px");
}

applyTheme();
createApp(App).mount("#app");
