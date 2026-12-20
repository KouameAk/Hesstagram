// Limite les essais de mot de passe : 5 échecs par compte et par adresse IP,
// puis blocage de 15 minutes. Les compteurs sont en mémoire (remis à zéro au redémarrage).

const MAX_ESSAIS = 5;
const DUREE_BLOCAGE = 15 * 60 * 1000;

export function limiterConnexion() {
  const compteurs = new Map();   // clé -> { essais, dernier }

  // Le compteur d'une clé ; il repart de zéro 15 minutes après le dernier essai.
  function lire(cle) {
    const c = compteurs.get(cle);
    if (c && Date.now() - c.dernier < DUREE_BLOCAGE) return c;
    return { essais: 0, dernier: 0 };
  }

  return function (req, res, next) {
    const compte = `compte:${String(req.body?.nom ?? '').trim().toLowerCase()}`;
    const ip = `ip:${req.ip}`;

    const bloque = [lire(compte), lire(ip)].find((c) => c.essais >= MAX_ESSAIS);
    if (bloque) {
      const minutes = Math.ceil((bloque.dernier + DUREE_BLOCAGE - Date.now()) / 60000);
      return res.status(429).json({ error: `Trop de tentatives. Réessayez dans ${minutes} minute(s).` });
    }

    // L'essai est compté tout de suite, pour que des envois simultanés ne passent pas tous.
    for (const cle of [compte, ip]) {
      compteurs.set(cle, { essais: lire(cle).essais + 1, dernier: Date.now() });
    }

    // Si ce n'était pas un mauvais mot de passe (401), on retire cet essai.
    res.on('finish', () => {
      if (res.statusCode === 401) return;
      const c = compteurs.get(ip);
      if (c) c.essais -= 1;
      // Connexion réussie : le compte repart de zéro (pas l'adresse IP).
      if (res.statusCode === 200) compteurs.delete(compte);
      else if (compteurs.has(compte)) compteurs.get(compte).essais -= 1;
    });
    next();
  };
}
