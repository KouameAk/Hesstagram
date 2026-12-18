/**
 * groupes.routes.js
 * ------------------------------------------------------------
 *   GET  /api/groupes               mes groupes
 *   POST /api/groupes               créer un groupe
 *   GET  /api/groupes/:id           membres + ma clé de groupe (chiffrée)
 *   GET  /api/groupes/:id/messages  messages chiffrés (?apres=id)
 *
 * L'envoi passe par le WebSocket existant ({ type: 'message-groupe' }).
 * Le serveur ne voit jamais la clé du groupe en clair.
 * ------------------------------------------------------------
 */
import { Router } from 'express';
import * as groupes from '../repositories/groupes.repository.js';
import { creerGroupe, enregistrerCleGroupe, obtenirCleGroupe, obtenirClePublique } from '../repositories/messagerie.repository.js';
import { ErreurMetier, repondreErreur } from '../services/erreurs.js';
import { exigerSession } from '../middlewares/session.middleware.js';

const MEMBRES_MIN = 3;
const MEMBRES_MAX = 50;

export function creerRoutesGroupes(db) {
  const router = Router();

  router.get('/groupes', exigerSession, (req, res) => {
    res.json(groupes.listerGroupes(db, req.user.id));
  });

  // Corps : { nom, cles: [{ id, iv, ciphertext, authTag }] }
  // Une entrée par membre (moi compris) : la clé du groupe chiffrée pour lui.
  router.post('/groupes', exigerSession, (req, res) => {
    try {
      const nom = String(req.body?.nom ?? '').trim();
      const cles = Array.isArray(req.body?.cles) ? req.body.cles : [];
      const ids = [...new Set(cles.map((c) => Number(c?.id)))];

      if (!nom || nom.length > 50) throw new ErreurMetier('Nom du groupe obligatoire (50 caractères maximum).');
      if (ids.length !== cles.length) throw new ErreurMetier('Un membre est présent deux fois.');
      if (ids.length < MEMBRES_MIN || ids.length > MEMBRES_MAX) {
        throw new ErreurMetier(`Un groupe contient de ${MEMBRES_MIN} à ${MEMBRES_MAX} membres, vous compris.`);
      }
      if (!ids.includes(req.user.id)) throw new ErreurMetier('Vous devez faire partie du groupe.');
      for (const cle of cles) {
        if (!cle.iv || !cle.ciphertext) throw new ErreurMetier('Clé de groupe invalide.');
        if (!obtenirClePublique(db, Number(cle.id))) throw new ErreurMetier('Un des membres n’a pas activé la messagerie.');
      }

      db.exec('BEGIN');
      try {
        const id = creerGroupe(db, nom, req.user.id, ids);
        for (const cle of cles) {
          enregistrerCleGroupe(db, id, Number(cle.id), {
            iv: String(cle.iv), ciphertext: String(cle.ciphertext), authTag: String(cle.authTag ?? '')
          });
        }
        groupes.enregistrerCleCreateur(db, id, obtenirClePublique(db, req.user.id));
        db.exec('COMMIT');
        res.status(201).json({ id });
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    } catch (err) { repondreErreur(res, err); }
  });

  router.get('/groupes/:id', exigerSession, (req, res) => {
    const groupe = groupes.trouverGroupe(db, Number(req.params.id), req.user.id);
    if (!groupe) return res.status(404).json({ error: 'Groupe introuvable.' });
    res.json({
      ...groupe,
      membres: groupes.listerMembres(db, groupe.id),
      cle: obtenirCleGroupe(db, groupe.id, req.user.id),
      clePubliqueCreateur: groupes.lireCleCreateur(db, groupe.id, req.user.id)
    });
  });

  router.get('/groupes/:id/messages', exigerSession, (req, res) => {
    const groupe = groupes.trouverGroupe(db, Number(req.params.id), req.user.id);
    if (!groupe) return res.status(404).json({ error: 'Groupe introuvable.' });
    const messages = groupes.listerMessages(db, groupe.id, Number(req.query.apres) || 0);
    // Les messages affichés sont considérés comme lus.
    if (messages.length) groupes.marquerLus(db, groupe.id, req.user.id, messages.at(-1).id);
    res.json(messages);
  });

  return router;
}
