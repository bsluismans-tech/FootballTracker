import React, { useEffect, useRef, useState } from 'react';
import { ClipboardEdit, Sparkles, Loader2, Camera, Share2, X } from 'lucide-react';
import type { Game, Player } from '../types';
import { generateMatchReport } from '../utils/aiMatchReport';
import { buildShareText, composeResultImage, shareResult, type ScoreboardInfo } from '../utils/shareResult';

interface Props {
  currentGame: Game;
  players: Player[];
  totalGoals: number;
  totalOpponentGoals: number;
  onUpdateGame: (game: Game) => void;
}

export const MatchReview: React.FC<Props> = ({ currentGame, players, totalGoals, totalOpponentGoals, onUpdateGame }) => {
  const [isGenerating, setIsGenerating] = useState(false);
  // Zolang de tekst onaangeroerd AI-gegenereerd is, tonen we een klein label; zodra de
  // gebruiker zelf iets wijzigt, verdwijnt dat (het is dan hun eigen tekst geworden).
  const [wasAiFilled, setWasAiFilled] = useState(false);
  const [generationFailed, setGenerationFailed] = useState(false);

  // Teamfoto met scorebord: enkel lokaal in het geheugen, niet opgeslagen in Firebase.
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [photo, setPhoto] = useState<File | null>(null);
  const [resultImage, setResultImage] = useState<Blob | null>(null);
  const [resultImageUrl, setResultImageUrl] = useState<string | null>(null);
  const [isComposing, setIsComposing] = useState(false);
  const [shareHint, setShareHint] = useState<string | null>(null);

  const scoreboard: ScoreboardInfo = {
    ourGoals: totalGoals,
    opponentGoals: totalOpponentGoals,
    opponent: currentGame.opponent || 'Tegenstander',
    isAway: !!currentGame.isAway,
    date: currentGame.date,
  };

  // De afbeelding opnieuw opbouwen zodra de foto of de score wijzigt (bv. een doelpunt nog
  // gecorrigeerd via Terug). Vooraf klaarzetten is nodig: iOS staat delen enkel toe rechtstreeks
  // vanuit de klik, zonder tussentijds async werk.
  useEffect(() => {
    if (!photo) { setResultImage(null); return; }
    let cancelled = false;
    setIsComposing(true);
    composeResultImage(photo, scoreboard)
      .then(blob => { if (!cancelled) setResultImage(blob); })
      .catch(err => { console.warn('Uitslagfoto maken mislukt:', err); if (!cancelled) setResultImage(null); })
      .finally(() => { if (!cancelled) setIsComposing(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photo, totalGoals, totalOpponentGoals, currentGame.opponent, currentGame.isAway, currentGame.date]);

  useEffect(() => {
    if (!resultImage) { setResultImageUrl(null); return; }
    const url = URL.createObjectURL(resultImage);
    setResultImageUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [resultImage]);

  const handleShare = async () => {
    setShareHint(null);
    const outcome = await shareResult(buildShareText(scoreboard, currentGame.notes || ''), resultImage);
    if (outcome === 'shared' && resultImage) {
      setShareHint('Tekst staat ook op je klembord — zie je ze niet in WhatsApp, plak ze dan als bijschrift.');
    } else if (outcome === 'whatsapp-link' && resultImage) {
      setShareHint('Delen met foto lukt niet in deze browser: enkel de tekst werd naar WhatsApp gestuurd.');
    }
  };

  const handleGenerate = async () => {
    setIsGenerating(true);
    setGenerationFailed(false);
    try {
      const text = await generateMatchReport(currentGame, players, totalGoals, totalOpponentGoals);
      if (text) {
        onUpdateGame({ ...currentGame, notes: text });
        setWasAiFilled(true);
      } else {
        setGenerationFailed(true);
      }
    } finally {
      setIsGenerating(false);
    }
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-300">
      <div className="relative overflow-hidden rounded-2xl p-6 bg-navy text-white shadow-lg text-center space-y-3">
        <div aria-hidden className="pointer-events-none absolute -top-16 -end-16 w-48 h-48 rounded-full bg-volt/10 blur-2xl" />
        <h3 className="relative font-display text-6xl font-bold leading-none tabular-nums">{totalGoals} - {totalOpponentGoals}</h3>
        <p className="relative text-sm font-medium text-white/60">U10 Kaulille vs {currentGame.opponent || 'Tegenstander'}</p>
        <div className={`relative text-sm font-semibold px-3 py-1 rounded-md inline-block ${totalGoals > totalOpponentGoals ? 'bg-volt text-navy' : totalGoals < totalOpponentGoals ? 'bg-red-500/20 text-red-200' : 'bg-white/10 text-white/80'}`}>{totalGoals > totalOpponentGoals ? 'Gewonnen' : totalGoals < totalOpponentGoals ? 'Verloren' : 'Gelijkspel'}</div>
      </div>

      <div className="bg-white p-4 rounded-2xl shadow-sm ring-1 ring-navy/5">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-base font-semibold flex items-center gap-2 text-navy"><ClipboardEdit size={18} className="text-navy/50" /> Opmerkingen</h3>
          {wasAiFilled && (
            <span className="flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded-md bg-volt-soft text-volt-ink">
              <Sparkles size={12} /> AI-suggestie
            </span>
          )}
        </div>
        <textarea
          className="w-full p-3 border border-navy/10 rounded-lg bg-navy/[0.02] text-gray-700 outline-none focus:ring-2 focus:ring-navy/20 transition-all"
          rows={6}
          placeholder="Matchverslag..."
          value={currentGame.notes || ''}
          onChange={(e) => { setWasAiFilled(false); onUpdateGame({ ...currentGame, notes: e.target.value }); }}
        />
        <button
          onClick={handleGenerate}
          disabled={isGenerating}
          className="mt-3 w-full py-3.5 rounded-lg font-semibold text-sm flex items-center justify-center gap-2 bg-navy text-white disabled:opacity-60 active:scale-95 transition-all"
        >
          {isGenerating ? <Loader2 size={16} className="animate-spin" /> : <Sparkles size={16} className="text-volt" />}
          {isGenerating ? 'Verslag wordt gegenereerd...' : 'Genereer AI-verslag'}
        </button>
        {generationFailed && (
          <p className="mt-2 text-xs font-medium text-red-600 text-center">
            Kon geen AI-verslag genereren. Probeer het straks opnieuw (zie console voor details).
          </p>
        )}
      </div>

      <div className="bg-white p-4 rounded-2xl shadow-sm ring-1 ring-navy/5 space-y-3">
        <h3 className="text-base font-semibold flex items-center gap-2 text-navy"><Share2 size={18} className="text-navy/50" /> Uitslag delen</h3>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => { const f = e.target.files?.[0]; if (f) setPhoto(f); e.target.value = ''; }}
        />
        {photo ? (
          <div className="relative rounded-lg overflow-hidden bg-navy/5 min-h-32 flex items-center justify-center">
            {resultImageUrl && <img src={resultImageUrl} alt="Teamfoto met eindscore" className="w-full h-auto block" />}
            {isComposing && <Loader2 size={24} className="absolute animate-spin text-navy/60" />}
            <button
              onClick={() => setPhoto(null)}
              aria-label="Foto verwijderen"
              className="absolute top-2 end-2 w-8 h-8 rounded-full bg-black/50 text-white flex items-center justify-center"
            >
              <X size={16} />
            </button>
          </div>
        ) : (
          <button
            onClick={() => fileInputRef.current?.click()}
            className="w-full py-6 rounded-lg border-2 border-dashed border-navy/15 text-navy/60 font-semibold text-sm flex flex-col items-center gap-2 active:scale-95 transition-all"
          >
            <Camera size={24} />
            Teamfoto toevoegen (trekken of uit je foto's)
          </button>
        )}
        {photo && (
          <button onClick={() => fileInputRef.current?.click()} className="w-full text-xs font-semibold text-navy/60 underline">
            Andere foto kiezen
          </button>
        )}
        <button
          onClick={handleShare}
          disabled={isComposing}
          className="w-full py-3.5 rounded-lg font-semibold text-sm flex items-center justify-center gap-2 bg-[#25D366] text-white disabled:opacity-60 active:scale-95 transition-all"
        >
          <Share2 size={16} />
          Delen via WhatsApp
        </button>
        {!currentGame.notes?.trim() && (
          <p className="text-xs text-gray-500 text-center">Tip: genereer eerst het verslag, dan gaat dat mee in het bericht.</p>
        )}
        {shareHint && <p className="text-xs text-gray-500 text-center">{shareHint}</p>}
      </div>
    </div>
  );
};
