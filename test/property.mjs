import { test } from "node:test";

const DEFAULT_SEED = 2174;

// Mulberry32 uses only 32-bit arithmetic before scaling the result.
export function random(seed = DEFAULT_SEED) {
  function next() {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), seed | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  }
  const int = (min, max) => min + Math.floor(next() * (max - min + 1));
  const pick = (xs) => xs[int(0, xs.length - 1)];
  const array = (min, max, gen) => Array.from({ length: int(min, max) }, (_, i) => gen(i));
  const string = (alphabet, min, max) => array(min, max, () => pick(alphabet)).join("");
  function iso(window, inside) {
    const start = Date.parse(window.from), end = Date.parse(window.to);
    const gap = pick([1, int(1, end - start)]);
    return new Date(inside ? pick([start, end, int(start, end)]) : pick([start - gap, end + gap])).toISOString();
  }
  function shuffle(xs) {
    const out = [...xs];
    for (let i = out.length - 1; i > 0; i--) {
      const j = int(0, i);
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }
  return { int, pick, array, string, iso, shuffle };
}

// Shrink the generated parameters so the property can rebuild linked records together.
function* smaller(value) {
  if (Number.isSafeInteger(value) && value !== 0) {
    yield 0;
    for (let step = Math.floor(Math.abs(value) / 2); step; step = Math.floor(step / 2)) {
      yield value - Math.sign(value) * step;
    }
  }
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value) && value.length) {
    yield [];
    for (let i = 0; i < value.length; i++) yield value.filter((_, j) => i !== j);
  }
  for (const [key, child] of Object.entries(value)) {
    for (const replacement of smaller(child)) {
      const copy = Array.isArray(value) ? [...value] : { ...value };
      copy[key] = replacement;
      yield copy;
    }
  }
}

export function forAll(name, gen, prop, { runs = 80, seed = DEFAULT_SEED } = {}) {
  test(name, async () => {
    const rng = random(seed);
    for (let i = 0; i < runs; i++) {
      let input;
      try {
        input = gen(rng);
        await prop(input);
      } catch (error) {
        shrink: while (true) {
          for (const candidate of smaller(input)) {
            try {
              await prop(candidate);
            } catch (failure) {
              if (failure.name !== error.name || failure.operator !== error.operator) continue;
              input = candidate;
              error = failure;
              continue shrink;
            }
          }
          break;
        }
        throw new Error(`${name} seed=${seed} case=${i} minimal=${JSON.stringify(input)}\n${error.message}`, { cause: error });
      }
    }
  });
}

export const stamp = "2026-05-01T10:00:00.000Z";
export const product = (label, rootCommits = []) => ({ id: `origin:forge.invalid/${label}`, label, rootCommits });
export const toolUse = (name, path = "", cmd = "") => ({ name, path, cmd, q: "" });
export const message = (ts = stamp, textRedacted = "", toolUses = []) => ({
  ts, role: textRedacted ? "user" : "assistant", textRedacted, toolUses,
});
export const session = (sessionId, repo, messages, source = "codex") => ({
  sessionId, source, product: repo, cwdRaw: "", cwdRedacted: `/work/${repo.label}`, messages,
});
export const headlessRun = (repo, promptKey, from = stamp, to = from) => ({
  source: "codex", folder: repo ? `/work/${repo.label}` : "", from, to,
  ...(repo && { product: repo, promptKey, commits: 0, checksRun: false, edits: [] }),
});
