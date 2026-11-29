// Uitslag delen via WhatsApp: een teamfoto met daarop het scorebord, plus het wedstrijdverslag
// als tekst. Alles gebeurt lokaal in de browser (canvas + Web Share API) — de foto wordt nergens
// opgeslagen of geüpload, dus geen extra kosten of opslag in Firebase.

const NAVY = '#04174C';
const VOLT = '#C6F432';
// Lange zijde van de gegenereerde afbeelding. Een iPhone-foto is 4032px breed; dat is veel te
// groot voor WhatsApp (dat zelf toch comprimeert) en kan op oudere toestellen het canvas-
// geheugen overschrijden.
const MAX_EDGE = 1600;

export interface ScoreboardInfo {
  ourGoals: number;
  opponentGoals: number;
  opponent: string;
  isAway: boolean;
  date: string; // ISO of 'YYYY-MM-DD'
}

const loadImage = (src: string): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Kon afbeelding niet laden: ${src}`));
    img.src = src;
  });

const roundRect = (ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) => {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
};

// Verkleint de tekst tot hij binnen maxWidth past (lange ploegnamen van tegenstanders).
const fitFont = (ctx: CanvasRenderingContext2D, text: string, weight: string, size: number, maxWidth: number, family: string) => {
  let s = size;
  ctx.font = `${weight} ${s}px ${family}`;
  while (s > 10 && ctx.measureText(text).width > maxWidth) {
    s -= 2;
    ctx.font = `${weight} ${s}px ${family}`;
  }
  return s;
};

// Tekent de foto met onderaan een scorebord-band (thuisploeg links, zoals in het echt).
// Browsers passen de EXIF-oriëntatie van de foto automatisch toe bij het tekenen van een <img>,
// dus een rechtop getrokken iPhone-foto komt niet gedraaid op het canvas.
export const composeResultImage = async (photo: File, info: ScoreboardInfo): Promise<Blob> => {
  const photoUrl = URL.createObjectURL(photo);
  try {
    const img = await loadImage(photoUrl);
    const scale = Math.min(1, MAX_EDGE / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.round(img.naturalWidth * scale);
    const h = Math.round(img.naturalHeight * scale);

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas niet beschikbaar');
    ctx.drawImage(img, 0, 0, w, h);

    // Barlow Condensed is al via de app geladen; wachten tot het font klaar is, anders tekent
    // het canvas met een fallback-font.
    const display = '"Barlow Condensed", "Inter", system-ui, sans-serif';
    const sans = '"Inter", system-ui, sans-serif';
    try { await document.fonts?.ready; } catch { /* geen probleem, fallback-font */ }

    const unit = Math.min(w, h) / 100; // schaal alles relatief aan de kortste zijde
    const pad = unit * 4;
    const bandH = unit * 26;
    const bandW = w - pad * 2;
    const bandX = pad;
    const bandY = h - bandH - pad;

    // Zachte verloop onderaan zodat de band ook op een drukke foto leesbaar blijft.
    const grad = ctx.createLinearGradient(0, h - bandH * 2.2, 0, h);
    grad.addColorStop(0, 'rgba(4,23,76,0)');
    grad.addColorStop(1, 'rgba(4,23,76,0.65)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, h - bandH * 2.2, w, bandH * 2.2);

    ctx.fillStyle = 'rgba(4,23,76,0.92)';
    roundRect(ctx, bandX, bandY, bandW, bandH, unit * 2);
    ctx.fill();

    // Volt-accentlijn bovenaan de band.
    ctx.fillStyle = VOLT;
    roundRect(ctx, bandX, bandY, bandW, unit * 0.9, unit * 0.45);
    ctx.fill();

    const home = info.isAway ? info.opponent : 'Kaulille';
    const away = info.isAway ? 'Kaulille' : info.opponent;
    const homeScore = info.isAway ? info.opponentGoals : info.ourGoals;
    const awayScore = info.isAway ? info.ourGoals : info.opponentGoals;

    const centerX = w / 2;
    const scoreY = bandY + bandH * 0.56;

    // Score in het midden, in een volt-blok.
    const scoreText = `${homeScore} - ${awayScore}`;
    const scoreSize = unit * 13;
    ctx.font = `700 ${scoreSize}px ${display}`;
    const scoreW = ctx.measureText(scoreText).width + unit * 6;
    const scoreH = scoreSize * 1.05;
    ctx.fillStyle = VOLT;
    roundRect(ctx, centerX - scoreW / 2, scoreY - scoreH / 2, scoreW, scoreH, unit * 1.5);
    ctx.fill();
    ctx.fillStyle = NAVY;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(scoreText, centerX, scoreY + scoreSize * 0.04);

    // Ploegnamen links en rechts van de score.
    const nameMaxW = (bandW - scoreW) / 2 - unit * 5;
    const nameSize = unit * 6.5;
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center';
    fitFont(ctx, home.toUpperCase(), '700', nameSize, nameMaxW, display);
    ctx.fillText(home.toUpperCase(), bandX + (bandW - scoreW) / 4 + unit, scoreY);
    fitFont(ctx, away.toUpperCase(), '700', nameSize, nameMaxW, display);
    ctx.fillText(away.toUpperCase(), bandX + bandW - (bandW - scoreW) / 4 - unit, scoreY);

    // Klein label met ploeg + datum onder de score.
    const dateLabel = new Date(info.date).toLocaleDateString('nl-BE', { day: 'numeric', month: 'long', year: 'numeric' });
    ctx.font = `600 ${unit * 2.8}px ${sans}`;
    ctx.fillStyle = 'rgba(255,255,255,0.7)';
    ctx.fillText(`U10 KAULILLE · ${dateLabel.toUpperCase()}`, centerX, bandY + bandH - unit * 3.2);

    // Clublogo linksboven op de band (optioneel: als het niet laadt, gewoon zonder).
    try {
      const logo = await loadImage('/clublogo.png');
      const logoH = unit * 12;
      const logoW = (logo.naturalWidth / logo.naturalHeight) * logoH;
      ctx.drawImage(logo, bandX + unit * 2, bandY - logoH * 0.55, logoW, logoH);
    } catch { /* logo is een extraatje */ }

    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(b => (b ? resolve(b) : reject(new Error('Kon afbeelding niet maken'))), 'image/jpeg', 0.88)
    );
  } finally {
    URL.revokeObjectURL(photoUrl);
  }
};

export const buildShareText = (info: ScoreboardInfo, report: string): string => {
  const home = info.isAway ? info.opponent : 'Kaulille';
  const away = info.isAway ? 'Kaulille' : info.opponent;
  const homeScore = info.isAway ? info.opponentGoals : info.ourGoals;
  const awayScore = info.isAway ? info.ourGoals : info.opponentGoals;
  const header = `⚽ *${home} ${homeScore} - ${awayScore} ${away}*`;
  return report.trim() ? `${header}\n\n${report.trim()}` : header;
};

export type ShareOutcome = 'shared' | 'cancelled' | 'whatsapp-link';

// Deelt via het systeem-deelmenu (daar staat WhatsApp in). Moet rechtstreeks vanuit een klik
// aangeroepen worden, en de afbeelding moet dus vooraf al klaarstaan (iOS weigert anders).
// WhatsApp op iOS laat de tekst soms vallen als er ook een foto meegestuurd wordt — daarom
// zetten we de tekst ook op het klembord, zodat je ze als bijschrift kan plakken.
export const shareResult = async (text: string, image: Blob | null): Promise<ShareOutcome> => {
  navigator.clipboard?.writeText(text).catch(() => { /* klembord is enkel een vangnet */ });

  const files = image ? [new File([image], 'uitslag-kaulille.jpg', { type: 'image/jpeg' })] : [];
  const data: ShareData = files.length ? { files, text } : { text };

  if (navigator.share && (!files.length || navigator.canShare?.(data))) {
    try {
      await navigator.share(data);
      return 'shared';
    } catch (err) {
      if ((err as Error).name === 'AbortError') return 'cancelled';
      // Anders: val terug op de WhatsApp-link hieronder.
    }
  }

  // Desktop / browsers zonder Web Share: WhatsApp openen met enkel de tekst.
  window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank');
  return 'whatsapp-link';
};
