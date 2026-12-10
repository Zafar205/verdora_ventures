// Pure TypeScript evaluation of the exported hydro_ml models (no Python at runtime).
// Tree ensembles come from scikit-learn HistGradientBoosting ("le": x <= t goes left)
// and XGBoost ("lt": x < t goes left, float32 compare). Linear = the Ridge pipeline.

export interface Tree {
  f: number[]; t: number[]; l: number[]; r: number[]; m: (number | boolean)[]; leaf: number[]; v: number[]; c: number[];
}
export interface TreeModel { kind: "trees"; cmp: "le" | "lt"; f32?: boolean; base: number; trees: Tree[] }
export interface LinearModel {
  kind: "linear"; median: (number | null)[]; indicator: number[]; mean: number[]; scale: number[]; coef: number[]; intercept: number;
}
export type ModelFn = TreeModel | LinearModel;

const goesLeft = (m: TreeModel, tr: Tree, n: number, x: number) => {
  if (Number.isNaN(x)) return !!tr.m[n];
  const xv = m.f32 ? Math.fround(x) : x;
  return m.cmp === "le" ? xv <= tr.t[n] : xv < tr.t[n];
};

export function predict(fn: ModelFn, x: number[]): number {
  if (fn.kind === "linear") {
    const z: number[] = x.map((v, j) => (Number.isNaN(v) ? (fn.median[j] ?? 0) : v));
    for (const j of fn.indicator) z.push(Number.isNaN(x[j]) ? 1 : 0);
    let s = fn.intercept;
    for (let j = 0; j < z.length; j++) s += fn.coef[j] * ((z[j] - fn.mean[j]) / (fn.scale[j] || 1));
    return s;
  }
  let s = fn.base;
  for (const tr of fn.trees) {
    let n = 0;
    while (!tr.leaf[n]) n = goesLeft(fn, tr, n, x[tr.f[n]]) ? tr.l[n] : tr.r[n];
    s += tr.v[n];
  }
  return s;
}

// ---- TreeSHAP (path-dependent), a port of Lundberg et al. 2018, Algorithm 2 ----

interface PE { d: number; z: number; o: number; w: number }

function extend(p: PE[], depth: number, z: number, o: number, d: number) {
  p[depth] = { d, z, o, w: depth === 0 ? 1 : 0 };
  for (let i = depth - 1; i >= 0; i--) {
    p[i + 1].w += (o * p[i].w * (i + 1)) / (depth + 1);
    p[i].w = (z * p[i].w * (depth - i)) / (depth + 1);
  }
}

function unwind(p: PE[], depth: number, idx: number) {
  const o = p[idx].o, z = p[idx].z;
  let next = p[depth].w;
  for (let i = depth - 1; i >= 0; i--) {
    if (o !== 0) {
      const tmp = p[i].w;
      p[i].w = (next * (depth + 1)) / ((i + 1) * o);
      next = tmp - (p[i].w * z * (depth - i)) / (depth + 1);
    } else {
      p[i].w = (p[i].w * (depth + 1)) / (z * (depth - i));
    }
  }
  for (let i = idx; i < depth; i++) { p[i].d = p[i + 1].d; p[i].z = p[i + 1].z; p[i].o = p[i + 1].o; }
}

function unwoundSum(p: PE[], depth: number, idx: number) {
  const o = p[idx].o, z = p[idx].z;
  let next = p[depth].w, total = 0;
  for (let i = depth - 1; i >= 0; i--) {
    if (o !== 0) {
      const tmp = (next * (depth + 1)) / ((i + 1) * o);
      total += tmp;
      next = p[i].w - tmp * z * ((depth - i) / (depth + 1));
    } else {
      total += p[i].w / z / ((depth - i) / (depth + 1));
    }
  }
  return total;
}

function recurse(m: TreeModel, tr: Tree, x: number[], phi: number[], n: number, parent: PE[], depth: number, pz: number, po: number, pd: number) {
  const p = parent.slice(0, depth).map((e) => ({ ...e }));
  extend(p, depth, pz, po, pd);
  if (tr.leaf[n]) {
    for (let i = 1; i <= depth; i++) {
      const w = unwoundSum(p, depth, i);
      phi[p[i].d] += w * (p[i].o - p[i].z) * tr.v[n];
    }
    return;
  }
  const split = tr.f[n];
  const left = goesLeft(m, tr, n, x[split]);
  const hot = left ? tr.l[n] : tr.r[n], cold = left ? tr.r[n] : tr.l[n];
  const cover = tr.c[n] || 1;
  let iz = 1, io = 1, k = 0;
  for (; k <= depth; k++) if (p[k].d === split) break;
  if (k !== depth + 1) { iz = p[k].z; io = p[k].o; unwind(p, depth, k); depth -= 1; }
  recurse(m, tr, x, phi, hot, p, depth + 1, (tr.c[hot] / cover) * iz, io, split);
  recurse(m, tr, x, phi, cold, p, depth + 1, (tr.c[cold] / cover) * iz, 0, split);
}

/** SHAP value per feature for one row. */
export function shap(fn: TreeModel, x: number[]): number[] {
  const phi = new Array(x.length).fill(0);
  for (const tr of fn.trees) recurse(fn, tr, x, phi, 0, [], 0, 1, 1, -1);
  return phi;
}
