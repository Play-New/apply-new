// Work distribution: breadth vs depth across products. Pure counts from the
// per-repo clusters — no PII.
//
// The discriminant a reader would otherwise have to derive by hand: the same
// session volume means opposite things at 2 sessions/product (portfolio
// steering: many products, touched and directed) and at 9 sessions/product
// (sustained building: few products, returned to repeatedly). Neither pole is
// better — but for matching it is one of the most telling signals.
//
// Four signals, all deterministic:
//   - meanSessionsPerProduct / medianSessionsPerProduct
//   - top3Share (share of all sessions spent in the 3 most-worked products)
//   - multiWeekShare (products active in two or more weeks)
//   - shape band: portfolio / balanced / deep focus
import { DAY_MS } from "./window.mjs";
import { median } from "./stats.mjs";

const SHAPE = { balanced: "balanced", portfolio: "portfolio", deepFocus: "deep focus" };
export const DISTRIBUTION_SHAPES = Object.freeze(Object.values(SHAPE));

export function computeDistribution(projects, window) {
  if (!projects?.length) return null;
  projects = projects.filter((p) => p.sessions);
  const counts = projects.map((p) => p.sessions ?? 0).sort((a, b) => b - a);
  const products = counts.length;
  const sessions = counts.reduce((a, b) => a + b, 0);
  if (!sessions) return null;

  const meanSessionsPerProduct = +(sessions / products).toFixed(1);
  const medianSessionsPerProduct = median(counts) ?? 0;
  const top3Share = +(counts.slice(0, 3).reduce((a, b) => a + b, 0) / sessions).toFixed(2);

  // The inclusive endpoint belongs to the fourth week.
  const start = Date.parse(window?.from);
  const week = (t) => Math.min(3, Math.floor((t - start) / (7 * DAY_MS)));
  const multiWeekProducts = projects.filter((p) => week(p.firstTs) < week(p.lastTs)).length;
  const multiWeekShare = +(multiWeekProducts / products).toFixed(2);

  // Shape band — purely for the LLM narrative, not a grade. The portfolio
  // band requires real breadth (≥8 products): 3 products touched twice each
  // is occasional use, not portfolio steering.
  let shape = SHAPE.balanced;
  if (meanSessionsPerProduct >= 6) shape = SHAPE.deepFocus;
  else if (meanSessionsPerProduct <= 2.5 && products >= 8) shape = SHAPE.portfolio;

  return {
    products,
    sessions,
    meanSessionsPerProduct,
    medianSessionsPerProduct,
    top3Share,
    multiWeekProducts,
    multiWeekShare,
    shape,
  };
}
