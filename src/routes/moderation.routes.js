import { Router } from 'express';
import { listerUtilisateursSignales, bannirUtilisateur, debannirUtilisateur } from '../repositories/moderation.repository.js';
import { verifierToken, estAdmin, estAdminOuModo } from '../middlewares/auth.middleware.js';

// Modo et admin voient les signalements. Seul l'admin bannit directement,
// le modo passe par une demande de ban (demandes-ban.routes.js).
export function creerRoutesModeration(db) {
  const router = Router();

  router.get('/moderation/signalements', verifierToken, estAdminOuModo, (req, res) => {
    res.json(listerUtilisateursSignales(db));
  });

  router.post('/moderation/utilisateurs/:id/banni', verifierToken, estAdmin, (req, res) => {
    const id = Number(req.params.id);
    if (req.body.banni) {
      bannirUtilisateur(db, id);
    } else {
      debannirUtilisateur(db, id);
    }
    res.json({ id, banni: Boolean(req.body.banni) });
  });

  return router;
}
