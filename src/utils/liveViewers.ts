import { useEffect, useState } from 'react';
import { collection, doc, getCountFromServer, serverTimestamp, setDoc } from 'firebase/firestore';
import { db } from '../firebase';

// Unieke toeschouwers per wedstrijd: wie tijdens de match het startscherm opent (al is het maar
// even, om de score te checken), schrijft één keer een document naar
// games/{gameId}/viewers/{viewerId} en blijft de hele wedstrijd meetellen. Het aantal is gewoon
// het aantal documenten, opgevraagd via een count-aggregatie (goedkoop: 1 read per opvraging)
// i.p.v. een real-time listener — zo blijven we ruim binnen het gratis Firestore-quotum.
const REFRESH_MS = 20_000;

// crypto.randomUUID bestaat enkel in een "secure context" (https/localhost), niet bij lokaal
// testen via http://<ip>:5173 op een gsm — daarom een eenvoudige fallback.
const randomId = () =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

// Vaste id per browser, zodat meerdere tabbladen/herladen als één persoon tellen.
const getViewerId = () => {
  const key = 'liveViewerId';
  try {
    const existing = localStorage.getItem(key);
    if (existing) return existing;
    const id = randomId();
    localStorage.setItem(key, id);
    return id;
  } catch {
    return randomId();
  }
};

// countOnly: enkel het aantal toeschouwers opvragen, zonder zelf mee te tellen (voor de trainer
// die de wedstrijd registreert).
export const useLiveViewerCount = (gameId: number | null, { countOnly = false }: { countOnly?: boolean } = {}): number | null => {
  const [count, setCount] = useState<number | null>(null);

  useEffect(() => {
    if (gameId == null) {
      setCount(null);
      return;
    }

    const viewersRef = collection(db, 'games', gameId.toString(), 'viewers');
    const myRef = doc(viewersRef, getViewerId());
    let registered = false;

    const refresh = async () => {
      // Enkel meetellen als de pagina effectief zichtbaar is (niet in een achtergrond-tab).
      if (document.visibilityState !== 'visible') return;
      try {
        if (!countOnly && !registered) {
          // Eén document per persoon: een herhaald bezoek overschrijft hetzelfde document, dus
          // iemand telt maar één keer. (Veldnaam lastSeen behouden van de vroegere versie.)
          await setDoc(myRef, { lastSeen: serverTimestamp() });
          registered = true;
        }
        const snapshot = await getCountFromServer(viewersRef);
        setCount(snapshot.data().count);
      } catch (error) {
        console.error('Fout bij bijhouden toeschouwers:', error);
      }
    };

    const onVisibilityChange = () => { if (document.visibilityState === 'visible') refresh(); };

    refresh();
    const interval = setInterval(refresh, REFRESH_MS);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [gameId, countOnly]);

  return count;
};
