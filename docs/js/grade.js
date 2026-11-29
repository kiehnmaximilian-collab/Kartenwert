// Measurements + answers -> Cardmarket condition, with the reasons.
import { CONDITIONS } from "./cards.js";

// Limits for the share of white pixels on the back's outer edge (measured
// from 1 % to 2 % of the card width inwards). Calibrated 2026-11-29 with
// Max's cards (Jinzo EX: edge 5.6 %, corner 72 %, the pale rim of new backs).
// Chaos-Magier GD (edge 11 %, corner 64 %), Feierliches Urteil
// GD (edge 10 %, corner 58 %), Riesen-Trunade PO (torn corner 82 %).
export const LIMITS = {
  // front (dark border, light wear): calibrated on the same cards
  frontEdge: [       // second worst edge (one edge is often lit from the side)
    [0.005, "MT"], [0.02, "NM"], [0.05, "EX"], [0.15, "GD"], [0.3, "LP"], [0.5, "PL"],
  ],
  frontCorner: [
    [0.01, "MT"], [0.04, "NM"], [0.15, "EX"], [0.35, "GD"], [0.5, "LP"], [0.7, "PL"],
  ],
  edge: [            // worst single edge (top/bottom/left/right)
    [0.002, "MT"], [0.008, "NM"], [0.06, "EX"], [0.15, "GD"], [0.3, "LP"], [0.5, "PL"],
  ],
  corner: [          // worst single corner
    [0.005, "MT"], [0.03, "NM"], [0.75, "EX"], [0.78, "GD"], [0.8, "LP"], [0.82, "PL"],
  ],
};

// share of a zone where the table shows through inside the card outline
// a corner counts as worn above this share (for the several-corners rule)
export const WORN = 0.3;

export const MISSING = { pl: 0.012, po: 0.025 };

const worse = (a, b) => (CONDITIONS.indexOf(a) > CONDITIONS.indexOf(b) ? a : b);
const step = (limits, v) => { for (const [lim, c] of limits) if (v <= lim) return c; return "PO"; };

export const QUESTIONS = [
  { id: "knick", text: "Hat die Karte einen Knick?", options: [["nein", "Nein"], ["leicht", "Leicht, nur im Licht zu sehen"], ["deutlich", "Deutlich"]] },
  { id: "biegung", text: "Ist die Karte gebogen (liegt nicht flach)?", options: [["nein", "Nein"], ["leicht", "Leicht"], ["stark", "Stark"]] },
  { id: "kratzer", text: "Halte die Vorderseite schräg ins Licht: Siehst du Kratzer oder Abdrücke?", options: [["keine", "Keine"], ["wenige", "Ein, zwei feine"], ["mehrere", "Mehrere"], ["viele", "Viele oder tiefe"]] },
  { id: "schaden", text: "Sonstige Schäden?", options: [["nein", "Nein"], ["ja", "Ja: Wasser, Riss, Schrift, fehlendes Stück"]] },
];

const ANSWER_GRADE = {
  knick: { nein: "MT", leicht: "LP", deutlich: "PL" },
  biegung: { nein: "MT", leicht: "GD", stark: "PL" },
  kratzer: { keine: "MT", wenige: "EX", mehrere: "GD", viele: "LP" },
  schaden: { nein: "MT", ja: "PO" },
};

const ZONE_NAMES = { oben: "oberen Kante", unten: "unteren Kante", links: "linken Kante", rechts: "rechten Kante",
                     ol: "Ecke oben links", or: "Ecke oben rechts", ul: "Ecke unten links", ur: "Ecke unten rechts" };

// m = {whitening: {...} | null, centering: {...} | null}; answers = {knick: "nein", ...}
export function grade(m, answers, limits = LIMITS) {
  let cond = "MT";
  const reasons = [];
  const add = (c, why) => { cond = worse(cond, c); reasons.push({ cond: c, why }); };

  if (m.whitening) {
    const f = m.whitening.frac;
    const edges = ["oben", "unten", "links", "rechts"], corners = ["ol", "or", "ul", "ur"];
    const we = edges.reduce((a, k) => (f[k] > f[a] ? k : a)), wc = corners.reduce((a, k) => (f[k] > f[a] ? k : a));
    const ce = step(limits.edge, f[we]), cc = step(limits.corner, f[wc]);
    add(ce, ce === "MT" ? "Kanten der Rückseite ohne weiße Stellen" :
      `Weiße Stellen an der ${ZONE_NAMES[we]} (${(f[we] * 100).toFixed(1)} %)`);
    add(cc, cc === "MT" ? "Ecken der Rückseite ohne weiße Stellen" :
      `Weiß an der ${ZONE_NAMES[wc]} (${(f[wc] * 100).toFixed(1)} %)`);
    // Table colour inside the outline: a piece is torn off (back photo only;
    // the dark front border is too close to many table colours).
    if (m.whitening.miss) {
      const mi = m.whitening.miss, wm = [...edges, ...corners].reduce((a, k) => (mi[k] > mi[a] ? k : a));
      if (mi[wm] > MISSING.po) add("PO", `Stück fehlt / ausgerissen: ${ZONE_NAMES[wm]}`);
      else if (mi[wm] > MISSING.pl) add("PL", `Kleines Stück fehlt evtl.: ${ZONE_NAMES[wm]}`);
    }
    // Several worn corners point to more play than one bad spot.
    const worn = corners.filter(k => f[k] > WORN).length;
    if (worn >= 3) add("GD", `${worn} Ecken abgenutzt`);
    else if (worn === 2) add("EX", "2 Ecken abgenutzt");
  } else {
    reasons.push({ cond: "", why: "Kanten nicht gemessen" });
  }
  if (m.whitening && m.whitening.speckCount) {
    reasons.push({ cond: "", why: `Rückseite: ${m.whitening.speckCount} mögliche Kratzer oder Flecken gelb markiert, bitte selbst ansehen` });
  }
  if (m.front) {
    const f = m.front.frac;
    const edges = ["oben", "unten", "links", "rechts"].sort((a, b) => f[b] - f[a]), we = edges[1];
    const wc = ["ol", "or", "ul", "ur"].reduce((a, k) => (f[k] > f[a] ? k : a));
    const ce = step(limits.frontEdge, f[we]), cc = step(limits.frontCorner, f[wc]);
    if (ce !== "MT") add(ce, `Vorderseite: helle Stellen an mehreren Kanten, u. a. ${ZONE_NAMES[we]} (${(f[we] * 100).toFixed(1)} %)`);
    if (cc !== "MT") add(cc, `Vorderseite: ${ZONE_NAMES[wc]} abgenutzt (${(f[wc] * 100).toFixed(1)} %)`);
    if (ce === "MT" && cc === "MT") reasons.push({ cond: "MT", why: "Vorderseite: Kanten und Ecken ohne helle Stellen" });
  }
  if (m.centering && m.centering.sure && m.centering.offset > 15) {
    reasons.push({ cond: "", why: `Zentrierung ${m.centering.ratio} (bei Cardmarket kein Abzug, aber erwähnenswert)` });
  }
  for (const q of QUESTIONS) {
    const a = answers[q.id];
    if (!a) continue;
    const c = ANSWER_GRADE[q.id][a];
    if (c !== "MT") add(c, `${q.text.split(":")[0].replace(/\?$/, "")}: ${q.options.find(o => o[0] === a)[1]}`);
  }
  // Mint only when nothing at all was found; a photo can't prove perfection.
  if (cond === "MT") reasons.push({ cond: "", why: "Nichts gefunden. Mint heißt makellos: im Zweifel lieber als NM anbieten." });
  return { condition: cond, reasons };
}
