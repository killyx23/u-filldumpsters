/**
 * Build high-res Mini Excavator overview slides.
 *
 * Source collage is only 1024×571. We:
 * - Extract original side banners (authentic graphics)
 * - Step-upscale + sharpen them, then overlay crisp U-FILL DUMPSTERS watermark
 * - Step-upscale + sharpen the photo collage center
 * - Wrap the product photo with the same banners for slide 2
 */
import sharp from 'sharp';
import fs from 'fs';

const SRC =
  '/home/brandbekras/.cursor/projects/home-brandbekras-Dev-u-filldumpsters/assets/c__Users_brand_AppData_Roaming_Cursor_User_workspaceStorage_f96f20e54822db6ffa125c0f4d165922_images_Excavator_web_3_pics-4e4ca577-358f-414a-a6e2-4188c5c4a892.jpg';
const PRODUCT = 'public/images/mini-excavator.png';
const OUT_MAIN = 'public/images/mini-excavator-overview.png';
const OUT_ALT = 'public/images/mini-excavator-overview-2.png';

const BASE_W = 1024;
const BASE_H = 571;
const BANNER_W = 80;
const SEAM_TRIM = 2;
const SCALE = 3;

function crispWatermarkOverlay(w, h, side) {
  const marks = [];
  for (let y = -30; y < h + 60; y += 56) {
    for (let x = -40; x < w + 80; x += 84) {
      const fill =
        side === 'left'
          ? y > h * 0.58
            ? 'rgba(255,255,255,0.28)'
            : 'rgba(30,30,30,0.36)'
          : y < h * 0.42
            ? 'rgba(65,40,0,0.38)'
            : 'rgba(30,30,30,0.34)';
      marks.push(`<g transform="translate(${x},${y}) rotate(-40)">
        <text text-anchor="middle" font-family="Arial Black,Helvetica,sans-serif" font-size="17" font-weight="900" fill="${fill}">U-FILL</text>
        <text text-anchor="middle" y="14" font-family="Arial,Helvetica,sans-serif" font-size="11" font-weight="800" letter-spacing="0.9" fill="${fill}">DUMPSTERS</text>
      </g>`);
    }
  }
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${marks.join('')}</svg>`,
  );
}

async function enhanceBannerFromOriginal(side, outW, outH) {
  const left = side === 'left' ? 0 : BASE_W - BANNER_W;
  let buf = await sharp(SRC)
    .extract({ left, top: 0, width: BANNER_W, height: BASE_H })
    .png()
    .toBuffer();

  buf = await sharp(buf)
    .resize(BANNER_W * 2, BASE_H * 2, { kernel: sharp.kernel.lanczos3 })
    .sharpen({ sigma: 1.35, m1: 1.55, m2: 0.6 })
    .png()
    .toBuffer();

  buf = await sharp(buf)
    .resize(outW, outH, { kernel: sharp.kernel.lanczos3 })
    .sharpen({ sigma: 1.15, m1: 1.35, m2: 0.55 })
    .modulate({ brightness: 1.03, saturation: 1.08 })
    .png()
    .toBuffer();

  const wm = await sharp(crispWatermarkOverlay(outW, outH, side)).png().toBuffer();
  return sharp(buf).composite([{ input: wm, blend: 'over' }]).png().toBuffer();
}

async function enhanceCenter(outW, outH) {
  const left = BANNER_W + SEAM_TRIM;
  const width = BASE_W - BANNER_W * 2 - SEAM_TRIM * 2;
  let buf = await sharp(SRC)
    .extract({ left, top: 0, width, height: BASE_H })
    .png()
    .toBuffer();

  buf = await sharp(buf)
    .resize(Math.round(width * 2), BASE_H * 2, { kernel: sharp.kernel.lanczos3 })
    .sharpen({ sigma: 1.55, m1: 1.65, m2: 0.65 })
    .png()
    .toBuffer();

  return sharp(buf)
    .resize(outW, outH, { kernel: sharp.kernel.lanczos3 })
    .sharpen({ sigma: 1.35, m1: 1.45, m2: 0.6 })
    .modulate({ brightness: 1.045, saturation: 1.12 })
    .png()
    .toBuffer();
}

async function main() {
  if (!fs.existsSync(SRC)) {
    console.error('Source collage missing:', SRC);
    process.exit(1);
  }

  const outW = BASE_W * SCALE;
  const outH = BASE_H * SCALE;
  const bW = BANNER_W * SCALE;
  const cW = outW - bW * 2;

  const leftHi = await enhanceBannerFromOriginal('left', bW, outH);
  const rightHi = await enhanceBannerFromOriginal('right', bW, outH);
  const centerHi = await enhanceCenter(cW, outH);

  await sharp({ create: { width: outW, height: outH, channels: 3, background: '#111' } })
    .composite([
      { input: leftHi, left: 0, top: 0 },
      { input: centerHi, left: bW, top: 0 },
      { input: rightHi, left: bW + cW, top: 0 },
    ])
    .sharpen({ sigma: 0.7, m1: 0.95, m2: 0.45 })
    .png({ compressionLevel: 6 })
    .toFile(OUT_MAIN);

  const productHi = await sharp(PRODUCT)
    .resize(cW, outH, { fit: 'cover', position: 'centre' })
    .sharpen({ sigma: 1.2, m1: 1.25, m2: 0.55 })
    .modulate({ brightness: 1.03, saturation: 1.08 })
    .png()
    .toBuffer();

  await sharp({ create: { width: outW, height: outH, channels: 3, background: '#111' } })
    .composite([
      { input: leftHi, left: 0, top: 0 },
      { input: productHi, left: bW, top: 0 },
      { input: rightHi, left: bW + cW, top: 0 },
    ])
    .png({ compressionLevel: 6 })
    .toFile(OUT_ALT);

  console.log(
    'main',
    await sharp(OUT_MAIN).metadata().then((m) => `${m.width}x${m.height}`),
    fs.statSync(OUT_MAIN).size,
  );
  console.log('alt', fs.statSync(OUT_ALT).size);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
