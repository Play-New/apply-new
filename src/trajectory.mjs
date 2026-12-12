// Trajectory: what changed in how this person works over the window.
//
// Three deterministic signals, each computed across ALL sessions (not per
// project), splitting the window in half by time:
//
//   1. Behavioral shifts — same metric measured early vs late.
//      Median prompt length, delegation rate, research:mutation, verification
//      frequency. Each gets a magnitude (number) and a direction tag.
//
//   2. Topic clusters — web queries grouped by theme, chronological. Tells
//      the cultural reading list, not just "which framework".
//
//   3. New vocabulary — words that show up only in the late half AND recur
//      across multiple distinct prompts (one-offs filtered out).
//
// Output goes into the digest, the candidate.json (under `trajectory`), and is
// rendered both in profile.md and on the dashboard detail page.
import { webQuery } from "./adapters/tool-vocab.mjs";
import { median } from "./stats.mjs";

const ms = (iso) => (iso ? Date.parse(iso) : NaN);

const MUTATION = new Set(["Edit", "Write", "NotebookEdit", "MultiEdit"]);
const RESEARCH = new Set(["Read", "Grep", "Glob", "WebSearch", "WebFetch"]);
const DELEGATION = new Set(["Task", "Agent"]);
const CHECK_RE = /\b(eslint|tsc|typecheck|playwright|npm (run )?(build|test)|pnpm (build|test)|vitest|jest)\b/i;

// The split is date-anchored, so a bursty history can leave one half with a
// handful of sessions and the other with a hundred-plus. A direction tag needs
// a floor per half, not per total: below this the halves are not comparable and
// `shifts` reports the counts without deltas.
export const MIN_SESSIONS_PER_HALF = 15;

// Theme clusters for web queries — broad on purpose. The point is to surface
// the cultural reading list, not to classify with precision.
const TOPIC_RULES = [
  ["agent architecture", /agent|mcp\b|skill|claude code|subagent|orchestrat|sdk/i],
  ["design & UI", /design|typograph|figma|swiss|grid|color|spacing|aesthet|ui\b|notebooklm|shadcn/i],
  ["security & auth", /auth\b|oauth|jwt|rls|injection|security|csrf|cors|encryption/i],
  ["dev tooling", /eslint|prettier|tsc|playwright|vitest|jest|next\.config|build|vercel|deploy/i],
  ["data & schema", /supabase|postgres|sql|schema|migration|drizzle|prisma|index\b/i],
  ["AI patterns", /prompt|caching|tool use|streaming|context window|anthropic|llm\b|reasoning/i],
  ["business & domain", /booking\.com|hotel|venue|invoice|fic\b|crm|brand|creator|youtube|instagram|tiktok/i],
];

// Stop words: common function words in EN and IT, plus high-frequency
// non-content words specific to coding chats. The signal we want is concepts
// adopted, not connective tissue.
const STOPWORDS = new Set([
  // EN function words
  "the","and","for","with","this","that","from","into","onto","when","then","else","over","than","more","less",
  "have","has","had","what","which","there","here","just","also","like","want","need","make","made","does","done","very",
  "these","those","some","other","such","each","both","most","many","much","only","even","still","they",
  "their","them","your","yours","ours","mine","about","after","before","while","where","because","been",
  "being","its","not","but","can","cannot","could","would","should","shall","will","please","using","use","used","one","two",
  "let","yes","okay","fine","needs","got","get","see","look","files","file","line","code","thanks","really","truly",
  "say","said","saying","tell","told","think","thought","know","knew","known","find","found","right","wrong",
  "good","bad","new","old","next","previous","last","first","second","third","another","example","every","always","never",
  "between","without","within","through","throughout","across","along","around","without","via","per","upon","unless","until",
  "instead","whether","though","although","however","therefore","thus","hence","indeed","actually","essentially",
  // IT function words and very common verbs
  "puoi","sono","sei","della","dello","delle","degli","alla","allo","alle","agli","negli","nello","nelle",
  "questo","questa","questi","queste","cosa","come","dove","quando","perche","perché","tutto","tutti","tutte",
  "anche","molto","solo","ancora","gia","già","mai","sempre","ora","adesso","forse","tipo","fatto","fare","fai",
  "ho","ha","hai","hanno","cui","gli","io","tu","lui","lei","loro","noi","voi","della","del","dell","nel",
  "facciamo","faccio","facevo","fece","fatto","fatti","fatta","fatte","detto","detti","dico","dici","dice",
  "vedere","vedo","vedi","vede","visto","vista","visti","viste","quello","quella","quelli","quelle","quale",
  "ecco","poi","quindi","invece","mentre","sotto","sopra","sempre","ancora","subito","spesso","mai","ogni",
  "altro","altra","altri","altre","stesso","stessa","stessi","stesse","prima","dopo","durante","oltre",
  "perfetto","esempio","esempi","parte","parti","modo","modi","cose","cosa","caso","casi","punto","punti",
  "magari","credo","penso","pensavo","sembra","sembrava","mostra","mostri","mostro","metti","metto","mette","messo",
  "vorrei","volere","voglio","vogliamo","puoi","posso","possiamo","può","possono","provo","provare","prova",
  "fammi","dimmi","sai","so","sappiamo","sapere","capito","capire","capisco","grazie","ciao","salve",
  "che","chi","con","per","tra","fra","una","uno","una","alle","del","dal","dai","dagli","sulle","sui","sul",
  "avere","aver","mettere","dentro","fuori","sopra","tutta","senso","giusto","nulla","niente","forse","probabilmente",
  "molto","poco","spesso","mai","sempre","ovviamente","sicuramente","ovvio","semplice","facile","difficile","meglio","peggio",
  // Italian function/common words that kept slipping through the >=4 char filter.
  "allora","ormai","appena","presto","tardi","subito","raramente","tanto","tanti","tante","alcuni","alcune","ancora",
  "domanda","domande","rispondi","risposta","risposte","risponde","chiede","chiedi","chiedo","chiesto","chiesti","chieste",
  "dire","dico","dici","dice","detto","detti","detta","dette","dicono","dicendo","dicevo","disse","dissi","dissero",
  "vero","veri","vera","vere","verita","verità","falso","falsi","falsa","false",
  "essere","siamo","siete","era","eri","ero","erano","fosse","fossi","fui","fu","stato","stata","stati","state","stando",
  "andare","andiamo","andate","vado","vada","venire","vengo","viene","vieni","veniamo","venite","venuto","venuti",
  "primo","seconda","secondo","terzo","ultimo","ultima","ultimi","ultime","prossimo","prossima","prossimi","prossime",
  "qui","qua","lì","là","quella","quello","queste","questi","quelli","quelle",
  "bene","molto","poco","poca","pochi","tutto","tutta","tutti","tutte","stesso","stessa","stessi","stesse",
  "okay","perfetto","ottimo","ottima","ottimi","ottime","brava","bravo","brave","bravi","grazie",
  "sembra","sembrava","sembrano","pare","pareva","parre","credo","penso","pensavo","credevo",
  "cosa","cose","cosi","così","punto","punti","parte","parti","modo","modi","tipo","tipi",
  "quindi","quello","questa","questo","cose","cose","contro","tra","fra","oltre","durante","mentre",
]);


function direction(early, late, threshold = 0.15) {
  if (early == null || late == null) return "n/a";
  if (early === 0 && late === 0) return "stable";
  const base = Math.max(Math.abs(early), 1e-9);
  const delta = (late - early) / base;
  if (Math.abs(delta) < threshold) return "stable";
  return delta > 0 ? "up" : "down";
}

// A resumed session contributes only the messages active in each half.
function splitHalves(parsed, mid) {
  const early = [], late = [];
  for (const s of parsed.sessions) {
    const before = [], after = [];
    for (const m of s.messages) (ms(m.ts) < mid ? before : after).push(m);
    if (before.length) early.push({ messages: before });
    if (after.length) late.push({ messages: after });
  }
  return { early, late, midpoint: new Date(mid).toISOString().slice(0, 10) };
}

// Exclude system-injected user messages from the median: compaction summary
// requests are 1000+ words and dwarf the candidate's own input, and task
// notifications are XML noise.
const SYSTEM_PROMPT_RE = /^(<task-notification>|Your task is to create a detailed summary of the conversation|This session is being continued from a previous conversation)/i;

function metricsFor(sessions) {
  let userMsgs = 0;
  let delegations = 0;
  let mutations = 0;
  let research = 0;
  const promptWords = [];
  let sessWithChecks = 0;

  for (const s of sessions) {
    let hasCheck = false;
    for (const m of s.messages) {
      if (m.role === "user" && m.textRedacted.trim() && !SYSTEM_PROMPT_RE.test(m.textRedacted.trim())) {
        userMsgs++;
        const w = m.textRedacted.trim().split(/\s+/).length;
        if (w > 0) promptWords.push(w);
      }
      for (const u of m.toolUses) {
        if (DELEGATION.has(u.name)) delegations++;
        if (MUTATION.has(u.name)) mutations++;
        if (RESEARCH.has(u.name)) research++;
        if (u.cmd && CHECK_RE.test(u.cmd)) hasCheck = true;
      }
    }
    if (hasCheck) sessWithChecks++;
  }

  return {
    sessions: sessions.length,
    medianPromptWords: median(promptWords),
    delegationRate: userMsgs ? +(delegations / userMsgs).toFixed(3) : 0,
    researchToMutation: mutations ? +(research / mutations).toFixed(2) : null,
    verificationRate: sessions.length ? +(sessWithChecks / sessions.length).toFixed(2) : 0,
  };
}

function computeShifts(parsed, mid) {
  if (parsed.sessions.length < 4) return { available: false };
  const { early, late, midpoint } = splitHalves(parsed, mid);
  const e = metricsFor(early);
  const l = metricsFor(late);
  // Refuse a direction on an imbalanced split. The cut point stays where it
  // is; only the claim is withheld. Counts travel with the refusal so a reader
  // can see the imbalance the old code hid.
  const thin = [];
  if (e.sessions < MIN_SESSIONS_PER_HALF) thin.push(`early half (${e.sessions})`);
  if (l.sessions < MIN_SESSIONS_PER_HALF) thin.push(`late half (${l.sessions})`);
  if (thin.length) {
    return {
      available: false,
      midpoint,
      early: e,
      late: l,
      reason: `below the ${MIN_SESSIONS_PER_HALF}-sessions-per-half minimum: ${thin.join(", ")}`,
    };
  }
  return {
    available: true,
    midpoint,
    early: e,
    late: l,
    deltas: [
      { metric: "median prompt words",  format: "number",  early: e.medianPromptWords,   late: l.medianPromptWords,   dir: direction(e.medianPromptWords, l.medianPromptWords) },
      { metric: "delegation rate",      format: "percent", early: e.delegationRate,      late: l.delegationRate,      dir: direction(e.delegationRate, l.delegationRate) },
      { metric: "research:mutation",    format: "ratio",   early: e.researchToMutation,  late: l.researchToMutation,  dir: direction(e.researchToMutation, l.researchToMutation) },
      { metric: "verification rate",    format: "percent", early: e.verificationRate,    late: l.verificationRate,    dir: direction(e.verificationRate, l.verificationRate) },
    ],
  };
}

function computeTopics(parsed) {
  const buckets = new Map(); // quarter -> theme -> count
  for (const s of parsed.sessions) {
    for (const m of s.messages) {
      for (const u of m.toolUses) {
        const wq = webQuery(u);
        if (!wq) continue;
        const t = ms(m.ts);
        if (!Number.isFinite(t)) continue;
        const q = `${new Date(t).getUTCFullYear()}-Q${Math.floor(new Date(t).getUTCMonth() / 3) + 1}`;
        let theme = "other";
        for (const [name, re] of TOPIC_RULES) if (re.test(wq)) { theme = name; break; }
        if (theme === "other") continue;
        if (!buckets.has(q)) buckets.set(q, new Map());
        const m2 = buckets.get(q);
        m2.set(theme, (m2.get(theme) || 0) + 1);
      }
    }
  }
  return [...buckets.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([quarter, themes]) => ({
      quarter,
      themes: [...themes.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 4)
        .map(([name, count]) => ({ name, count })),
    }));
}

function computeNewVocabulary(parsed, mid) {
  if (parsed.sessions.length < 4) return [];

  // word -> { firstSeenTs, latePrompts, total }
  // We produce CANDIDATES here: late-only words that recur. Telling
  // "domain-specific" apart from "common chat" requires semantics, so the
  // LLM step does the final filter on this list.
  const word = new Map();
  const promptId = (s, m) => `${s.sessionId}:${m.uuid || m.ts}`;
  const wordRe = /[A-Za-z][A-Za-z-]{3,}/g;

  for (const s of parsed.sessions) {
    for (const m of s.messages) {
      if (m.role !== "user" || !m.textRedacted) continue;
      if (SYSTEM_PROMPT_RE.test(m.textRedacted.trim())) continue;
      const t = ms(m.ts);
      if (!Number.isFinite(t)) continue;
      const seen = new Set();
      const pid = promptId(s, m);
      const tokens = m.textRedacted.toLowerCase().match(wordRe) || [];
      for (const w of tokens) {
        if (STOPWORDS.has(w)) continue;
        if (seen.has(w)) continue;
        seen.add(w);
        if (!word.has(w)) word.set(w, { first: t, latePrompts: new Set(), total: 0 });
        const entry = word.get(w);
        entry.total++;
        if (t < entry.first) entry.first = t;
        if (t >= mid) entry.latePrompts.add(pid);
      }
    }
  }

  const candidates = [];
  for (const [w, e] of word) {
    if (e.first >= mid && e.latePrompts.size >= 3) {
      candidates.push({ word: w, count: e.total, distinctLate: e.latePrompts.size });
    }
  }
  candidates.sort((a, b) => b.distinctLate - a.distinctLate || b.count - a.count);
  // Up to 30 candidates: the LLM gets generous breadth and picks ~6-10 that
  // are actually domain/technical concepts.
  return candidates.slice(0, 30).map((c) => c.word);
}

export function buildTrajectory(parsed) {
  const mid = (ms(parsed.window?.from) + ms(parsed.window?.to)) / 2;
  return {
    shifts: computeShifts(parsed, mid),
    topics: computeTopics(parsed),
    // Raw recurring-late words. The LLM step picks the technical/domain ones
    // out of this list and writes them into trajectory.vocabularyAdopted on
    // the final profile.
    vocabularyCandidates: computeNewVocabulary(parsed, mid),
  };
}
