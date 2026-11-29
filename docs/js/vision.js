// Image analysis that runs on the phone. Works on ImageData-like objects
// {width, height, data: Uint8ClampedArray RGBA}, so it also runs in Node tests.

export const CARD_RATIO = 86 / 59;   // Yu-Gi-Oh! card: 59 x 86 mm
export const MARGIN = 0.02;          // warped images keep 2 % of background around the card

export function makeImage(width, height) {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

const lum = (d, i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];

// Nearest-neighbour downscale so the longest side is at most `max`.
export function downscale(img, max) {
  const s = Math.min(1, max / Math.max(img.width, img.height));
  if (s === 1) return { img, scale: 1 };
  const w = Math.max(1, Math.round(img.width * s)), h = Math.max(1, Math.round(img.height * s));
  const out = makeImage(w, h);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(img.height - 1, Math.floor(y / s));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(img.width - 1, Math.floor(x / s));
      const si = (sy * img.width + sx) * 4, di = (y * w + x) * 4;
      out.data[di] = img.data[si]; out.data[di + 1] = img.data[si + 1]; out.data[di + 2] = img.data[si + 2]; out.data[di + 3] = 255;
    }
  }
  return { img: out, scale: s };
}

function median(arr) {
  const a = Float64Array.from(arr).sort();
  return a.length ? a[a.length >> 1] : 0;
}

// Least squares fit  v = a*u + b
function fitLine(pts) {
  let su = 0, sv = 0, suu = 0, suv = 0;
  for (const [u, v] of pts) { su += u; sv += v; suu += u * u; suv += u * v; }
  const n = pts.length, den = n * suu - su * su;
  const a = den ? (n * suv - su * sv) / den : 0;
  return { a, b: (sv - a * su) / n };
}

// Find the card: everything that differs clearly from the background colour
// (taken from the photo's outer frame), keep the biggest blob, fit a line to
// each side and intersect them. Returns corners [tl, tr, br, bl] in image
// coordinates, or null.
function detectByColour(src) {
  const { img, scale } = downscale(src, 480);
  const { width: w, height: h, data: d } = img;
  const fr = Math.max(2, Math.round(Math.min(w, h) * 0.03));
  const R = [], G = [], B = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (x >= fr && x < w - fr && y >= fr && y < h - fr) continue;
    const i = (y * w + x) * 4; R.push(d[i]); G.push(d[i + 1]); B.push(d[i + 2]);
  }
  const bg = [median(R), median(G), median(B)];
  // threshold from the spread of the background itself
  const dists = [];
  for (let k = 0; k < R.length; k++) dists.push(Math.hypot(R[k] - bg[0], G[k] - bg[1], B[k] - bg[2]));
  dists.sort((a, b) => a - b);
  const thr = Math.max(40, dists[Math.floor(dists.length * 0.9)] * 1.6);
  const mask = new Uint8Array(w * h);
  for (let p = 0; p < w * h; p++) {
    const i = p * 4;
    mask[p] = Math.hypot(d[i] - bg[0], d[i + 1] - bg[1], d[i + 2] - bg[2]) > thr ? 1 : 0;
  }
  // Close small holes inside the card (dark artwork next to a dark background):
  // fill each row and column between first and last hit is too greedy, so use
  // connected components and then the component's row/column extents.
  const label = new Int32Array(w * h).fill(-1);
  let best = -1, bestSize = 0, cur = 0;
  const stack = new Int32Array(w * h);
  for (let p = 0; p < w * h; p++) {
    if (!mask[p] || label[p] >= 0) continue;
    let sp = 0, size = 0; stack[sp++] = p; label[p] = cur;
    while (sp) {
      const q = stack[--sp]; size++;
      const x = q % w, y = (q / w) | 0;
      if (x > 0 && mask[q - 1] && label[q - 1] < 0) { label[q - 1] = cur; stack[sp++] = q - 1; }
      if (x < w - 1 && mask[q + 1] && label[q + 1] < 0) { label[q + 1] = cur; stack[sp++] = q + 1; }
      if (y > 0 && mask[q - w] && label[q - w] < 0) { label[q - w] = cur; stack[sp++] = q - w; }
      if (y < h - 1 && mask[q + w] && label[q + w] < 0) { label[q + w] = cur; stack[sp++] = q + w; }
    }
    if (size > bestSize) { bestSize = size; best = cur; }
    cur++;
  }
  if (best < 0 || bestSize < w * h * 0.05) return null;
  const left = new Float64Array(h).fill(NaN), right = new Float64Array(h).fill(NaN);
  const top = new Float64Array(w).fill(NaN), bottom = new Float64Array(w).fill(NaN);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (label[y * w + x] !== best) continue;
    if (isNaN(left[y])) left[y] = x; right[y] = x;
    if (isNaN(top[x])) top[x] = y; bottom[x] = y;
  }
  const rows = [...Array(h).keys()].filter(y => !isNaN(left[y]));
  const cols = [...Array(w).keys()].filter(x => !isNaN(top[x]));
  const mid = (list) => { const n = list.length; return list.slice(Math.floor(n * 0.2), Math.ceil(n * 0.8)); };
  // For a tilted card the extreme row/col points near the ends belong to the
  // neighbouring side; the middle 60 % is safe.
  const L = fitLine(mid(rows).map(y => [y, left[y]]));     // x = a*y + b
  const Rr = fitLine(mid(rows).map(y => [y, right[y] + 1]));
  const T = fitLine(mid(cols).map(x => [x, top[x]]));      // y = a*x + b
  const Bt = fitLine(mid(cols).map(x => [x, bottom[x] + 1]));
  const meet = (V, H) => {           // x = V.a*y + V.b ; y = H.a*x + H.b
    const y = (H.a * V.b + H.b) / (1 - H.a * V.a);
    return [(V.a * y + V.b) / scale, y / scale];
  };
  let q = [meet(L, T), meet(Rr, T), meet(Rr, Bt), meet(L, Bt)];
  if (q.some(p => !isFinite(p[0]) || !isFinite(p[1]))) return null;
  return portrait(q);
}

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// Gradients of a small grey-ish picture: per pixel the strongest Sobel
// response over the three colour channels (a purple card edge on beige has
// little brightness contrast but clear colour contrast).
function gradients(img) {
  const { width: w, height: h, data: d } = img;
  const mag = new Float32Array(w * h), ang = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    let bm = 0, bx = 0, by = 0;
    for (let c = 0; c < 3; c++) {
      const v = (dx, dy) => d[((y + dy) * w + x + dx) * 4 + c];
      const gx = v(1, -1) + 2 * v(1, 0) + v(1, 1) - v(-1, -1) - 2 * v(-1, 0) - v(-1, 1);
      const gy = v(-1, 1) + 2 * v(0, 1) + v(1, 1) - v(-1, -1) - 2 * v(0, -1) - v(1, -1);
      const m = gx * gx + gy * gy;
      if (m > bm) { bm = m; bx = gx; by = gy; }
    }
    const p = y * w + x;
    mag[p] = Math.sqrt(bm);
    let a = Math.atan2(by, bx) * 180 / Math.PI;   // direction across the edge
    if (a < 0) a += 180;
    ang[p] = a;                                   // 0..180
  }
  return { w, h, mag, ang };
}

const angDiff = (a, b) => { const t = Math.abs(a - b) % 180; return Math.min(t, 180 - t); };

// Straight lines via a Hough transform, one family at a time:
// base 0 = steep lines (left/right sides), base 90 = flat lines (top/bottom).
// A line is {t, r}: x*cos t + y*sin t = r (t in degrees).
function houghLines(g, edge, base, maxTilt = 25, keep = 24) {
  const { w, h, mag, ang } = g;
  const nT = 2 * maxTilt + 1, R = Math.ceil(Math.hypot(w, h)), nR = 2 * R + 1;
  const acc = new Float32Array(nT * nR);
  const cs = [], sn = [];
  for (let k = 0; k < nT; k++) { const t = (base + k - maxTilt) * Math.PI / 180; cs.push(Math.cos(t)); sn.push(Math.sin(t)); }
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const p = y * w + x;
    if (mag[p] < edge) continue;
    const a = ang[p];
    for (let k = 0; k < nT; k++) {
      if (angDiff(a, base + k - maxTilt) > 6) continue;
      acc[k * nR + Math.round(x * cs[k] + y * sn[k]) + R] += 1;
    }
  }
  const out = [];
  const minVotes = 0.12 * (base ? w : h);
  for (let n = 0; n < keep; n++) {
    let bi = -1, bv = minVotes;
    for (let i = 0; i < acc.length; i++) if (acc[i] > bv) { bv = acc[i]; bi = i; }
    if (bi < 0) break;
    const k = Math.floor(bi / nR), r = bi % nR - R;
    out.push({ t: base + k - maxTilt, r });
    for (let kk = Math.max(0, k - 2); kk <= Math.min(nT - 1, k + 2); kk++)
      for (let rr = Math.max(0, r + R - 2); rr <= Math.min(nR - 1, r + R + 2); rr++) acc[kk * nR + rr] = 0;
  }
  return out;
}

function meetLines(a, b) {
  const ta = a.t * Math.PI / 180, tb = b.t * Math.PI / 180;
  const a1 = Math.cos(ta), b1 = Math.sin(ta), a2 = Math.cos(tb), b2 = Math.sin(tb);
  const den = a1 * b2 - a2 * b1;
  if (Math.abs(den) < 1e-6) return null;
  return [(a.r * b2 - b.r * b1) / den, (a1 * b.r - a2 * a.r) / den];
}

// Share of points along a side (10..90 %) that sit on an edge running the
// same way as the side.
function coverage(g, edge, p, q) {
  const { w, h, mag, ang } = g;
  const dx = q[0] - p[0], dy = q[1] - p[1], len = Math.hypot(dx, dy);
  if (len < 5) return 0;
  const nx = -dy / len, ny = dx / len;
  let dir = Math.atan2(ny, nx) * 180 / Math.PI; if (dir < 0) dir += 180;
  const N = 40; let hit = 0;
  for (let i = 0; i < N; i++) {
    const f = 0.1 + 0.8 * i / (N - 1), x = p[0] + dx * f, y = p[1] + dy * f;
    for (let o = -1; o <= 1; o++) {
      const xi = Math.round(x + nx * o), yi = Math.round(y + ny * o);
      if (xi < 1 || yi < 1 || xi >= w - 1 || yi >= h - 1) continue;
      const k = yi * w + xi;
      if (mag[k] >= edge && angDiff(ang[k], dir) < 20) { hit++; break; }
    }
  }
  return hit / N;
}

// Average colour difference between thin strips on both sides of a side.
// High for the card outline (card | table), low for a line running inside
// the card's mottled border.
function contrast(img, p, q) {
  const { width: w, height: h, data: d } = img;
  const dx = q[0] - p[0], dy = q[1] - p[1], len = Math.hypot(dx, dy);
  const nx = -dy / len, ny = dx / len;
  const at = (x, y, c) => d[(Math.min(h - 1, Math.max(0, Math.round(y))) * w + Math.min(w - 1, Math.max(0, Math.round(x)))) * 4 + c];
  let sum = 0, n = 0;
  for (let i = 0; i < 30; i++) {
    const f = 0.1 + 0.8 * i / 29, x = p[0] + dx * f, y = p[1] + dy * f;
    let diff = 0;
    for (let c = 0; c < 3; c++) {
      const a = at(x + nx * 2.5, y + ny * 2.5, c) + at(x + nx * 4, y + ny * 4, c);
      const b = at(x - nx * 2.5, y - ny * 2.5, c) + at(x - nx * 4, y - ny * 4, c);
      diff += ((a - b) / 2) ** 2;
    }
    sum += Math.sqrt(diff); n++;
  }
  return sum / n;
}

function edgeThreshold(g) {
  const s = [];
  for (let i = 0; i < g.mag.length; i += 3) s.push(g.mag[i]);
  s.sort((a, b) => a - b);
  return Math.min(120, Math.max(50, s[Math.floor(s.length * 0.7)]));
}

const quadArea = p => Math.abs(p.reduce((s, a, i) => { const b = p[(i + 1) % 4]; return s + a[0] * b[1] - b[0] * a[1]; }, 0)) / 2;

// Find the card by its straight outline: the biggest card-shaped rectangle
// whose four sides are all backed by edges. Copes with light, uneven
// backgrounds and glare. Returns {quad, score} in the small picture's
// coordinates scaled back, or null.
function detectByEdges(src) {
  const { img, scale } = downscale(src, 400);
  const g = gradients(img), edge = edgeThreshold(g);
  g.img = img;
  const V = houghLines(g, edge, 0), H = houghLines(g, edge, 90);
  const { w, h } = g;
  const xAt = l => meetLines(l, { t: 90, r: h / 2 })[0];
  const yAt = l => meetLines(l, { t: 0, r: w / 2 })[1];
  V.sort((a, b) => xAt(a) - xAt(b)); H.sort((a, b) => yAt(a) - yAt(b));
  let best = null;
  for (let i = 0; i < V.length; i++) for (let j = i + 1; j < V.length; j++) {
    if (xAt(V[j]) - xAt(V[i]) < 0.15 * w) continue;
    for (let k = 0; k < H.length; k++) for (let m = k + 1; m < H.length; m++) {
      if (yAt(H[m]) - yAt(H[k]) < 0.15 * h) continue;
      const q = [meetLines(V[i], H[k]), meetLines(V[j], H[k]), meetLines(V[j], H[m]), meetLines(V[i], H[m])];
      if (q.some(p => !p || p[0] < -0.05 * w || p[1] < -0.05 * h || p[0] > 1.05 * w || p[1] > 1.05 * h)) continue;
      const sw = (dist(q[0], q[1]) + dist(q[3], q[2])) / 2, sh = (dist(q[0], q[3]) + dist(q[1], q[2])) / 2;
      const ratio = Math.max(sw, sh) / Math.min(sw, sh);
      if (Math.abs(ratio - CARD_RATIO) / CARD_RATIO > 0.15) continue;
      const area = quadArea(q) / (w * h);
      if (area < 0.08) continue;
      const cov = [0, 1, 2, 3].map(s => coverage(g, edge, q[s], q[(s + 1) % 4]));
      const minCov = Math.min(...cov);
      if (minCov < 0.45) continue;
      const mean = cov.reduce((a, b) => a + b) / 4;
      const con = Math.min(...[0, 1, 2, 3].map(s => contrast(img, q[s], q[(s + 1) % 4])));
      // well-backed sides first, then the outermost rectangle (the card,
      // not the frame or the art box inside it)
      const score = mean + Math.min(1, con / 60) + area;
      if (!best || score > best.score) best = { q, score, mean };
    }
  }
  if (!best) return null;
  return { quad: portrait(best.q.map(([x, y]) => [x / scale, y / scale])), score: best.mean };
}

// How well a quad (full-size coordinates) is backed by edges, 0..1.
function edgeSupport(src, quad) {
  const { img, scale } = downscale(src, 400);
  const g = gradients(img), edge = edgeThreshold(g);
  const q = quad.map(([x, y]) => [x * scale, y * scale]);
  return [0, 1, 2, 3].map(s => coverage(g, edge, q[s], q[(s + 1) % 4])).reduce((a, b) => a + b) / 4;
}

// Find the card: try the colour blob and the straight-edge search and keep
// whichever outline is better backed by real edges in the photo.
// Returns corners [tl, tr, br, bl] in image coordinates, or null.
export function detectCard(src) {
  const byEdge = detectByEdges(src);
  const byColour = detectByColour(src);
  const cardShaped = q => {
    const w = (dist(q[0], q[1]) + dist(q[3], q[2])) / 2, h = (dist(q[0], q[3]) + dist(q[1], q[2])) / 2;
    return Math.abs(Math.max(w, h) / Math.min(w, h) - CARD_RATIO) / CARD_RATIO < 0.15;
  };
  const colour = byColour && cardShaped(byColour) ? byColour : null;
  if (!byEdge) return colour || byColour;
  if (!colour) return byEdge.quad;
  return edgeSupport(src, colour) >= byEdge.score - 0.05 ? colour : byEdge.quad;
}

// Card photographed sideways: rotate the corner order so the card is upright.
export function portrait(q) {
  return dist(q[0], q[1]) > dist(q[0], q[3]) ? [q[3], q[0], q[1], q[2]] : q;
}

// Homography mapping the unit square (0,0),(1,0),(1,1),(0,1) to quad.
function squareToQuad(q) {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q;
  const dx1 = x1 - x2, dx2 = x3 - x2, dy1 = y1 - y2, dy2 = y3 - y2;
  const sx = x0 - x1 + x2 - x3, sy = y0 - y1 + y2 - y3;
  let g = 0, hh = 0;
  if (sx || sy) {
    const den = dx1 * dy2 - dx2 * dy1;
    g = (sx * dy2 - dx2 * sy) / den;
    hh = (dx1 * sy - sx * dy1) / den;
  }
  return [x1 - x0 + g * x1, x3 - x0 + hh * x3, x0, y1 - y0 + g * y1, y3 - y0 + hh * y3, y0, g, hh];
}

// Straighten the card to W x H pixels (portrait), keeping MARGIN of
// background around it so whitening at the very edge is not cut off.
export function warp(src, quad, W = 708, H = Math.round(W * CARD_RATIO), margin = MARGIN) {
  const [a, b, c, d, e, f, g, h] = squareToQuad(quad);
  const out = makeImage(W, H);
  const sw = src.width, sh = src.height, s = src.data;
  for (let y = 0; y < H; y++) {
    const v = (y + 0.5) / H * (1 + 2 * margin) - margin;
    for (let x = 0; x < W; x++) {
      const u = (x + 0.5) / W * (1 + 2 * margin) - margin;
      const den = g * u + h * v + 1;
      const px = (a * u + b * v + c) / den - 0.5, py = (d * u + e * v + f) / den - 0.5;
      const o = (y * W + x) * 4;
      out.data[o + 3] = 255;
      if (px < 0 || py < 0 || px >= sw - 1 || py >= sh - 1) continue;
      const x0 = px | 0, y0 = py | 0, fx = px - x0, fy = py - y0;
      const i00 = (y0 * sw + x0) * 4, i10 = i00 + 4, i01 = i00 + sw * 4, i11 = i01 + 4;
      for (let k = 0; k < 3; k++) {
        out.data[o + k] = (s[i00 + k] * (1 - fx) + s[i10 + k] * fx) * (1 - fy) + (s[i01 + k] * (1 - fx) + s[i11 + k] * fx) * fy;
      }
    }
  }
  return out;
}

export function rotate180(img) {
  const out = makeImage(img.width, img.height), n = img.width * img.height;
  for (let p = 0; p < n; p++) {
    const i = p * 4, j = (n - 1 - p) * 4;
    out.data[i] = img.data[j]; out.data[i + 1] = img.data[j + 1]; out.data[i + 2] = img.data[j + 2]; out.data[i + 3] = 255;
  }
  return out;
}

// Card coordinates (0..1 inside the card) -> pixel in a warped image.
export function toPx(img, u, v, margin = MARGIN) {
  return [Math.round((u + margin) / (1 + 2 * margin) * img.width), Math.round((v + margin) / (1 + 2 * margin) * img.height)];
}

// Cut a region given in card coordinates out of a warped image.
export function cropCard(img, u0, v0, u1, v1, margin = MARGIN) {
  const [x0, y0] = toPx(img, u0, v0, margin), [x1, y1] = toPx(img, u1, v1, margin);
  const w = Math.max(1, x1 - x0), h = Math.max(1, y1 - y0), out = makeImage(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const si = ((y0 + y) * img.width + x0 + x) * 4, di = (y * w + x) * 4;
    out.data[di] = img.data[si]; out.data[di + 1] = img.data[si + 1]; out.data[di + 2] = img.data[si + 2]; out.data[di + 3] = 255;
  }
  return out;
}

// Sharpness: variance of the Laplacian on the luminance (higher = sharper).
export function sharpness(img) {
  const { width: w, height: h, data: d } = downscale(img, 600).img;
  let sum = 0, sum2 = 0, n = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = (y * w + x) * 4;
    const l = 4 * lum(d, i) - lum(d, i - 4) - lum(d, i + 4) - lum(d, i - w * 4) - lum(d, i + w * 4);
    sum += l; sum2 += l * l; n++;
  }
  return n ? sum2 / n - (sum / n) ** 2 : 0;
}

// Whitening on the back: the back border is dark brown, so worn spots show
// up as light, unsaturated pixels along the outer edge.
// Edge band: outermost EDGE_BAND of the card width (plus the margin, in case
// the detected outline is a little too small). Corners are measured apart.
export const EDGE_BAND = 0.02;
export const CORNER = 0.07;
export const EDGE_SKIP = 0.01;
export const MISSING_BAND = 0.02;   // look for torn-off pieces this far in

// Distance from a point inside the card to its outline. Card corners are
// rounded (about 2 mm on 59 mm), so near a corner measure to the arc; with
// square corners the bright cut edge along the curve would count as wear.
export const CORNER_RADIUS = 0.034;
function edgeDist(cx, cy, cw, ch) {
  const R = CORNER_RADIUS * cw;
  const ax = cx < R ? R - cx : cx > cw - R ? cx - (cw - R) : 0;
  const ay = cy < R ? R - cy : cy > ch - R ? cy - (ch - R) : 0;
  if (ax > 0 && ay > 0) return R - Math.hypot(ax, ay);
  return Math.min(cx, cw - cx, cy, ch - cy);
}

// opts: the back (default) is orange-brown, wear shows as near-white. The
// front border is dark blue / purple, wear shows as light grey: use
// FRONT_WEAR there.
export const BACK_WEAR = { minL: 190, delta: 30, sat: 0.16, skip: EDGE_SKIP };
// On the dark front border a light rim right at the cut is already wear,
// so the front is measured from slightly outside the outline.
export const FRONT_WEAR = { minL: 150, delta: 60, sat: 0.25, skip: -0.006, sticker: true };
export function whitening(back, margin = MARGIN, opts = BACK_WEAR) {
  const { width: W, height: Hh, data: d } = back;
  const cw = W / (1 + 2 * margin), ch = Hh / (1 + 2 * margin);     // card size in px
  const mx = margin * cw, my = margin * ch;
  const band = EDGE_BAND * cw, cor = CORNER * cw;
  // reference: border colour a little further in
  const ref = [];
  for (let k = 0; k < 400; k++) {
    const t = (k + 0.5) / 400, inset = 0.045 * cw;
    const pts = [[mx + inset, my + t * ch], [mx + cw - inset, my + t * ch], [mx + t * cw, my + inset], [mx + t * cw, my + ch - inset]];
    for (const [x, y] of pts) ref.push(lum(d, ((y | 0) * W + (x | 0)) * 4));
  }
  const refL = median(ref);
  const minL = Math.max(135, refL + 70);
  // table colour from the outermost strip of the margin: a light table just
  // outside the detected outline must not count as worn, white card edge
  const bgR = [], bgG = [], bgB = [];
  for (let y = 0; y < Hh; y += 2) for (let x = 0; x < W; x += 2) {
    const cx = x - mx, cy = y - my;
    if (Math.min(cx, cw - cx, cy, ch - cy) > -0.6 * margin * cw) continue;
    const i = (y * W + x) * 4; bgR.push(d[i]); bgG.push(d[i + 1]); bgB.push(d[i + 2]);
  }
  const bg = bgR.length ? [median(bgR), median(bgG), median(bgB)] : null;
  const tol = 0.6 * margin * cw;   // look a bit outside the detected outline too (band reference)
  // the cut edge of the card (paper thickness, lit from the side) shows as a
  // thin bright line on almost every photo, and the outline can be off by a
  // few pixels: skip the outermost 1 %
  const skip = opts.skip * cw;
  const inBand = (x, y) => {
    const cx = x - mx, cy = y - my, dm = edgeDist(cx, cy, cw, ch);
    return dm <= band && dm >= -tol;
  };
  // brightness of the intact border itself (lower part of the band's
  // distribution): with warm light the orange-brown edge of the back looks
  // light, so "white" must be clearly brighter than that and nearly grey
  const bandL = [];
  for (let y = 0; y < Hh; y += 2) for (let x = 0; x < W; x += 2) {
    if (!inBand(x, y)) continue;
    const i = (y * W + x) * 4;
    if (bg && Math.hypot(d[i] - bg[0], d[i + 1] - bg[1], d[i + 2] - bg[2]) < 45) continue;
    bandL.push(lum(d, i));
  }
  bandL.sort((a, b) => a - b);
  const borderL = bandL.length ? bandL[Math.floor(bandL.length * 0.3)] : 0;
  const whiteL = opts === BACK_WEAR ? Math.max(minL, opts.minL, borderL + opts.delta) : Math.max(opts.minL, borderL + opts.delta);
  // average colour 1.5 % of the card width outside the outline, in the
  // direction away from the card (from the corner's arc centre near corners)
  const R = CORNER_RADIUS * cw, off = 0.015 * cw;
  const outsideColour = (cx, cy) => {
    let ox, oy;
    const ax = cx < R ? cx - R : cx > cw - R ? cx - (cw - R) : 0, ay = cy < R ? cy - R : cy > ch - R ? cy - (ch - R) : 0;
    if (ax && ay) { const l = Math.hypot(ax, ay) || 1; const ccx = cx - ax, ccy = cy - ay; ox = ccx + ax / l * (R + off); oy = ccy + ay / l * (R + off); }
    else {
      const dl = cx, dr = cw - cx, dt = cy, db = ch - cy, m = Math.min(dl, dr, dt, db);
      ox = m === dl ? -off : m === dr ? cw + off : cx; oy = m === dt ? -off : m === db ? ch + off : cy;
    }
    const X = Math.round(ox + mx), Y = Math.round(oy + my);
    if (X < 1 || Y < 1 || X >= W - 1 || Y >= Hh - 1) return null;
    const c = [0, 0, 0];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const i = ((Y + dy) * W + X + dx) * 4; c[0] += d[i]; c[1] += d[i + 1]; c[2] += d[i + 2]; }
    return c.map(v => v / 9);
  };
  const zones = { oben: 0, unten: 0, links: 0, rechts: 0, ol: 0, or: 0, ul: 0, ur: 0 };
  const missing = { ...zones }, missSpots = [];
  const totals = { ...zones };
  const spots = [];
  for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
    const cx = x - mx, cy = y - my;                 // position relative to the card
    const dl = cx, dr = cw - cx, dt = cy, db = ch - cy;
    const dmin = Math.min(dl, dr, dt, db);
    const de = edgeDist(cx, cy, cw, ch);           // to the rounded outline
    // front: the silver security sticker bottom right is not wear
    if (opts.sticker && cx > 0.86 * cw && cy > 0.93 * ch) continue;
    if (de > band || de < skip) continue;
    let zone;
    const nearL = dl < cor, nearR = dr < cor, nearT = dt < cor, nearB = db < cor;
    if (nearT && nearL) zone = "ol"; else if (nearT && nearR) zone = "or";
    else if (nearB && nearL) zone = "ul"; else if (nearB && nearR) zone = "ur";
    else zone = dmin === dt ? "oben" : dmin === db ? "unten" : dmin === dl ? "links" : "rechts";
    totals[zone]++;
    const i = (y * W + x) * 4;
    const r = d[i], g = d[i + 1], b = d[i + 2];
    const L = lum(d, i), sat = Math.max(r, g, b) - Math.min(r, g, b);
    // what lies just outside the card right here (the table can change
    // colour around the card: laptop, desk, reflections)
    const out = outsideColour(cx, cy);
    const tbl = out || bg;
    const likeTable = tbl && Math.hypot(r - tbl[0], g - tbl[1], b - tbl[2]) < 45;
    // table colour clearly inside the outline: a piece of the card is missing
    if (de >= 0.006 * cw && de <= MISSING_BAND * cw && tbl && Math.hypot(r - tbl[0], g - tbl[1], b - tbl[2]) < 30) {
      missing[zone]++; missSpots.push(x, y);
    }
    if (L >= whiteL && sat < opts.sat * Math.max(r, g, b) && !likeTable) { zones[zone]++; spots.push(x, y); }
  }
  const frac = {};
  for (const k in zones) frac[k] = totals[k] ? zones[k] / totals[k] : 0;
  const edgeFrac = (zones.oben + zones.unten + zones.links + zones.rechts) /
    Math.max(1, totals.oben + totals.unten + totals.links + totals.rechts);
  const corners = ["ol", "or", "ul", "ur"].filter(k => frac[k] > 0.004).length;
  const miss = {};
  for (const k in missing) miss[k] = totals[k] ? missing[k] / totals[k] : 0;
  return { frac, edgeFrac, corners, spots, miss, missSpots, refL, brightBorder: refL > 140 };
}

// Left/right centring on the front: the artwork box gives strong vertical
// edges near 12 % and 88 % of the width. Returns {left, right, ratio, sure}.
export function centering(front, margin = MARGIN) {
  const { width: W, data: d } = front;
  const prof = new Float64Array(W);
  const [, y0] = toPx(front, 0, 0.3, margin), [, y1] = toPx(front, 0, 0.55, margin);
  for (let y = y0; y < y1; y++) for (let x = 1; x < W - 1; x++) {
    const i = (y * W + x) * 4;
    prof[x] += Math.abs(lum(d, i + 4) - lum(d, i - 4));
  }
  const peak = (u0, u1) => {
    const [a] = toPx(front, u0, 0, margin), [b] = toPx(front, u1, 0, margin);
    let bx = a, bv = -1, sum = 0;
    for (let x = a; x <= b; x++) { sum += prof[x]; if (prof[x] > bv) { bv = prof[x]; bx = x; } }
    return { x: bx, strength: bv / (sum / (b - a + 1) || 1) };
  };
  const L = peak(0.05, 0.18), R = peak(0.82, 0.95);
  const [cardL] = toPx(front, 0, 0, margin), [cardR] = toPx(front, 1, 0, margin);
  const left = L.x - cardL, right = cardR - R.x;
  const pct = Math.round(100 * left / (left + right));
  return { left, right, ratio: `${pct}/${100 - pct}`, offset: Math.abs(pct - 50), sure: L.strength > 2.5 && R.strength > 2.5 };
}

// Grayscale, contrast-stretched, upscaled crop for the text recognition.
// Cut a text region (card coordinates u0..u1, v0..v1) straight out of the
// ORIGINAL photo at high resolution, as if the card were cardPx wide.
export function warpRegion(src, quad, u0, v0, u1, v1, cardPx = 2400) {
  const [a, b, c, d, e, f, g, h] = squareToQuad(quad);
  const W = Math.max(8, Math.round((u1 - u0) * cardPx)), H = Math.max(8, Math.round((v1 - v0) * cardPx * CARD_RATIO));
  const out = makeImage(W, H), sw = src.width, sh = src.height, s = src.data;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const u = u0 + (x + 0.5) / W * (u1 - u0), v = v0 + (y + 0.5) / H * (v1 - v0);
    const den = g * u + h * v + 1;
    const px = Math.min(sw - 1.001, Math.max(0, (a * u + b * v + c) / den - 0.5));
    const py = Math.min(sh - 1.001, Math.max(0, (d * u + e * v + f) / den - 0.5));
    const x0 = px | 0, y0 = py | 0, fx = px - x0, fy = py - y0, o = (y * W + x) * 4;
    const i00 = (y0 * sw + x0) * 4, i10 = i00 + 4, i01 = i00 + sw * 4, i11 = i01 + 4;
    for (let k = 0; k < 3; k++)
      out.data[o + k] = (s[i00 + k] * (1 - fx) + s[i10 + k] * fx) * (1 - fy) + (s[i01 + k] * (1 - fx) + s[i11 + k] * fx) * fy;
    out.data[o + 3] = 255;
  }
  return out;
}

// Simple variant: grey, contrast stretched, enlarged (no thresholding).
export function stretchGray(img, scale = 3) {
  const w = img.width * scale, h = img.height * scale, out = makeImage(w, h);
  let lo = 255, hi = 0;
  for (let i = 0; i < img.data.length; i += 4) { const l = lum(img.data, i); lo = Math.min(lo, l); hi = Math.max(hi, l); }
  const k = 255 / Math.max(1, hi - lo);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = (lum(img.data, (((y / scale) | 0) * img.width + ((x / scale) | 0)) * 4) - lo) * k;
    const o = (y * w + x) * 4;
    out.data[o] = out.data[o + 1] = out.data[o + 2] = v; out.data[o + 3] = 255;
  }
  return out;
}

// Black text on white for the text recognition. Uses the brightest colour
// channel (black print is dark in all of them, the orange / green / purple
// card background is bright in at least one), a light blur against JPEG
// noise, then Otsu's threshold. Adds a white border.
// inkBias: number = global Otsu threshold leaning that much towards ink;
// {local: k} = compare each pixel with its surroundings (shiny foil, uneven
// light): ink if darker than (1 - k) x the local average.
export function forOcr(img, textH = 48, inkBias = 0.15) {
  const { width: w, height: h, data: d } = img;
  const v = new Float32Array(w * h);
  for (let p = 0; p < w * h; p++) v[p] = Math.max(d[p * 4], d[p * 4 + 1], d[p * 4 + 2]);
  const bl = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let sum = 0, n = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx >= 0 && yy >= 0 && xx < w && yy < h) { sum += v[yy * w + xx]; n++; }
    }
    bl[y * w + x] = sum / n;
  }
  const hist = new Float64Array(256);
  for (const x of bl) hist[Math.min(255, x | 0)]++;
  let total = w * h, sumAll = 0; for (let i = 0; i < 256; i++) sumAll += i * hist[i];
  let wB = 0, sumB = 0, best = 0, thr = 128, mDark = 0, mLight = 255;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]; if (!wB) continue;
    const wF = total - wB; if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sumAll - sumB) / wF, between = wB * wF * (mB - mF) ** 2;
    if (between > best) { best = between; thr = t; mDark = mB; mLight = mF; }
  }
  // lean towards ink: thin print breaks apart at the plain Otsu threshold
  if (typeof inkBias === "number") thr += inkBias * (mLight - mDark);
  const ink = new Uint8Array(w * h);
  if (typeof inkBias === "object") {
    const I = new Float64Array((w + 1) * (h + 1));
    for (let y = 0; y < h; y++) { let row = 0; for (let x = 0; x < w; x++) { row += bl[y * w + x]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row; } }
    const r = Math.max(4, Math.round(textH * 0.8)), k = inkBias.local;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1), y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
      const mean = (I[y1 * (w + 1) + x1] - I[y0 * (w + 1) + x1] - I[y1 * (w + 1) + x0] + I[y0 * (w + 1) + x0]) / ((x1 - x0) * (y1 - y0));
      ink[y * w + x] = bl[y * w + x] < mean * (1 - k) ? 1 : 0;
    }
  } else for (let p = 0; p < w * h; p++) ink[p] = bl[p] > thr ? 0 : 1;
  const keep = textOnly(ink, w, h, textH);
  if (!keep) return null;
  const [kx0, ky0, kx1, ky1, mask] = keep;
  const cw = kx1 - kx0 + 1, chh = ky1 - ky0 + 1, pad = Math.round(chh * 0.6);
  const W = cw + 2 * pad, H = chh + 2 * pad, out = makeImage(W, H);
  out.data.fill(255);
  for (let y = ky0; y <= ky1; y++) for (let x = kx0; x <= kx1; x++) {
    if (!mask[y * w + x]) continue;
    const o = ((y - ky0 + pad) * W + x - kx0 + pad) * 4;
    out.data[o] = out.data[o + 1] = out.data[o + 2] = 0;
  }
  return out;
}

// Keep only the line of text: erase long straight runs (the frame lines
// above and below the set code, which often touch the letters), find the
// largest row of letter-sized blobs, and keep everything on that row
// (including the small "-"). Returns [x0, y0, x1, y1, mask] or null.
function textOnly(src, w, h, textH) {
  const ink = Uint8Array.from(src), long = 1.5 * textH;
  for (let y = 0; y < h; y++) for (let x = 0; x < w;) {
    if (!src[y * w + x]) { x++; continue; }
    let e = x; while (e < w && src[y * w + e]) e++;
    if (e - x > long) ink.fill(0, y * w + x, y * w + e);
    x = e;
  }
  for (let x = 0; x < w; x++) for (let y = 0; y < h;) {
    if (!src[y * w + x]) { y++; continue; }
    let e = y; while (e < h && src[e * w + x]) e++;
    if (e - y > long) for (let k = y; k < e; k++) ink[k * w + x] = 0;
    y = e;
  }
  const label = new Int32Array(w * h).fill(-1), stack = new Int32Array(w * h), comps = [];
  for (let p = 0; p < w * h; p++) {
    if (!ink[p] || label[p] >= 0) continue;
    const c = { x0: w, y0: h, x1: 0, y1: 0, px: [] };
    let sp = 0; stack[sp++] = p; label[p] = comps.length;
    while (sp) {
      const q = stack[--sp], x = q % w, y = (q / w) | 0;
      c.px.push(q);
      if (x < c.x0) c.x0 = x; if (x > c.x1) c.x1 = x; if (y < c.y0) c.y0 = y; if (y > c.y1) c.y1 = y;
      if (x > 0 && ink[q - 1] && label[q - 1] < 0) { label[q - 1] = 0; stack[sp++] = q - 1; }
      if (x < w - 1 && ink[q + 1] && label[q + 1] < 0) { label[q + 1] = 0; stack[sp++] = q + 1; }
      if (y > 0 && ink[q - w] && label[q - w] < 0) { label[q - w] = 0; stack[sp++] = q - w; }
      if (y < h - 1 && ink[q + w] && label[q + w] < 0) { label[q + w] = 0; stack[sp++] = q + w; }
    }
    c.w = c.x1 - c.x0 + 1; c.h = c.y1 - c.y0 + 1; c.cy = (c.y0 + c.y1) / 2;
    c.edge = c.x0 === 0 || c.y0 === 0 || c.x1 === w - 1 || c.y1 === h - 1;
    comps.push(c);
  }
  const letters = comps.filter(c => !c.edge && c.h >= 0.5 * textH && c.h <= 1.8 * textH &&
    c.w <= 2 * textH && c.px.length >= 0.1 * c.w * c.h);
  if (letters.length < 2) return null;
  let group = [];
  for (const s of letters) {
    const g = letters.filter(c => Math.abs(c.cy - s.cy) < 0.35 * textH);
    if (g.length > group.length) group = g;
  }
  const med = a => a.sort((x, y) => x - y)[a.length >> 1];
  const top = med(group.map(c => c.y0)), bot = med(group.map(c => c.y1)), lh = bot - top;
  const gx0 = Math.min(...group.map(c => c.x0)) - 2 * textH, gx1 = Math.max(...group.map(c => c.x1)) + 2 * textH;
  const keep = comps.filter(c => group.includes(c) || (!c.edge && c.h <= 1.8 * textH && c.px.length >= 0.03 * textH * textH &&
    c.cy > top + 0.2 * lh && c.cy < bot - 0.2 * lh && c.x1 > gx0 && c.x0 < gx1));
  const mask = new Uint8Array(w * h);
  let x0 = w, y0 = h, x1 = 0, y1 = 0;
  for (const c of keep) {
    for (const q of c.px) mask[q] = 1;
    x0 = Math.min(x0, c.x0); y0 = Math.min(y0, c.y0); x1 = Math.max(x1, c.x1); y1 = Math.max(y1, c.y1);
  }
  return [x0, y0, x1, y1, mask];
}


export function crop(img, x0, y0, x1, y1) {
  x0 = Math.max(0, Math.round(x0)); y0 = Math.max(0, Math.round(y0));
  x1 = Math.min(img.width, Math.round(x1)); y1 = Math.min(img.height, Math.round(y1));
  const w = x1 - x0, h = y1 - y0, out = makeImage(w, h);
  for (let y = 0; y < h; y++) out.data.set(img.data.subarray(((y0 + y) * img.width + x0) * 4, ((y0 + y) * img.width + x1) * 4), y * w * 4);
  return out;
}

// detectCard works on a shrunken picture; look again closer around the
// card for exact corners.
export function refine(img, q) {
  const xs = q.map(p => p[0]), ys = q.map(p => p[1]);
  const mx = (Math.max(...xs) - Math.min(...xs)) * 0.1, my = (Math.max(...ys) - Math.min(...ys)) * 0.1;
  const x0 = Math.max(0, Math.min(...xs) - mx), y0 = Math.max(0, Math.min(...ys) - my);
  const part = crop(img, x0, y0, Math.max(...xs) + mx, Math.max(...ys) + my);
  const e = detectByEdges(part);
  const f = e && e.score > 0.6 ? e.quad : null;
  if (!f) return q;
  const fine = f.map(([x, y]) => [x + x0, y + y0]);
  const tol = 0.03 * Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  const out = fine.every((p, i) => dist(p, q[i]) < tol) && edgeSupport(img, fine) >= edgeSupport(img, q) ? fine : q;
  return snapToTable(img, out);
}

// Final touch at full resolution: walk from the table towards the card
// across each side and put the side exactly where the table colour ends.
// Includes a bright cut edge in the card, so it is not taken for the table.
export function snapToTable(img, q) {
  const { width: w, height: h, data: d } = img;
  const cx = q.reduce((s, p) => s + p[0], 0) / 4, cy = q.reduce((s, p) => s + p[1], 0) / 4;
  const cw = (dist(q[0], q[1]) + dist(q[3], q[2])) / 2;
  const px = (x, y) => { const i = (Math.round(y) * w + Math.round(x)) * 4; return [d[i], d[i + 1], d[i + 2]]; };
  const inside = (x, y) => x >= 0 && y >= 0 && x < w - 1 && y < h - 1;
  const lines = [];
  for (let s = 0; s < 4; s++) {
    const a = q[s], b = q[(s + 1) % 4];
    const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
    let nx = -dy / len, ny = dx / len;
    const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
    if ((mx - cx) * nx + (my - cy) * ny < 0) { nx = -nx; ny = -ny; }   // outward
    const far = Math.max(6, 0.02 * cw), steps = Math.round(2 * far);
    // profile from the table inwards; the edge is the first strong colour
    // step (gentle shading on the table is no step; the card's own border
    // lines come later)
    const pts = [];
    for (let k = 0; k < 80; k++) {
      const t = 0.08 + 0.84 * k / 79, bx = a[0] + dx * t, by = a[1] + dy * t;
      const cols = [];
      for (let j = 0; j <= steps; j++) {
        const o = far - j, x = bx + nx * o, y = by + ny * o;
        if (!inside(x, y)) { cols.length = 0; break; }
        cols.push(px(x, y));
      }
      if (cols.length < 5) continue;
      const g = cols.map((_, j) => j < 2 || j > cols.length - 3 ? 0 :
        Math.hypot(cols[j + 2][0] - cols[j - 2][0], cols[j + 2][1] - cols[j - 2][1], cols[j + 2][2] - cols[j - 2][2]));
      const gmax = Math.max(...g);
      if (gmax < 30) continue;
      const j = g.findIndex(v => v >= 0.5 * gmax);
      // the step itself: walk to the local maximum
      let jj = j; while (jj + 1 < g.length && g[jj + 1] > g[jj]) jj++;
      const o = far - jj;
      pts.push([bx + nx * o, by + ny * o]);
    }
    if (pts.length < 40) return q;
    const fit = ps => {
      const mx2 = ps.reduce((u, p) => u + p[0], 0) / ps.length, my2 = ps.reduce((u, p) => u + p[1], 0) / ps.length;
      let sxx = 0, syy = 0, sxy = 0;
      for (const [x, y] of ps) { sxx += (x - mx2) ** 2; syy += (y - my2) ** 2; sxy += (x - mx2) * (y - my2); }
      const th = 0.5 * Math.atan2(2 * sxy, sxx - syy), t = th * 180 / Math.PI + 90;
      return { t, r: mx2 * Math.cos(t * Math.PI / 180) + my2 * Math.sin(t * Math.PI / 180) };
    };
    let L = fit(pts);
    for (let it = 0; it < 2; it++) {
      const res = pts.map(([x, y]) => Math.abs(x * Math.cos(L.t * Math.PI / 180) + y * Math.sin(L.t * Math.PI / 180) - L.r));
      const lim = Math.max(1.5, 2 * median(res));
      const keep = pts.filter((_, i) => res[i] <= lim);
      if (keep.length < 30) return q;
      L = fit(keep);
    }
    lines.push(L);
  }
  const out = [0, 1, 2, 3].map(i => meetLines(lines[(i + 3) % 4], lines[i]));
  if (out.some((p, i) => !p || dist(p, q[i]) > 0.03 * cw)) return q;
  return out;
}

// The user placed the card inside a frame on screen. rect = [x0, y0, x1, y1]
// of that frame in image pixels. Looks for the exact outline near the frame
// and falls back to the frame itself if the result is implausible.
// Returns {quad, found}.
export function detectInFrame(img, rect) {
  const [x0, y0, x1, y1] = rect, fw = x1 - x0, fh = y1 - y0;
  const frameQuad = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  const area = p => Math.abs(p.reduce((s, a, i) => { const b = p[(i + 1) % 4]; return s + a[0] * b[1] - b[0] * a[1]; }, 0)) / 2;
  const centre = p => [p.reduce((s, a) => s + a[0], 0) / 4, p.reduce((s, a) => s + a[1], 0) / 4];
  const plausible = (quad, minR, maxR) => {
    if (!quad) return false;
    const ratio = area(quad) / (fw * fh);
    const h = (dist(quad[0], quad[3]) + dist(quad[1], quad[2])) / 2, w = (dist(quad[0], quad[1]) + dist(quad[3], quad[2])) / 2;
    const shapeOk = Math.abs(h / w - CARD_RATIO) / CARD_RATIO < 0.18;
    const near = dist(centre(quad), centre(frameQuad)) < 0.3 * Math.hypot(fw, fh);
    return ratio > minR && ratio < maxR && shapeOk && near;
  };
  // 1. whole picture (works whenever there is background all around the card)
  const all = detectCard(img);
  if (plausible(all, 0.3, 2.6)) return { quad: refine(img, all), found: true };
  // 2. close around the frame, but only if the outline lies inside the cut-out
  const px = fw * 0.15, py = fh * 0.15;
  const cx0 = Math.max(0, x0 - px), cy0 = Math.max(0, y0 - py), cx1 = Math.min(img.width, x1 + px), cy1 = Math.min(img.height, y1 + py);
  const q = detectCard(crop(img, cx0, cy0, cx1, cy1));
  const quad = q && q.map(([x, y]) => [x + cx0, y + cy0]);
  const inside = quad && quad.every(([x, y]) => x > cx0 + 3 && y > cy0 + 3 && x < cx1 - 3 && y < cy1 - 3);
  if (inside && plausible(quad, 0.55, 1.45)) return { quad, found: true };
  return { quad: frameQuad, found: false };
}

// Light specks and scratches on the dark middle of the back: pixels much
// brighter than their surroundings and nearly colourless (the swirl's own
// highlights are yellow/orange). Leaves out the KONAMI and Yu-Gi-Oh! logos.
// Returns {specks: [x, y, ...] (one per blob), count, area}.
export function surfaceSpecks(back, margin = MARGIN) {
  const { width: W, height: H, data: d } = back;
  const cw = W / (1 + 2 * margin), ch = H / (1 + 2 * margin), mx = margin * cw, my = margin * ch;
  const L = new Float32Array(W * H);
  for (let p = 0; p < W * H; p++) L[p] = lum(d, p * 4);
  const I = new Float64Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) { let row = 0; for (let x = 0; x < W; x++) { row += L[y * W + x]; I[(y + 1) * (W + 1) + x + 1] = I[y * (W + 1) + x + 1] + row; } }
  const r = Math.max(3, Math.round(cw * 0.008));
  const hit = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const u = (x - mx) / cw, v = (y - my) / ch;
    if (u < 0.08 || u > 0.92 || v < 0.06 || v > 0.94) continue;
    if ((u < 0.42 && v < 0.1) || (u > 0.52 && v > 0.82)) continue;   // logos
    const x0 = Math.max(0, x - r), x1 = Math.min(W, x + r + 1), y0 = Math.max(0, y - r), y1 = Math.min(H, y + r + 1);
    const mean = (I[y1 * (W + 1) + x1] - I[y0 * (W + 1) + x1] - I[y1 * (W + 1) + x0] + I[y0 * (W + 1) + x0]) / ((x1 - x0) * (y1 - y0));
    if (mean > 60) continue;
    const i = (y * W + x) * 4, mxc = Math.max(d[i], d[i + 1], d[i + 2]), mnc = Math.min(d[i], d[i + 1], d[i + 2]);
    if (L[y * W + x] > Math.max(80, mean + 45) && mxc - mnc < 0.3 * mxc) hit[y * W + x] = 1;
  }
  const specks = []; let count = 0, area = 0;
  const seen = new Uint8Array(W * H), stack = [];
  for (let p = 0; p < W * H; p++) {
    if (!hit[p] || seen[p]) continue;
    let n = 0, sx = 0, sy = 0; stack.push(p); seen[p] = 1;
    while (stack.length) {
      const q = stack.pop(), x = q % W, y = (q / W) | 0; n++; sx += x; sy += y;
      for (const nb of [q - 1, q + 1, q - W, q + W]) if (nb >= 0 && nb < W * H && hit[nb] && !seen[nb]) { seen[nb] = 1; stack.push(nb); }
    }
    if (n < 2) continue;
    count++; area += n; specks.push(Math.round(sx / n), Math.round(sy / n));
  }
  // dots lined up along one of the swirl's thin light lines are print, not
  // damage: drop specks with several others close by
  const near = 0.03 * cw, keep = [];
  for (let i = 0; i < specks.length; i += 2) {
    let n = 0;
    for (let j = 0; j < specks.length; j += 2) if (j !== i && Math.hypot(specks[i] - specks[j], specks[i + 1] - specks[j + 1]) < near) n++;
    if (n < 3) keep.push(specks[i], specks[i + 1]);
  }
  return { specks: keep, count: keep.length / 2, area: area / (cw * ch) };
}
