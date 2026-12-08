/* QQ 机器人控制台前端：原生 JS，无框架、无构建 */

// 自 web/app.js 拆分（原行号 1-2、15760）——入口：只负责按原文顺序加载模块并启动。
// 源码在 web-src/*.ts，`npm run build:ts` 编译成 web/*.js（浏览器原生 ESM，不打包）。
// 模块按原文件出现顺序 import：各模块顶层 IIFE（事件绑定、轮询）的执行顺序与原文一致。
import './state.js';
import './dom.js';
import './api.js';
import './bots.js';
import './appearance.js';
import './fmt.js';
import './nav.js';
import './pages-overview.js';
import './pages-config.js';
import './pages-plugins.js';
import './pages-people.js';
import './p1.js';
import './pages-dev.js';
import './chat.js';
import { boot } from './boot.js';

boot();
