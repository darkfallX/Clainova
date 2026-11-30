// Draws the app icons (web/icon-192.png, web/icon-512.png) from the brand mark,
// on the page's paper colour, with room for Android's round mask.
//   node scripts/icons.mjs
import { chromium } from "playwright";
import fs from "node:fs";
const exe = ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(fs.existsSync);
const browser = await chromium.launch({ executablePath: exe, headless: true });
for (const size of [192, 512]) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  const w = Math.round(size * 0.56), h = Math.round(w * 26 / 34);
  await page.setContent(`<style>
    html,body{margin:0;width:${size}px;height:${size}px;background:#f6f5f1;display:grid;place-items:center}
    .mark{position:relative;width:${w}px;height:${h}px;border-radius:${Math.round(w * 0.09)}px;overflow:hidden;
      background:linear-gradient(33deg,#202e9d 0 46%,#3e51c4 47%);
      clip-path:polygon(0 18%,40% 44%,86% 2%,100% 39%,100% 98%,0 98%)}
    .mark::before{content:"";position:absolute;inset:0;background:#ff824b;clip-path:polygon(35% 44%,88% 0,100% 35%,54% 67%)}
  </style><div class="mark"></div>`);
  await page.screenshot({ path: "web/icon-" + size + ".png" });
  await page.close();
}
await browser.close();
console.log("Wrote web/icon-192.png and web/icon-512.png");
