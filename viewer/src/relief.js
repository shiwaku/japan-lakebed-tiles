export function metresPerPixel(z, tileY) {
  return 40075016.686 / (512 * 2 ** z * Math.cosh(Math.PI * (1 - 2 * (tileY + 0.5) / 2 ** z)));
}

export function heights(bytes) {
  const values = new Float32Array(512 * 512);
  for (let i = 0; i < values.length; i++) {
    const p = 4 * i;
    values[i] = bytes[p + 3] === 255
      ? bytes[p] * 256 + bytes[p + 1] + bytes[p + 2] / 256 - 32768 : NaN;
  }
  return values;
}

// Robert Mark, USGS OFR 92-422, https://pubs.usgs.gov/of/1992/of92-422/
// x increases east, y south. Project the gradient onto each light at 30°
// elevation, then weight by sin²(aspect - azimuth) without per-pixel trig.
const horizontal = Math.sqrt(3) / 2;
const diagonal = horizontal * Math.SQRT1_2;
export function hillshade(dx, dy, ax = dx, ay = dy) {
  const sw = Math.max(0, 0.5 + diagonal * (dx - dy));
  const w  = Math.max(0, 0.5 + horizontal * dx);
  const nw = Math.max(0, 0.5 + diagonal * (dx + dy));
  const n  = Math.max(0, 0.5 + horizontal * dy);
  const sum = ax * ax + ay * ay;
  const light = sum > 0
    ? (0.5 * (ax + ay) ** 2 * sw + ay * ay * w + 0.5 * (ax - ay) ** 2 * nw + ax * ax * n) / (2 * sum)
    : (sw + w + nw + n) / 4;
  // Flat surfaces retain the exact legend colour.
  return light / Math.sqrt(1 + dx * dx + dy * dy) - 0.5;
}

// Stop at the first missing sample. One-sided differences at the shore keep
// Mapterhorn, islands and gaps in the survey out of the underwater lighting.
function slope(bed, i, stride, position, step, distance) {
  let a = bed[i], b = a, count = 0;
  if (position >= step && Number.isFinite(bed[i - stride])) {
    a = bed[i - stride];
    count++;
    if (position >= 2 * step && Number.isFinite(bed[i - 2 * stride])) {
      a = bed[i - 2 * stride];
      count++;
    }
  }
  if (position < 512 - step && Number.isFinite(bed[i + stride])) {
    b = bed[i + stride];
    count++;
    if (position < 512 - 2 * step && Number.isFinite(bed[i + 2 * stride])) {
      b = bed[i + 2 * stride];
      count++;
    }
  }
  return count ? (b - a) / (count * distance) : 0;
}

function crossSum(bed, i, r) {
  return bed[i - r] + bed[i + r] + bed[i - 512 * r] + bed[i + 512 * r];
}

// The signed light is independent of the depth palette and the land settings.
export function lakeLighting(bytes, z, tileY, step = 1) {
  const bed = heights(bytes);
  const result = new Float32Array(bed.length);
  const distance = metresPerPixel(z, tileY) * step;
  const r = 4 * step;
  for (let i = 0; i < bed.length; i++) {
    const h = bed[i];
    if (!Number.isFinite(h)) continue;
    const x = i & 511, y = i >> 9;
    let dx, dy, detail = 0;
    const edge = Math.min(x, 511 - x, y, 511 - y);
    const half = 2 * step;
    if (edge >= half && Number.isFinite(crossSum(bed, i, step) + crossSum(bed, i, half))) {
      dx = (bed[i + half] - bed[i - half]) / (4 * distance);
      dy = (bed[i + 512 * half] - bed[i - 512 * half]) / (4 * distance);
      // Use only uninterrupted lake samples, even across narrow islands.
      // Fade the symmetric height residual at tile edges. It is zero on a plane.
      if (edge > r) {
        const mean = crossSum(bed, i, r) / 4;
        if (Number.isFinite(mean + crossSum(bed, i, 3 * step))) {
          const v = 2 * (h - mean) / distance;
          detail = Math.min(1, (edge - r) / r) * v / Math.sqrt(1 + v * v);
        }
      }
    } else {
      dx = slope(bed, i, step, x, step, distance);
      dy = slope(bed, i, 512 * step, y, step, distance);
    }
    const light = hillshade(dx, dy);
    result[i] = (light < 0 ? 2.45 : 1.4) * light + 0.15 * detail;
  }
  return result;
}
