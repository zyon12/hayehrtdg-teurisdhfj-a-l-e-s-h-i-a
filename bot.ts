import { randomUUID } from 'node:crypto';

const BASE_URL = (process.env.QTGAME_BASE_URL ?? 'https://qtgame.fun').replace(/\/+$/, '');
const COOKIE = process.env.QTGAME_COOKIE;
const STATE_PATH = (process.env.QTGAME_STATE_PATH ?? '/api/game').trim();
const ENABLE_ACTIONS = parseBool(process.env.QTGAME_ENABLE_ACTIONS);
const ENABLE_COMPLETE = parseBool(process.env.QTGAME_ENABLE_COMPLETE ?? 'true');
const IGNORE_HUMAN_DUE = parseBool(process.env.QTGAME_IGNORE_HUMAN_DUE);
const MAX_WAIT_SEC = Number(process.env.QTGAME_MAX_WAIT_SEC ?? '240');
const WAIT_BUFFER_SEC = Number(process.env.QTGAME_WAIT_BUFFER_SEC ?? '20');
const WAIT_AFTER_START = parseBool(process.env.QTGAME_WAIT_AFTER_START ?? 'true');
const JOB_POLL_ATTEMPTS = Number(process.env.QTGAME_JOB_POLL_ATTEMPTS ?? '3');
const JOB_POLL_INTERVAL_MS = Number(process.env.QTGAME_JOB_POLL_INTERVAL_MS ?? '4000');
const TIMEOUT_MS = 25_000;

function parseBool(value: string | undefined): boolean {
  if (!value) return false;
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatDuration(totalSec: number): string {
  const safe = Math.max(0, Math.round(totalSec));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}m ${secs}s`;
}

type JobItem = {
  title?: string;
  seconds?: number;
  costSeconds?: number;
  xp?: number;
  gold?: number;
  goldReward?: number;
  reward?: unknown;
  rewards?: unknown;
  loot?: unknown;
  drops?: unknown;
  gear?: unknown;
  item?: unknown;
  items?: unknown;
  slots?: unknown;
};

type JobTier = 'low' | 'medium' | 'high';

type GameStateResponse = {
  version?: number;
  now?: number;
  human?: { site?: string; due?: boolean };
  jobs?: JobItem[];
  game?: {
    role?: string;
    level?: number;
    energy?: number;
    gold?: number;
    tokens?: number;
    wins?: number;
    jobs?: number;
    xp?: number;
    cup?: { readyAt?: number };
    run?: {
      id?: number;
      start?: number;
      end?: number;
      resolved?: boolean;
      job?: { title?: string };
    };
  };
  world?: {
    me?: string;
    rank?: number;
    unreadReports?: number;
  };
};

type GameActionPayload = {
  hero: string;
  version: number;
  request: string;
  action: Record<string, unknown>;
};

const GEAR_KEYWORDS = [
  'armor',
  'weapon',
  'sword',
  'bow',
  'staff',
  'dagger',
  'axe',
  'shield',
  'helm',
  'helmet',
  'hood',
  'robe',
  'robes',
  'chest',
  'boots',
  'feet',
  'gloves',
  'grips',
  'hands',
  'belt',
  'waist',
  'ring',
  'amulet',
  'gear',
  'equip',
  'equipment',
  'senjata',
  'zirah',
  'baju',
  'sepatu',
  'sarung',
  'sabuk',
];

function buildHeaders(withJsonBody = false): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': 'Mozilla/5.0',
  };
  if (withJsonBody) {
    headers['Content-Type'] = 'application/json';
    headers.Origin = BASE_URL;
    headers.Referer = `${BASE_URL}/`;
  }
  if (COOKIE) headers.Cookie = COOKIE;
  return headers;
}

async function fetchGameState(): Promise<GameStateResponse> {
  const normalized = STATE_PATH.startsWith('/') ? STATE_PATH : `/${STATE_PATH}`;
  const res = await fetch(`${BASE_URL}${normalized}`, {
    method: 'GET',
    headers: buildHeaders(false),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`GET ${normalized} -> ${res.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text) as GameStateResponse;
}

async function postGameAction(
  hero: string,
  version: number,
  action: Record<string, unknown>,
): Promise<unknown> {
  const payload: GameActionPayload = {
    hero,
    version,
    request: randomUUID(),
    action,
  };

  const normalized = STATE_PATH.startsWith('/') ? STATE_PATH : `/${STATE_PATH}`;
  const res = await fetch(`${BASE_URL}${normalized}`, {
    method: 'POST',
    headers: buildHeaders(true),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  const text = await res.text();
  if (!res.ok) throw new Error(`POST ${normalized} -> ${res.status}: ${text.slice(0, 300)}`);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function collectStrings(value: unknown, bucket: string[], depth = 0): void {
  if (depth > 4 || value === null || value === undefined) return;
  if (typeof value === 'string') {
    bucket.push(value.toLowerCase());
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, bucket, depth + 1);
    return;
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      bucket.push(k.toLowerCase());
      collectStrings(v, bucket, depth + 1);
    }
  }
}

function hasGearReward(job: JobItem): { matched: boolean; reason?: string } {
  const candidates: Array<[string, unknown]> = [
    ['reward', job.reward],
    ['rewards', job.rewards],
    ['loot', job.loot],
    ['drops', job.drops],
    ['gear', job.gear],
    ['item', job.item],
    ['items', job.items],
    ['slots', job.slots],
  ];

  const tokens: string[] = [];
  for (const [key, val] of candidates) {
    if (val === undefined || val === null) continue;
    if (Array.isArray(val) && val.length === 0) continue;
    if (typeof val === 'object' && !Array.isArray(val) && Object.keys(val).length === 0) continue;

    tokens.push(key.toLowerCase());
    collectStrings(val, tokens);

    if (key === 'gear' || key === 'item' || key === 'items' || key === 'loot' || key === 'drops') {
      return { matched: true, reason: `field:${key}` };
    }
  }

  const joined = tokens.join(' ');
  const hit = GEAR_KEYWORDS.find((kw) => joined.includes(kw));
  if (hit) {
    return { matched: true, reason: `keyword:${hit}` };
  }

  return { matched: false };
}

function getJobGoldValue(job: JobItem): number {
  const rec = job as Record<string, unknown>;
  const directGold =
    typeof job.gold === 'number'
      ? job.gold
      : typeof rec.goldReward === 'number'
        ? rec.goldReward
        : 0;

  const xpBonus = typeof job.xp === 'number' ? job.xp * 0.01 : 0;
  return directGold + xpBonus;
}

function pickBestJobSlot(jobs: JobItem[]): { slot: number; reason: string } {
  if (jobs.length === 0) return { slot: -1, reason: 'empty' };

  const scored = jobs.map((job, idx) => {
    const dur = Math.max(1, job.costSeconds ?? job.seconds ?? 60);
    const goldValue = getJobGoldValue(job);
    const goldPerSec = goldValue / dur;
    const durationPenalty = dur >= 120 ? 1.5 : 0;
    const adjustedGold = goldValue - durationPenalty;
    return { idx, job, dur, goldValue, adjustedGold, goldPerSec };
  });

  console.log(
    '[QtGame:Jobs]',
    scored.map((s) => ({
      slot: s.idx,
      title: s.job.title,
      gold: s.job.gold ?? (s.job as Record<string, unknown>).goldReward ?? 0,
      xp: s.job.xp ?? 0,
      sec: s.dur,
      gps: Number(s.goldPerSec.toFixed(3)),
    })),
  );

  let bestGear: (typeof scored)[number] | null = null;
  let bestGearReason = '';

  for (const item of scored) {
    const gearCheck = hasGearReward(item.job);
    if (gearCheck.matched) {
      if (
        !bestGear ||
        item.adjustedGold > bestGear.adjustedGold ||
        (item.adjustedGold === bestGear.adjustedGold && item.goldPerSec > bestGear.goldPerSec)
      ) {
        bestGear = item;
        bestGearReason = gearCheck.reason ?? 'gear';
      }
    }
  }

  if (bestGear) {
    return {
      slot: bestGear.idx,
      reason: `gear-priority (${bestGearReason}, gold=${bestGear.goldValue.toFixed(1)})`,
    };
  }

  const sortedByGold = [...scored].sort((a, b) => a.adjustedGold - b.adjustedGold);
  const minGold = sortedByGold[0].adjustedGold;
  const maxGold = sortedByGold[sortedByGold.length - 1].adjustedGold;
  const spread = maxGold - minGold;

  const tiered = scored.map((item) => {
    let tier: JobTier = 'medium';
    if (spread === 0) {
      tier = 'medium';
    } else {
      const ratio = (item.adjustedGold - minGold) / spread;
      if (ratio < 0.34) tier = 'low';
      else if (ratio >= 0.67) tier = 'high';
      else tier = 'medium';
    }
    return { ...item, tier };
  });

  const midOrHigh = tiered.filter((item) => item.tier !== 'low');
  const pool = midOrHigh.length > 0 ? midOrHigh : tiered;

  pool.sort((a, b) => {
    const tierWeight = (t: JobTier) => (t === 'high' ? 2 : t === 'medium' ? 1 : 0);
    const tierDiff = tierWeight(b.tier) - tierWeight(a.tier);
    if (tierDiff !== 0) return tierDiff;

    if (b.adjustedGold !== a.adjustedGold) return b.adjustedGold - a.adjustedGold;
    return b.goldPerSec - a.goldPerSec;
  });

  const chosen = pool[0];
  return {
    slot: chosen.idx,
    reason: `gold-${chosen.tier} (gold=${chosen.goldValue.toFixed(1)}, gps=${chosen.goldPerSec.toFixed(2)})`,
  };
}

function normalizeEpochMs(ts: number): number {
  return ts < 1e12 ? ts * 1000 : ts;
}

function getTimeLeftSec(state: GameStateResponse): number {
  const rawEnd = state.game?.run?.end;
  if (!rawEnd) return 0;
  const endMs = normalizeEpochMs(rawEnd);
  const nowMs = state.now ? normalizeEpochMs(state.now) : Date.now();
  return Math.max(0, Math.ceil((endMs - nowMs) / 1000));
}

function isRunTrulyDone(state: GameStateResponse, expectedRunId?: number): boolean {
  const run = state.game?.run;
  if (!run || run.id === undefined) return false;
  if (expectedRunId !== undefined && run.id !== expectedRunId) return false;
  if (!run.resolved) return false;
  if (getTimeLeftSec(state) > 0) return false;
  return true;
}

function logState(state: GameStateResponse): void {
  const g = state.game ?? {};
  const w = state.world ?? {};
  const now = state.now ? normalizeEpochMs(state.now) : Date.now();
  const run = g.run;
  const timeLeftSec = getTimeLeftSec(state);
  const jobs = state.jobs ?? [];

  console.log('[QtGame:State]', {
    hero: w.me,
    version: state.version,
    role: g.role,
    level: g.level,
    energy: g.energy !== undefined ? Number(g.energy.toFixed(2)) : undefined,
    gold: g.gold,
    tokens: g.tokens,
    wins: g.wins,
    rank: w.rank,
    unreadReports: w.unreadReports,
    humanDue: state.human?.due ?? false,
    jobsAvailable: jobs.length,
    jobsCounter: g.jobs,
    cupReadyInSec: g.cup?.readyAt
      ? Math.max(0, Math.round((normalizeEpochMs(g.cup.readyAt) - now) / 1000))
      : null,
    run: run
      ? {
          id: run.id,
          job: run.job?.title,
          resolved: Boolean(run.resolved),
          timeLeftSec,
        }
      : null,
  });
}

function canProceedWithHumanFlag(state: GameStateResponse): boolean {
  if (!state.human?.due) return true;
  if (IGNORE_HUMAN_DUE) {
    console.log('[QtGame:Actions] Proceeding despite human.due=true (QTGAME_IGNORE_HUMAN_DUE=true).');
    return true;
  }
  return false;
}

async function pollJobsAfterResolve(initialState: GameStateResponse): Promise<GameStateResponse> {
  let state = initialState;
  const attempts = Math.max(0, JOB_POLL_ATTEMPTS);
  const intervalMs = Math.max(1000, JOB_POLL_INTERVAL_MS);

  for (let i = 1; i <= attempts; i++) {
    if ((state.jobs ?? []).length > 0) return state;
    console.log(
      `[QtGame:JobPoll] Waiting ${intervalMs}ms for new jobs without return (attempt ${i}/${attempts})...`,
    );
    await sleep(intervalMs);
    state = await fetchGameState();
    logState(state);
  }

  return state;
}

async function tryCompleteRun(
  state: GameStateResponse,
  runId: number,
  fallbackVersion: number,
): Promise<number> {
  const hero = state.world?.me;
  const currentVersion = typeof state.version === 'number' ? state.version : fallbackVersion;

  if (!ENABLE_COMPLETE) {
    console.log(`[QtGame:CompleteDisabled] Skipping complete (return) for run id=${runId}.`);
    return currentVersion;
  }

  if (!hero || !isRunTrulyDone(state, runId)) {
    console.log(
      `[QtGame:CompleteBlocked] Run id=${runId} is not truly done (still active or unresolved).`,
    );
    return currentVersion;
  }

  try {
    console.log(`[QtGame:Action] Completing (return) run id=${runId}...`);
    const completeRes = (await postGameAction(hero, currentVersion, {
      type: 'complete',
      id: runId,
    })) as GameStateResponse;

    console.log('[QtGame:CompleteResult]', {
      version: completeRes?.version,
      jobsCount: completeRes?.jobs?.length ?? 0,
      runId: completeRes?.game?.run?.id ?? null,
    });

    return typeof completeRes?.version === 'number' ? completeRes.version : currentVersion + 1;
  } catch (err) {
    console.warn('[QtGame:CompleteSkipped]', err instanceof Error ? err.message : String(err));
    return currentVersion;
  }
}

async function resolveWithRetry(
  hero: string,
  initialVersion: number,
  runId: number,
): Promise<GameStateResponse> {
  let version = initialVersion;
  let lastErr: unknown;

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      console.log(`[QtGame:Action] Resolving run id=${runId} (attempt ${attempt})...`);
      const resolveRes = (await postGameAction(hero, version, {
        type: 'resolve',
        id: runId,
      })) as GameStateResponse;

      console.log('[QtGame:ResolveResult]', {
        version: resolveRes?.version,
        wins: resolveRes?.game?.wins,
        xp: resolveRes?.game?.xp,
        gold: resolveRes?.game?.gold,
      });
      return resolveRes;
    } catch (err) {
      lastErr = err;
      if (attempt < 2) {
        await sleep(3500);
        const fresh = await fetchGameState();
        if (typeof fresh.version === 'number') version = fresh.version;
      }
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

async function handlePostResolveJobs(
  state: GameStateResponse,
  runId: number,
  fallbackVersion: number,
): Promise<GameStateResponse> {
  let current = await pollJobsAfterResolve(state);

  if (isRunTrulyDone(current, runId) && (current.jobs ?? []).length === 0) {
    await tryCompleteRun(current, runId, fallbackVersion);
    current = await fetchGameState();
    logState(current);
  }

  return current;
}

async function main(): Promise<void> {
  if (!COOKIE) {
    throw new Error('Missing QTGAME_COOKIE environment variable.');
  }

  console.log('[QtGame:Config]', {
    enableActions: ENABLE_ACTIONS,
    enableComplete: ENABLE_COMPLETE,
    ignoreHumanDue: IGNORE_HUMAN_DUE,
    maxWaitSec: MAX_WAIT_SEC,
    waitBufferSec: WAIT_BUFFER_SEC,
    waitAfterStart: WAIT_AFTER_START,
    jobPollAttempts: JOB_POLL_ATTEMPTS,
    jobPollIntervalMs: JOB_POLL_INTERVAL_MS,
  });

  let state = await fetchGameState();
  logState(state);

  if (!ENABLE_ACTIONS) {
    console.log('[QtGame:Actions] Disabled (set QTGAME_ENABLE_ACTIONS=true to enable).');
    return;
  }

  if (!canProceedWithHumanFlag(state)) {
    console.log('[QtGame:Actions] Skipped because human.due is true.');
    return;
  }

  let run = state.game?.run;
  let timeLeftSec = getTimeLeftSec(state);

  if (run?.id !== undefined && !run.resolved && timeLeftSec === 0 && run.job?.title) {
    const matchedJob = (state.jobs ?? []).find((j) => j.title === run?.job?.title);
    const jobSec = matchedJob?.costSeconds ?? matchedJob?.seconds ?? 0;
    if (jobSec > 0) timeLeftSec = jobSec;
  }

  if (run?.id !== undefined && !run.resolved && timeLeftSec > 0) {
    const safeBuffer = Math.max(0, WAIT_BUFFER_SEC);
    const totalWaitSec = timeLeftSec + safeBuffer;

    console.log(
      `[QtGame:WaitPlan] phase=pre-resolve runId=${run.id} mission=${timeLeftSec}s buffer=${safeBuffer}s total=${totalWaitSec}s (${formatDuration(totalWaitSec)}) maxWait=${MAX_WAIT_SEC}s`,
    );

    if (totalWaitSec > MAX_WAIT_SEC) {
      console.log(
        `[QtGame:Actions] Run id=${run.id} needs ${formatDuration(totalWaitSec)} (> MAX_WAIT_SEC=${MAX_WAIT_SEC}s). Exiting.`,
      );
      return;
    }

    await sleep(totalWaitSec * 1000);

    state = await fetchGameState();
    logState(state);
    run = state.game?.run;
    timeLeftSec = getTimeLeftSec(state);

    if (run?.id !== undefined && !run.resolved && timeLeftSec > 0) {
      await sleep(Math.min(timeLeftSec + 5, 15) * 1000);
      state = await fetchGameState();
      logState(state);
      run = state.game?.run;
      timeLeftSec = getTimeLeftSec(state);
    }
  }

  if (run?.id !== undefined && !run.resolved && timeLeftSec === 0) {
    if (!state.world?.me || typeof state.version !== 'number') {
      throw new Error('Missing hero or version for resolve.');
    }

    const resolveRes = await resolveWithRetry(state.world.me, state.version, run.id);
    const versionAfterResolve =
      typeof resolveRes?.version === 'number' ? resolveRes.version : state.version + 1;

    state = await fetchGameState();
    logState(state);

    if (!canProceedWithHumanFlag(state)) {
      console.log('[QtGame:Actions] Stopped after resolve because human.due is true.');
      return;
    }

    const afterResolveRun = state.game?.run;
    if (afterResolveRun?.id !== undefined && isRunTrulyDone(state, afterResolveRun.id)) {
      state = await handlePostResolveJobs(state, afterResolveRun.id, versionAfterResolve);
    }
  } else if (
    run?.id !== undefined &&
    isRunTrulyDone(state, run.id) &&
    (state.jobs ?? []).length === 0
  ) {
    state = await handlePostResolveJobs(state, run.id, state.version ?? 0);
  }

  const latestRun = state.game?.run;
  const canStartJob = !latestRun || Boolean(latestRun.resolved);
  if (!canStartJob) {
    console.log('[QtGame:Actions] Active run still in progress.');
    return;
  }

  const jobs = state.jobs ?? [];
  const picked = pickBestJobSlot(jobs);
  const slot = picked.slot;
  const jobSet = typeof state.game?.jobs === 'number' ? state.game.jobs : latestRun?.id;

  if (
    slot >= 0 &&
    typeof jobSet === 'number' &&
    state.world?.me &&
    typeof state.version === 'number'
  ) {
    const pickedJob = jobs[slot];
    console.log(
      `[QtGame:Action] Starting job slot=${slot} set=${jobSet} (${pickedJob?.title ?? 'unknown'}) reason=${picked.reason}...`,
    );
    const startRes = (await postGameAction(state.world.me, state.version, {
      type: 'start',
      slot,
      set: jobSet,
    })) as GameStateResponse;

    console.log('[QtGame:StartResult]', {
      version: startRes?.version,
      runId: startRes?.game?.run?.id,
      resolved: startRes?.game?.run?.resolved,
      wins: startRes?.game?.wins,
    });

    if (!WAIT_AFTER_START) return;

    const startedRun = startRes?.game?.run;
    let missionSec = getTimeLeftSec(startRes);
    if (missionSec === 0) {
      missionSec = pickedJob?.costSeconds ?? pickedJob?.seconds ?? 0;
    }
    if (missionSec <= 0) return;

    const safeBuffer = Math.max(0, WAIT_BUFFER_SEC);
    const totalWaitSec = missionSec + safeBuffer;

    console.log(
      `[QtGame:WaitPlan] phase=post-start runId=${startedRun?.id ?? 'unknown'} mission=${missionSec}s buffer=${safeBuffer}s total=${totalWaitSec}s (${formatDuration(totalWaitSec)}) maxWait=${MAX_WAIT_SEC}s`,
    );

    if (totalWaitSec > MAX_WAIT_SEC) {
      console.log(
        `[QtGame:PostStartWaitSkipped] need=${formatDuration(totalWaitSec)} > MAX_WAIT_SEC=${MAX_WAIT_SEC}s.`,
      );
      return;
    }

    await sleep(totalWaitSec * 1000);

    state = await fetchGameState();
    logState(state);

    const postRun = state.game?.run;
    const postTimeLeft = getTimeLeftSec(state);
    if (
      postRun?.id !== undefined &&
      !postRun.resolved &&
      postTimeLeft === 0 &&
      state.world?.me &&
      typeof state.version === 'number'
    ) {
      const resolveRes = await resolveWithRetry(state.world.me, state.version, postRun.id);
      const versionAfterResolve =
        typeof resolveRes?.version === 'number' ? resolveRes.version : state.version + 1;

      state = await fetchGameState();
      logState(state);

      await handlePostResolveJobs(state, postRun.id, versionAfterResolve);
    } else if (
      postRun?.id !== undefined &&
      isRunTrulyDone(state, postRun.id) &&
      (state.jobs ?? []).length === 0
    ) {
      await handlePostResolveJobs(state, postRun.id, state.version ?? 0);
    }
    return;
  }

  console.log('[QtGame:Actions] No pending actions.');
}

void main().catch((err) => {
  console.error('[QtGame:Error]', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
