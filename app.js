"use strict";

let DATA = null;
let cur = null; // last successfully resolved state (SI units)
const prevUnit = {};
const prevType = { 1: "T", 2: "P" };
const lastUnit = {}; // last unit chosen for each value type
const lastVal = {};  // last value (SI) entered for each value type
let lastErr = null;  // why the last lookup failed, if it did

const $ = (id) => document.getElementById(id);

// ---------- units: [toSI, fromSI] ----------
const sc = (k) => [(v) => v * k, (v) => v / k];
const U = {
  T: {
    K: sc(1),
    "°C": [(v) => v + 273.15, (v) => v - 273.15],
    "°F": [(v) => (v - 32) * 5 / 9 + 273.15, (v) => (v - 273.15) * 9 / 5 + 32],
    "°R": sc(5 / 9),
  },
  P: { kPa: sc(1e3), MPa: sc(1e6), bar: sc(1e5), atm: sc(101325), psi: sc(6894.757293168), Pa: sc(1) },
  h: { "kJ/kg": sc(1e3), "J/kg": sc(1), "Btu/lbm": sc(2326) },
  s: { "kJ/(kg·K)": sc(1e3), "J/(kg·K)": sc(1), "Btu/(lbm·°R)": sc(4186.8) },
  v: { "m³/kg": sc(1), "L/kg": sc(1e-3), "ft³/lbm": sc(0.06242796) },
  x: { fraction: sc(1), "%": sc(0.01) },
};
U.u = U.h;
U.cp = U.s;
U.cv = U.s;
U.xo = U.x;

const TYPES = {
  T: "Temperature",
  P: "Pressure",
  h: "Specific enthalpy",
  s: "Specific entropy",
  v: "Specific volume",
  u: "Specific internal energy",
  x: "Quality",
};

const fmt = (x) => (x === null || x === undefined || !Number.isFinite(x) ? "n/a" : String(+x.toPrecision(6)));
const num = (x) => String(+x.toPrecision(7));

// ---------- numeric helpers ----------
function findIndex(axis, x) {
  const n = axis.length;
  if (n < 2 || x < axis[0] || x > axis[n - 1]) return -1;
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (axis[mid] <= x) lo = mid; else hi = mid;
  }
  return lo;
}

function psat(d, T) {
  const s = d.sat;
  if (!s.length) return null;
  const i = findIndex(d.satT, T);
  if (i < 0) return null;
  const a = s[i], b = s[i + 1];
  if (a.Psat === null || b.Psat === null) return null;
  const f = (T - a.T) / (b.T - a.T);
  return Math.exp(Math.log(a.Psat) * (1 - f) + Math.log(b.Psat) * f);
}

// Inverse of psat: saturation temperature at pressure P (below critical).
function tsat(d, P) {
  const s = d.sat;
  if (!s.length || P >= d.meta.Pcrit) return null;
  const lp = Math.log(P);
  for (let i = 0; i < s.length - 1; i++) {
    const a = Math.log(s[i].Psat), b = Math.log(s[i + 1].Psat);
    if (lp >= a && lp <= b) return s[i].T + ((lp - a) / (b - a)) * (s[i + 1].T - s[i].T);
  }
  return null;
}

// 'L' = liquid-like, 'V' = vapor-like, null = unknown.
function side(d, T, P) {
  const { Tcrit, Pcrit } = d.meta;
  if (T >= Tcrit) return P >= Pcrit ? "L" : "V";
  const ps = psat(d, T);
  if (ps === null) return null;
  return P > ps ? "L" : "V";
}

function sideOk(d, T1, P1, T2, P2) {
  const a = side(d, T1, P1), b = side(d, T2, P2);
  return a === null || b === null || a === b;
}

function phaseLabel(d, T, P) {
  const { Tcrit, Pcrit } = d.meta;
  if (T >= Tcrit && P >= Pcrit) return "Supercritical fluid";
  if (T >= Tcrit) return "Gas (above critical temperature)";
  const s = side(d, T, P);
  if (s === "L") return "Compressed (subcooled) liquid";
  if (s === "V") return "Superheated vapor";
  return "Phase unknown";
}

function interpTP(d, key, T, P, force) {
  const lnP = Math.log(P);
  const i = findIndex(d.T, T);
  const j = findIndex(d.lnP, lnP);
  if (i < 0 || j < 0) return { error: "range" };
  const corners = [[i, j], [i + 1, j], [i, j + 1], [i + 1, j + 1]];
  const sides = corners.map(([a, b]) => side(d, d.T[a], d.P[b])).filter((s) => s !== null);
  if (!force && sides.includes("L") && sides.includes("V")) return { error: "saturation" };
  const v = corners.map(([a, b]) => d[key][a][b]);
  if (v.some((x) => x === null)) return { error: "nodata" };
  const tx = (T - d.T[i]) / (d.T[i + 1] - d.T[i]);
  const ty = (lnP - d.lnP[j]) / (d.lnP[j + 1] - d.lnP[j]);
  return {
    value: v[0] * (1 - tx) * (1 - ty) + v[1] * tx * (1 - ty) + v[2] * (1 - tx) * ty + v[3] * tx * ty,
  };
}

function satInterp(d, T) {
  const s = d.sat;
  const i = findIndex(d.satT, T);
  if (i < 0) return null;
  const a = s[i], b = s[i + 1];
  const f = (T - a.T) / (b.T - a.T);
  const out = {};
  for (const k of Object.keys(a)) {
    if (k === "T") continue;
    if (a[k] === null || b[k] === null) return null;
    out[k] = k === "Psat"
      ? Math.exp(Math.log(a[k]) * (1 - f) + Math.log(b[k]) * f)
      : a[k] * (1 - f) + b[k] * f;
  }
  return out;
}

// ---------- state builders ----------
// Saturated liquid/vapor values at T: { P, h:[f,g], s:[f,g], v:[f,g], u:[f,g] }
function satProps(d, T) {
  const r = satInterp(d, T);
  if (!r) return null;
  const P = r.Psat, vf = 1 / r.rhof, vg = 1 / r.rhog;
  return { P, h: [r.hf, r.hg], s: [r.sf, r.sg], v: [vf, vg], u: [r.hf - P * vf, r.hg - P * vg] };
}

function propsSat(d, T, x) {
  const r = satProps(d, T);
  if (!r) return null;
  const o = { T, P: r.P, x, cp: null, cv: null };
  for (const k of ["h", "s", "v", "u"]) o[k] = r[k][0] + x * (r[k][1] - r[k][0]);
  o.phase = x <= 0 ? "Saturated liquid" : x >= 1 ? "Saturated vapor" : "Two-phase mixture";
  return o;
}

// snap=false is used by the solver scans so they never see snapped (discontinuous) values.
function propsTP(d, T, P, snap = true) {
  const g = {};
  for (const k of ["h", "s", "rho", "cp", "cv"]) {
    let r = interpTP(d, k, T, P);
    if (r.error === "saturation" && snap) {
      if (T < d.meta.Tcrit) {
        const sd = side(d, T, P);
        const o = sd ? propsSat(d, T, sd === "L" ? 0 : 1) : null;
        if (o) {
          o.P = P;
          o.phase = "Near saturation: treated as saturated " + (sd === "L" ? "liquid" : "vapor");
          return o;
        }
      }
      r = interpTP(d, k, T, P, true); // near the critical point, properties are continuous
    }
    if (r.error === "range" || r.error === "saturation") return { error: r.error };
    g[k] = r.error ? null : r.value;
  }
  if (g.h === null || g.rho === null) return { error: "nodata" };
  return {
    T, P, x: null, h: g.h, s: g.s, v: 1 / g.rho, u: g.h - P / g.rho,
    cp: g.cp, cv: g.cv, phase: phaseLabel(d, T, P),
  };
}

// ---------- 1-D root finder: scan nodes for a sign change, then bisect ----------
function solve1D(nodes, fn, ok) {
  let pp = null, pf = null;
  for (const p of nodes) {
    const f = fn(p);
    if (f !== null && pf !== null && pf * f <= 0 && ok(pp, p)) {
      let a = pp, b = p, fa = pf;
      for (let k = 0; k < 50; k++) {
        const m = (a + b) / 2, fm = fn(m);
        if (fm === null) break;
        if (fa * fm <= 0) b = m; else { a = m; fa = fm; }
      }
      return (a + b) / 2;
    }
    pp = p; pf = f;
  }
  return null;
}

// ---------- resolve any supported pair of properties into a full state ----------
function resolve(d, q) {
  const has = (t) => t in q;
  const { Tcrit, Pcrit } = d.meta;
  const bad = (t) => has(t) && !Number.isFinite(q[t]);
  if (Object.keys(q).some(bad)) return { error: "input" };
  if (has("P") && !(q.P > 0)) return { error: "pressure" };
  if (has("x") && !(q.x >= 0 && q.x <= 1)) return { error: "xrange" };

  if (has("T") && has("P")) return propsTP(d, q.T, q.P);

  // One of T / P plus another property
  if (has("T") || has("P")) {
    const fixedT = has("T");
    const Y = Object.keys(q).find((t) => t !== "T" && t !== "P");
    const target = q[Y];

    if (fixedT) {
      const T = q.T;
      if (Y === "x") return propsSat(d, T, q.x) || { error: "satrange" };
      if (T < Tcrit) {
        const r = satProps(d, T);
        if (r) {
          const [yf, yg] = r[Y];
          if (yf !== yg && target >= Math.min(yf, yg) && target <= Math.max(yf, yg)) {
            return propsSat(d, T, (target - yf) / (yg - yf));
          }
        }
      }
      const lnP = solve1D(
        d.lnP,
        (p) => { const r = propsTP(d, T, Math.exp(p), false); return r.error || r[Y] === null ? null : r[Y] - target; },
        (a, b) => sideOk(d, T, Math.exp(a), T, Math.exp(b))
      );
      return lnP === null ? { error: "nosolution" } : propsTP(d, T, Math.exp(lnP));
    }

    const P = q.P;
    if (P < Pcrit) {
      const Ts = tsat(d, P);
      if (Ts !== null) {
        if (Y === "x") return propsSat(d, Ts, q.x) || { error: "satrange" };
        const r = satProps(d, Ts);
        if (r) {
          const [yf, yg] = r[Y];
          if (yf !== yg && target >= Math.min(yf, yg) && target <= Math.max(yf, yg)) {
            return propsSat(d, Ts, (target - yf) / (yg - yf));
          }
        }
      }
    }
    if (Y === "x") return { error: "noquality" };
    const T = solve1D(
      d.T,
      (t) => { const r = propsTP(d, t, P, false); return r.error || r[Y] === null ? null : r[Y] - target; },
      (a, b) => sideOk(d, a, P, b, P)
    );
    return T === null ? { error: "nosolution" } : propsTP(d, T, P);
  }

  // Quality plus h / s / v / u
  if (has("x")) {
    const Y = Object.keys(q).find((t) => t !== "x");
    const T = solve1D(
      d.satT,
      (t) => { const r = propsSat(d, t, q.x); return r ? r[Y] - q[Y] : null; },
      () => true
    );
    return T === null ? { error: "nosolution" } : propsSat(d, T, q.x);
  }

  return { error: "pair" };
}

const ERRORS = {
  input: "Enter valid numbers in both boxes.",
  pressure: "Pressure must be greater than zero.",
  xrange: "Quality must be between 0 and 1 (0 and 100%).",
  range: "That state is outside the data range for this substance.",
  saturation: "That state is too close to the saturation line to interpolate reliably. Nudge a value slightly, or use quality.",
  nodata: "No data at this state (invalid or unsupported region).",
  nosolution: "No state matches those values within this substance's data range.",
  satrange: "That temperature or pressure is outside this substance's saturation range.",
  noquality: "Quality only exists below the critical pressure, inside the two-phase dome.",
  pair: "Pair enthalpy, entropy, volume or internal energy with temperature, pressure or quality.",
};

// ---------- rendering ----------
function show(el) { $("results").replaceChildren(el); }

function message(text, cls) {
  const p = document.createElement("p");
  p.className = "msg " + cls;
  p.textContent = text;
  show(p);
}

const OUT_ROWS = [
  ["Temperature", "T"], ["Pressure", "P"], ["Quality (x)", "xo"],
  ["Specific volume (v)", "v"], ["Internal energy (u)", "u"], ["Enthalpy (h)", "h"],
  ["Entropy (s)", "s"], ["Cp", "cp"], ["Cv", "cv"],
];
const outUnit = {
  T: "K", P: "kPa", xo: "fraction", v: "m³/kg", u: "kJ/kg", h: "kJ/kg",
  s: "kJ/(kg·K)", cp: "kJ/(kg·K)", cv: "kJ/(kg·K)",
};

// Quality for display: real quality in the dome, otherwise 0 (liquid side) or 1 (vapor side).
function qualityOut(d, st) {
  if (st.x !== null) return st.x;
  const sd = side(d, st.T, st.P);
  return sd === "L" ? 0 : sd === "V" ? 1 : null;
}

function renderState(st) {
  const frag = document.createDocumentFragment();
  const ph = document.createElement("p");
  ph.className = "phase";
  ph.textContent = st.phase;
  frag.appendChild(ph);

  const table = document.createElement("table");
  const body = table.createTBody();
  for (const [name, key] of OUT_ROWS) {
    const si = st[key];
    if ((key === "cp" || key === "cv") && si === null) continue;
    const tr = body.insertRow();
    tr.insertCell().textContent = name;
    const c = tr.insertCell();
    c.className = "num";
    const paint = () => {
      c.textContent = si === null || si === undefined ? "n/a" : fmt(U[key][outUnit[key]][1](si));
    };
    paint();
    const sel = document.createElement("select");
    sel.setAttribute("aria-label", name + " unit");
    for (const u of Object.keys(U[key])) sel.add(new Option(u, u));
    sel.value = outUnit[key];
    sel.addEventListener("change", () => { outUnit[key] = sel.value; paint(); });
    tr.insertCell().appendChild(sel);
  }
  frag.appendChild(table);
  show(frag);
}

// ---------- main compute ----------
function compute(notice) {
  const d = DATA[$("fluid").value];
  const q = {};
  for (const i of [1, 2]) {
    const raw = $("val" + i).value;
    if (raw === "") {
      if (!notice) { cur = null; lastErr = null; }
      return notice ? message(notice, "error") : message("Enter a value in both boxes.", "muted");
    }
    const t = $("type" + i).value;
    q[t] = U[t][$("unit" + i).value][0](Number(raw));
    if (Number.isFinite(q[t])) lastVal[t] = q[t];
  }
  const st = resolve(d, q);
  if (st.error) {
    cur = null;
    lastErr = ERRORS[st.error] || "Could not resolve that state.";
    return message(lastErr, "error");
  }
  st.xo = qualityOut(d, st);
  cur = st;
  lastErr = null;
  renderState(st);
}

// ---------- UI wiring ----------
function fillUnits(i, type) {
  const sel = $("unit" + i);
  sel.replaceChildren(...Object.keys(U[type]).map((u) => new Option(u, u)));
  if (lastUnit[type] && U[type][lastUnit[type]]) sel.value = lastUnit[type];
  prevUnit[i] = sel.value;
}

// Fill box i with `type`: from the current state if there is one, else the last value entered for it.
function setBox(i, type) {
  const v = cur ? cur[type] : lastVal[type];
  $("val" + i).value =
    v === null || v === undefined || !Number.isFinite(v) ? "" : num(U[type][$("unit" + i).value][1](v));
}

// If a type switch left a box blank, explain why.
function blankNotice() {
  for (const i of [1, 2]) {
    const t = $("type" + i).value;
    if ($("val" + i).value !== "") continue;
    if (cur && t === "x" && cur.x === null) {
      return "Quality isn't defined here: the current state (" + cur.phase.toLowerCase() +
        ") is outside the two-phase dome. Enter a quality between 0 and 1 to look up a saturated state instead.";
    }
    if (!cur && lastErr) {
      return "Couldn't fill in " + TYPES[t].toLowerCase() +
        " because the previous values don't give a valid state. " + lastErr;
    }
  }
  return null;
}

function onUnit(i) {
  const type = $("type" + i).value;
  const unit = $("unit" + i).value;
  const raw = $("val" + i).value;
  if (raw !== "" && Number.isFinite(Number(raw))) {
    const si = U[type][prevUnit[i]][0](Number(raw));
    $("val" + i).value = num(U[type][unit][1](si));
  }
  prevUnit[i] = unit;
  lastUnit[type] = unit;
  compute();
}

function onType(i) {
  const j = 3 - i;
  const t = $("type" + i).value;
  const old = prevType[i];
  if (t === $("type" + j).value) {
    // Same type chosen twice: swap, so the other box takes over the type this one left.
    $("type" + j).value = old;
    prevType[j] = old;
    fillUnits(j, old);
    setBox(j, old);
  }
  prevType[i] = t;
  fillUnits(i, t);
  setBox(i, t);
  compute(blankNotice());
}

async function init() {
  try {
    const res = await fetch("data/fluids.json");
    if (!res.ok) throw new Error("HTTP " + res.status);
    DATA = await res.json();
  } catch (e) {
    return message("Could not load data/fluids.json (" + e.message + "). If you opened this file directly, use a local server instead.", "error");
  }
  for (const d of Object.values(DATA)) {
    d.lnP = d.P.map(Math.log);
    d.satT = d.sat.map((r) => r.T);
  }

  $("fluid").replaceChildren(...Object.keys(DATA).map((n) => new Option(n, n)));
  for (const i of [1, 2]) {
    $("type" + i).replaceChildren(...Object.entries(TYPES).map(([k, n]) => new Option(n, k)));
    $("type" + i).value = prevType[i];
    fillUnits(i, prevType[i]);
    $("unit" + i).addEventListener("change", () => onUnit(i));
    $("type" + i).addEventListener("change", () => onType(i));
    $("val" + i).addEventListener("input", () => compute());
  }
  $("fluid").addEventListener("change", () => compute());
  compute();
}

init();
