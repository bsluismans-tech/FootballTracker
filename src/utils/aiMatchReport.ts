import type { Game, GoalType, Player } from '../types';

type TimelineEvent = { quarter: number; minute?: number; ours: boolean; scorer?: string | null; assist?: string | null; ownGoal?: boolean; goalType?: GoalType };

// Doelpunttypes die het vermelden waard zijn in een verslag (een "gewone" aanval niet).
const NOTABLE_GOAL_TYPES: Partial<Record<GoalType, string>> = {
  penalty: 'penalty',
  vrije_trap: 'vrije trap',
  kopbal: 'kopbal',
  hoekschop: 'uit een hoekschop',
};

// Alle doelpunten (voor en tegen) in chronologische volgorde. Binnen een kwart sorteren we op
// minuut; ontbreekt de minuut, dan is de volgorde binnen dat kwart onzeker (minuteKnown=false).
const buildTimeline = (game: Game, getName: (id: number | null | undefined) => string | null) => {
  const perQuarter = game.quarters.map((q, qi) => {
    const events: TimelineEvent[] = [
      ...q.goalEvents.map(e => ({
        quarter: qi + 1, minute: e.minute, ours: true,
        scorer: getName(e.scorerId), assist: getName(e.assistId), ownGoal: e.goalType === 'owngoal', goalType: e.goalType,
      })),
      ...q.opponentGoalEvents.map(e => ({ quarter: qi + 1, minute: e.minute, ours: false })),
    ];
    const minuteKnown = events.every(e => e.minute != null);
    if (minuteKnown) events.sort((a, b) => (a.minute as number) - (b.minute as number));
    return { events, minuteKnown };
  });
  return perQuarter;
};

// Leidt het "verhaal" van de wedstrijd zelf af uit de stand, zodat het model geen verloop
// hoeft te raden (en dus ook niet kan verzinnen).
const describeStoryline = (perQuarter: ReturnType<typeof buildTimeline>, ourGoals: number, opponentGoals: number): string[] => {
  const facts: string[] = [];
  let ours = 0, theirs = 0;
  let minDiff = 0, maxDiff = 0;
  let firstGoalOurs: boolean | null = null;
  // Kwart waarin de stand voor het laatst van "teken" wisselde (voor/gelijk/achter).
  let lastLeadChangeQuarter = 0;
  const diffAfterQuarter: number[] = [];

  perQuarter.forEach(({ events, minuteKnown }, qi) => {
    events.forEach(e => {
      if (firstGoalOurs === null) firstGoalOurs = e.ours;
      const before = ours - theirs;
      if (e.ours) ours++; else theirs++;
      const after = ours - theirs;
      // Enkel tussentijdse standen meetellen als de volgorde binnen het kwart gekend is.
      if (minuteKnown) {
        minDiff = Math.min(minDiff, after);
        maxDiff = Math.max(maxDiff, after);
      }
      if (Math.sign(before) !== Math.sign(after)) lastLeadChangeQuarter = qi + 1;
    });
    const d = ours - theirs;
    minDiff = Math.min(minDiff, d);
    maxDiff = Math.max(maxDiff, d);
    diffAfterQuarter.push(d);
  });

  const final = ourGoals - opponentGoals;
  if (ourGoals + opponentGoals === 0) facts.push('Er werd niet gescoord: een doelpuntloos gelijkspel.');
  if (firstGoalOurs === false) facts.push('De tegenstander scoorde als eerste.');
  if (firstGoalOurs === true) facts.push('Wij openden de score.');

  if (minDiff < 0 && final > 0) facts.push(`Wij keken tot ${-minDiff} doelpunt(en) achterstand aan, maar knokten terug en wonnen nog: een echte remonte.`);
  else if (minDiff < 0 && final === 0) facts.push(`Wij stonden tot ${-minDiff} doelpunt(en) achter, maar knokten terug tot een gelijkspel.`);
  else if (maxDiff > 0 && final < 0) facts.push(`Wij stonden tot ${maxDiff} doelpunt(en) voor, maar de tegenstander draaide de wedstrijd nog om.`);
  else if (maxDiff > 0 && final === 0) facts.push(`Wij stonden tot ${maxDiff} doelpunt(en) voor, maar moesten de tegenstander toch nog laten terugkomen tot gelijk.`);
  else if (final > 0 && minDiff >= 0 && diffAfterQuarter.every(d => d > 0)) facts.push('Wij stonden na elk kwart voor: een wedstrijd die we van begin tot einde in handen hadden.');
  else if (final < 0 && maxDiff <= 0 && diffAfterQuarter.every(d => d < 0)) facts.push('Wij liepen de hele wedstrijd achter de feiten aan; de tegenstander was deze keer sterker.');

  if (final >= 4) facts.push('Een ruime overwinning.');
  if (final <= -4) facts.push('Een zware nederlaag, maar het team bleef proberen.');
  if (Math.abs(final) === 1 && lastLeadChangeQuarter === 4) {
    facts.push('De beslissing viel pas in het laatste kwart.');
  }
  if (final === 0 && lastLeadChangeQuarter === 4) {
    facts.push('De gelijkmaker viel pas in het laatste kwart.');
  }
  return facts;
};

const buildPrompt = (game: Game, players: Player[], ourGoals: number, opponentGoals: number): string => {
  const getName = (id: number | null | undefined) =>
    id != null ? players.find(p => p.id === id)?.name || null : null;

  const goalsByPlayer: Record<string, number> = {};
  const assistsByPlayer: Record<string, number> = {};
  const tacklesByPlayer: Record<string, number> = {};
  const savesByPlayer: Record<string, number> = {};
  game.quarters.forEach(q => {
    q.goalEvents.forEach(e => {
      const scorer = getName(e.scorerId);
      if (scorer) goalsByPlayer[scorer] = (goalsByPlayer[scorer] || 0) + 1;
      const assist = getName(e.assistId);
      if (assist) assistsByPlayer[assist] = (assistsByPlayer[assist] || 0) + 1;
    });
    (q.tackleEvents || []).forEach(e => {
      const name = getName(e.playerId);
      if (name) tacklesByPlayer[name] = (tacklesByPlayer[name] || 0) + 1;
    });
    (q.saveEvents || []).forEach(e => {
      const name = getName(e.playerId);
      if (name) savesByPlayer[name] = (savesByPlayer[name] || 0) + 1;
    });
  });

  const perQuarter = buildTimeline(game, getName);
  const storyline = describeStoryline(perQuarter, ourGoals, opponentGoals);

  // Enkel uitschieters worden meegegeven als "mag je vermelden" — gewone statistieken laten we
  // weg, zodat het verslag een verhaal wordt en geen opsomming.
  const highlights: string[] = [];
  const sum = (counts: Record<string, number>) => Object.values(counts).reduce((a, b) => a + b, 0);

  // Aanvallend
  Object.entries(goalsByPlayer).forEach(([name, n]) => {
    if (n >= 3) highlights.push(`${name} scoorde een hattrick (${n} doelpunten).`);
    else if (n === 2) highlights.push(`${name} scoorde twee keer.`);
  });
  Object.entries(assistsByPlayer).forEach(([name, n]) => {
    if (n >= 2) highlights.push(`${name} gaf ${n} assists.`);
  });
  Object.keys(goalsByPlayer).forEach(name => {
    if (goalsByPlayer[name] === 1 && assistsByPlayer[name] === 1) highlights.push(`${name} scoorde én gaf een assist.`);
  });
  const scorerCount = Object.keys(goalsByPlayer).length;
  if (scorerCount >= 4) highlights.push(`Maar liefst ${scorerCount} verschillende doelpuntenmakers: een echte teamprestatie.`);
  perQuarter.forEach(({ events }) => events.forEach(e => {
    const label = e.ours && e.goalType ? NOTABLE_GOAL_TYPES[e.goalType] : undefined;
    if (label && e.scorer) highlights.push(`${e.scorer} scoorde met een ${label}.`.replace('met een uit', 'uit'));
  }));

  // Verdedigend
  const keeperNames = Array.from(
    new Set(game.quarters.map(q => (q.lineup?.keeper != null ? getName(q.lineup.keeper) : null)).filter((n): n is string => !!n))
  );
  if (opponentGoals === 0) {
    highlights.push(
      keeperNames.length === 1 ? `Clean sheet: keeper ${keeperNames[0]} en de verdediging hielden de nul.`
      : keeperNames.length > 1 ? `Clean sheet: de keepers ${keeperNames.join(' en ')} en de verdediging hielden samen de nul.`
      : 'Clean sheet: we kregen geen enkel tegendoelpunt.'
    );
  } else {
    const cleanQuarters = perQuarter.filter(({ events }) => !events.some(e => !e.ours)).length;
    const lastConcededQuarter = Math.max(...perQuarter.map(({ events }, qi) => (events.some(e => !e.ours) ? qi + 1 : 0)));
    if (lastConcededQuarter <= 2) highlights.push(`Na kwart ${lastConcededQuarter} kreeg de tegenstander geen enkel doelpunt meer: de verdediging sloot de deur.`);
    else if (cleanQuarters >= 3) highlights.push(`In ${cleanQuarters} van de 4 kwarten kregen we geen tegendoelpunt.`);
  }
  Object.entries(savesByPlayer).forEach(([name, n]) => {
    if (n >= 4) highlights.push(`Keeper ${name} pakte ${n} reddingen.`);
  });
  const totalSaves = sum(savesByPlayer);
  if (keeperNames.length > 1 && totalSaves >= 5 && !Object.values(savesByPlayer).some(n => n >= 4)) {
    highlights.push(`Onze keepers pakten samen ${totalSaves} reddingen.`);
  }
  Object.entries(tacklesByPlayer).forEach(([name, n]) => {
    if (n >= 3) highlights.push(`${name} won ${n} duels/tackles: een muur achteraan.`);
  });
  const totalTackles = sum(tacklesByPlayer);
  if (totalTackles >= 8) highlights.push(`Als team wonnen we ${totalTackles} duels/tackles: veel verdedigend werk.`);

  // Chronologisch verloop met de tussenstand na elk doelpunt (onze goals-tegendoelpunten).
  let o = 0, t = 0;
  const timelineLines: string[] = [];
  perQuarter.forEach(({ events, minuteKnown }, qi) => {
    if (!events.length) { timelineLines.push(`- Kwart ${qi + 1}: geen doelpunten.`); return; }
    if (!minuteKnown) {
      events.forEach(e => (e.ours ? o++ : t++));
      const ourNames = events.filter(e => e.ours).map(e => (e.ownGoal ? 'eigen doelpunt tegenstander' : e.scorer || 'onbekend'));
      const theirCount = events.filter(e => !e.ours).length;
      timelineLines.push(
        `- Kwart ${qi + 1} (volgorde binnen het kwart onbekend): ` +
        [ourNames.length ? `onze doelpunten: ${ourNames.join(', ')}` : '', theirCount ? `${theirCount} tegendoelpunt(en)` : ''].filter(Boolean).join('; ') +
        `. Stand na kwart ${qi + 1}: ${o}-${t}.`
      );
      return;
    }
    events.forEach(e => {
      if (e.ours) o++; else t++;
      const what = e.ours
        ? e.ownGoal ? 'eigen doelpunt van de tegenstander' : `doelpunt ${e.scorer || 'onbekend'}${e.goalType && NOTABLE_GOAL_TYPES[e.goalType] ? ` (${NOTABLE_GOAL_TYPES[e.goalType]})` : ''}${e.assist ? ` (assist ${e.assist})` : ''}`
        : 'tegendoelpunt';
      timelineLines.push(`- Kwart ${qi + 1}, minuut ${e.minute}: ${what} → ${o}-${t}`);
    });
  });

  const matchup = game.isAway
    ? `${game.opponent || 'de tegenstander'} - Kaulille`
    : `Kaulille - ${game.opponent || 'de tegenstander'}`;
  const score = game.isAway ? `${opponentGoals}-${ourGoals}` : `${ourGoals}-${opponentGoals}`;
  const resultWord = ourGoals > opponentGoals ? 'gewonnen' : ourGoals < opponentGoals ? 'verloren' : 'gelijkgespeeld';

  return [
    'Je bent de enthousiaste ploegverslaggever van het jeugdvoetbalteam U10 Kaulille (kinderen van 9-10 jaar). Schrijf een kort wedstrijdverslag in Vlaams (Belgisch-Nederlands) taalgebruik, voor de WhatsApp-groep van de ouders in Kaulille (Limburg, België).',
    '',
    `Wedstrijd: ${matchup}, eindstand ${score} (wij hebben ${resultWord}). Een wedstrijd bestaat uit 4 kwarten.`,
    '',
    'Het verhaal van de wedstrijd (dit klopt, bouw je verslag hierrond):',
    ...(storyline.length ? storyline.map(f => `- ${f}`) : ['- Geen bijzonder verloop.']),
    '',
    'Chronologisch verloop (stand = onze doelpunten-tegendoelpunten):',
    ...timelineLines,
    '',
    highlights.length ? 'Uitschieters (verwerk de opvallendste in het verhaal; je hoeft ze niet allemaal te noemen):' : 'Er zijn geen individuele uitschieters; focus op het team.',
    ...highlights.map(h => `- ${h}`),
    '',
    'Schrijfstijl:',
    '- Vertel het als een verhaal met spanning: hoe begon de wedstrijd, moesten we terugknokken of hadden we het in handen, hoe liep het af. Gebruik het verloop hierboven als ruggengraat.',
    '- Som NIET op wie allemaal scoorde, assists gaf of tackles deed. Noem spelers enkel bij de uitschieters of op een sleutelmoment (bv. de gelijkmaker of winnende goal).',
    '- Warm, positief en sportief, ook bij verlies (dan: inzet, wat we leren, kop op). Nooit negatief over individuele kinderen of over de tegenstander.',
    '- Taal: verzorgd Belgisch-Nederlands, zoals een Vlaamse krant of clubwebsite het schrijft. Geen spreektaal, geen streektaal, geen Vlaamse dialectwoorden of populaire uitdrukkingen (dus niet "gasten", "mannen", "straf", "plezante", "een dikke merci"). Vermijd ook typisch Nederlands-Nederlandse woorden zoals "gaaf", "lekker", "hartstikke", "elftal", "knallen", "keihard", "toppers", "gefeliciteerd" of "jongens en meiden". Woorden als "match", "ploeg", "doelman" en "proficiat" zijn wel goed. Spreek over "de ploeg" of "onze spelers". Let op: het is "het kwart" (het eerste kwart, in het laatste kwart), nooit "de kwart".',
    '- Wij-vorm. Gewoon lopende tekst in 1 of 2 korte alinea\'s, maximaal 130 woorden. Geen titel, geen aanhef, geen hashtags. Hoogstens 1 of 2 passende emoji.',
    '',
    'Belangrijk: verzin niets. Gebruik uitsluitend de namen, minuten, standen en feiten hierboven. Geen extra spelers, doelpunten, reddingen, weersomstandigheden, publiek of details over de tegenstander. Koppel een speler enkel aan een moment als dat zo in het chronologisch verloop staat.',
  ].join('\n');
};

// Praat met onze eigen Cloudflare Worker (map "worker/" in dit project), die op zijn beurt
// Cloudflare Workers AI aanroept. Geen API-key in de app nodig — de Worker regelt dat zelf,
// gratis, zonder externe account. Zie worker/src/index.ts.
const AI_WORKER_URL = import.meta.env.VITE_AI_WORKER_URL || 'https://kaulille-ai-verslag-poc.footballtrackerpoc.workers.dev';

const REQUEST_TIMEOUT_MS = 20000;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const callWorker = async (prompt: string, maxTokens?: number): Promise<string> => {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(AI_WORKER_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({ prompt, max_tokens: maxTokens }),
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') {
      throw Object.assign(new Error('Aanroep duurde te lang'), { timedOut: true });
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }

  if (!response.ok) {
    const errorText = await response.text();
    throw Object.assign(new Error(`Worker gaf status ${response.status}: ${errorText}`), { status: response.status });
  }

  const data = await response.json();
  const text = data?.text;
  if (typeof text !== 'string' || !text.trim()) {
    throw new Error(`Worker gaf geen tekst terug: ${JSON.stringify(data)}`);
  }
  return text.trim();
};

// Stuurt een prompt naar onze AI-Worker, met één nieuwe poging bij een time-out of serverfout.
// Geeft null terug bij een blijvend mislukte aanroep, zodat de UI zelf een fallback kan tonen.
export const askAi = async (prompt: string, logLabel: string, maxTokens?: number): Promise<string | null> => {
  const maxAttempts = 2;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await callWorker(prompt, maxTokens);
    } catch (err) {
      const status = (err as { status?: number }).status;
      const timedOut = (err as { timedOut?: boolean }).timedOut;
      const isRetryable = timedOut || (typeof status === 'number' && status >= 500);

      if (isRetryable && attempt < maxAttempts) {
        console.warn(`${logLabel}: poging ${attempt} mislukt, nieuwe poging...`, err);
        await sleep(1500);
        continue;
      }
      console.warn(`${logLabel} mislukt:`, err);
      return null;
    }
  }
  return null;
};

// Genereert een wedstrijdverslag via onze eigen AI-Worker. Geeft null terug bij een
// blijvend mislukte aanroep, zodat de UI dan gewoon terugvalt op de standaard-placeholder.
export const generateMatchReport = async (
  game: Game,
  players: Player[],
  ourGoals: number,
  opponentGoals: number
): Promise<string | null> => askAi(buildPrompt(game, players, ourGoals, opponentGoals), 'AI-verslag genereren', 600);
