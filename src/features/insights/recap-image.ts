/**
 * 把一份年度回顾画成 1080×1440 的分享图。
 *
 * 画法沿用 `@/features/share/render.ts` 的那套 canvas 手法（`document.fonts.ready`
 * 之后再量字、`roundRect` 画圆角块、`toBlob` 包成 Promise、结束后把画布尺寸归零
 * 释放显存），区别只有一点：这里不画封面缩略图，所以不需要 `ShareCoverCache`
 * 那套异步解码与缓存，一张图一次画完即可。
 *
 * 所有「算」的部分（柱高、文案、尺寸常量）都在 `recap-image-model.ts`，这个文件
 * 只负责摆位置和上色，方便纯逻辑被 node --test 覆盖。
 */

import type { Recap } from "./api";
import {
  RECAP_CHART,
  RECAP_IMAGE_HEIGHT,
  RECAP_IMAGE_WIDTH,
  RECAP_LAYOUT,
  barStride,
  barWidth,
  busiestMonth,
  chartTitleBaseline,
  monthBars,
  normalizeRecap,
  recapFooter,
  recapStats,
  recapTitle,
  recapVerdict,
  topGameText,
} from "./recap-image-model";

const FONT_STACK = '"Microsoft YaHei", "PingFang SC", sans-serif';

const COLOR = {
  /** 画布底色，和分享图保持一致，避免导出后在相册里显眼地发灰。 */
  background: "#111018",
  headerTop: "#30243f",
  headerBottom: "#15131e",
  title: "#fbf7ff",
  body: "#e9dff4",
  muted: "#b4a7c4",
  accent: "#c7a5f2",
  barIdle: "#3a2f4d",
  barPeak: "#c7a5f2",
  card: "#1b1824",
} as const;

function box(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
  color: string,
): void {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, radius);
  ctx.fill();
}

/** 单行文本按可用宽度截断，超出用省略号 —— 作品名可能很长，不能画到画布外。 */
function fitText(ctx: CanvasRenderingContext2D, text: string, width: number): string {
  if (ctx.measureText(text).width <= width) return text;
  const chars = Array.from(text);
  while (chars.length > 0 && ctx.measureText(`${chars.join("")}…`).width > width) chars.pop();
  return `${chars.join("")}…`;
}

function drawBackground(ctx: CanvasRenderingContext2D): void {
  ctx.fillStyle = COLOR.background;
  ctx.fillRect(0, 0, RECAP_IMAGE_WIDTH, RECAP_IMAGE_HEIGHT);
  const gradient = ctx.createLinearGradient(0, 0, RECAP_IMAGE_WIDTH, 420);
  gradient.addColorStop(0, COLOR.headerTop);
  gradient.addColorStop(1, COLOR.headerBottom);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, RECAP_IMAGE_WIDTH, 420);
}

function drawHeader(ctx: CanvasRenderingContext2D, recap: Recap): void {
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";

  ctx.fillStyle = COLOR.accent;
  ctx.font = `600 26px ${FONT_STACK}`;
  ctx.fillText("PLAYING RECAP", 88, 108);

  ctx.fillStyle = COLOR.title;
  ctx.font = `700 84px ${FONT_STACK}`;
  ctx.fillText(recapTitle(recap), 88, 216);

  ctx.fillStyle = COLOR.muted;
  ctx.font = `400 28px ${FONT_STACK}`;
  const verdict = fitText(ctx, recapVerdict(recap), RECAP_IMAGE_WIDTH - 176);
  ctx.fillText(verdict, 88, 278);

  ctx.fillStyle = COLOR.body;
  ctx.font = `400 30px ${FONT_STACK}`;
  const top = fitText(ctx, topGameText(recap), RECAP_IMAGE_WIDTH - 176);
  ctx.fillText(top, 88, 344);
}

/** 2 列 × 3 行的数字网格。 */
function drawStats(ctx: CanvasRenderingContext2D, recap: Recap): void {
  const stats = recapStats(recap);
  const left = 88;
  const top = RECAP_LAYOUT.statsTop;
  const gapX = 24;
  const gapY = RECAP_LAYOUT.statsGapY;
  const cellWidth = (RECAP_IMAGE_WIDTH - left * 2 - gapX) / 2;
  const cellHeight = RECAP_LAYOUT.statsCellHeight;

  ctx.textAlign = "left";
  stats.forEach((stat, index) => {
    const column = index % 2;
    const row = Math.floor(index / 2);
    const x = left + column * (cellWidth + gapX);
    const y = top + row * (cellHeight + gapY);
    box(ctx, x, y, cellWidth, cellHeight, 18, COLOR.card);
    ctx.fillStyle = COLOR.muted;
    ctx.font = `400 24px ${FONT_STACK}`;
    ctx.fillText(stat.label, x + 28, y + 46);
    ctx.fillStyle = COLOR.title;
    ctx.font = `600 40px ${FONT_STACK}`;
    ctx.fillText(fitText(ctx, stat.value, cellWidth - 56), x + 28, y + 92);
  });
}

/** 12 个月柱状图，含月份轴标签。 */
function drawChart(ctx: CanvasRenderingContext2D, recap: Recap): void {
  const left = 88;
  // 基线放在数字网格底边（`statsBottom()` = 868）之下，标题再往上留 40px：
  // 原来基线 890、标题画在 854，30px 字号的顶端约 824，正好压在第三行卡片上。
  const top = RECAP_LAYOUT.chartTop;
  const bars = monthBars(recap.months, RECAP_CHART.height);
  const peak = busiestMonth(recap.months);
  const stride = barStride(bars.length, RECAP_CHART.width);
  const width = barWidth(bars.length, RECAP_CHART.width);
  const baseline = top + RECAP_CHART.height;

  ctx.fillStyle = COLOR.body;
  ctx.font = `600 30px ${FONT_STACK}`;
  ctx.textAlign = "left";
  ctx.fillText("各月游玩时长", left, chartTitleBaseline());

  // 基线：没有柱子的月份也要能看出图表的底边在哪。
  ctx.fillStyle = COLOR.barIdle;
  ctx.fillRect(left, baseline, RECAP_CHART.width, 2);

  ctx.textAlign = "center";
  bars.forEach((bar, index) => {
    const x = left + index * stride + (stride - width) / 2;
    const height = Math.min(RECAP_CHART.height, bar.height);
    if (height > 0) {
      box(ctx, x, baseline - height, width, height, Math.min(6, width / 2), bar.month === peak ? COLOR.barPeak : COLOR.barIdle);
    }
    ctx.fillStyle = bar.month === peak ? COLOR.accent : COLOR.muted;
    ctx.font = `400 20px ${FONT_STACK}`;
    ctx.fillText(bar.label, x + width / 2, baseline + 34);
  });
}

function drawFooter(ctx: CanvasRenderingContext2D): void {
  ctx.textAlign = "left";
  ctx.fillStyle = COLOR.muted;
  ctx.font = `400 24px ${FONT_STACK}`;
  ctx.fillText(recapFooter(), 88, RECAP_IMAGE_HEIGHT - 72);
}

/**
 * 画一张年度回顾分享图。
 *
 * `scale` 是设备像素比之外的额外倍率：默认 1 就输出 1080×1440；传 2 得到
 * 2160×2880，适合需要印刷或在大屏上放大看的场合。画布物理尺寸乘以 `scale`，
 * 但坐标系按逻辑尺寸缩放，所以绘制代码不用关心倍率。
 */
export async function renderRecapImage(recap: Recap, options: { scale?: number } = {}): Promise<Blob> {
  const ratio = Number.isFinite(options.scale) ? Math.max(1, Math.min(3, options.scale as number)) : 1;
  // 中文字体没就位时量出来的宽度偏窄，会画成叠字或截断，必须先等字体。
  await document.fonts.ready;

  const canvas = document.createElement("canvas");
  canvas.width = Math.round(RECAP_IMAGE_WIDTH * ratio);
  canvas.height = Math.round(RECAP_IMAGE_HEIGHT * ratio);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法创建导出画布");

  try {
    ctx.scale(ratio, ratio);
    const data = normalizeRecap(recap);
    drawBackground(ctx);
    drawHeader(ctx, data);
    drawStats(ctx, data);
    drawChart(ctx, data);
    drawFooter(ctx);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error("导出图片失败"));
      }, "image/png");
    });
  } finally {
    // 1080×1440 的位图在内存里不小，用完立刻归还，避免连点导出把页面拖垮。
    canvas.width = 0;
    canvas.height = 0;
  }
}

/** 文件名：`游玩回顾-2026.png`，年份来自回顾本身。 */
export function recapFileName(recap: Pick<Recap, "year">): string {
  const year = Number.isFinite(recap.year) ? Math.round(recap.year) : new Date().getFullYear();
  return `游玩回顾-${year}.png`;
}

/** 用 `<a download>` 触发下载；在 Tauri 的 webview 里同样有效。 */
export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = "noopener";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  // 立刻 revoke 会让某些 WebView 来不及取到数据，延后一拍更稳。
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
