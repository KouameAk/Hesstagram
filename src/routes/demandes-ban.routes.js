/**
 * demandes-ban.routes.js
 * ------------------------------------------------------------
 *   POST /api/moderation/demandes-ban   un modo demande un ban
 *   GET  /api/admin/demandes-ban        l'admin voit les demandes
 *   POST /api/admin/demandes-ban/:id    l'admin accepte ou refuse
 * ------------------------------------------------------------
 */
import { Router } from 'express';
import * as demandesBan from '../repositories/demandes-ban.repository.js';
import { trouverParId } from '../repositories/comptes.repository.js';
import { suspendre } from '../services/administration.service.js';
import { journaliser, cibleCompte } from '../services/journal.service.js';
import { ErreurMetier, repondreErreur } from '../services/erreurs.js';
import { exigerSession, exigerRoles, blocageDuCompte } from '../middlewares/session.middleware.js';

export function creerRoutesDemandesBan(db) {
  const router = Router();
  const modo = [exigerSession, exigerRoles('modo')];
  const admin = [exigerSession, exigerRoles('admin')];

  router.post('/moderation/demandes-ban', modo, (req, res) => {
    try {
      const raison = String(req.body?.raison ?? '').trim();
      if (!raison) throw new ErreurMetier('La raison est obligatoire.');
      if (raison.length > 500) throw new ErreurMetier('Raison trop longue (500 caractères maximum).');

      const vise = trouverParId(db, Number(req.body?.id_vise));
      if (!vise) throw new ErreurMetier('Utilisateur introuvable.', 404);
      if (vise.id === req.user.id) throw new ErreurMetier('Impossible de demander votre propre ban.');
      if (vise.role === 'admin') throw new ErreurMetier('Un administrateur ne peut pas être banni.', 403);
      if (blocageDuCompte(db, vise)) throw new ErreurMetier('Ce compte est déjà suspendu.');
      if (demandesBan.demandeExisteDeja(db, vise.id)) throw new ErreurMetier('Une demande est déjà en attente pour ce compte.');

      demandesBan.creerDemande(db, vise.id, req.user.id, raison);
      journaliser(db, req, 'demande_ban_creee', { cible: cibleCompte(vise), details: raison });
      res.status(201).json({ ok: true });
    } catch (err) { repondreErreur(res, err); }
  });

  router.get('/admin/demandes-ban', admin, (req, res) => {
    res.json(demandesBan.listerDemandesEnAttente(db));
  });

  router.post('/admin/demandes-ban/:id', admin, (req, res) => {
    try {
      const { decision } = req.body ?? {};
      if (decision !== 'acceptee' && decision !== 'refusee') throw new ErreurMetier('Décision invalide.');

      const demande = demandesBan.trouverDemandeEnAttente(db, Number(req.params.id));
      if (!demande) throw new ErreurMetier('Demande introuvable ou déjà traitée.', 404);

      // Accepter = suspension sans date de fin (le code qui existe déjà).
      if (decision === 'acceptee') {
        suspendre(db, req, demande.id_vise, { raison: demande.raison, jours: null });
      }

      demandesBan.changerStatut(db, demande.id, decision);
      journaliser(db, req, `demande_ban_${decision}`, {
        cible: cibleCompte(trouverParId(db, demande.id_vise)),
        details: demande.raison
      });
      res.json({ ok: true });
    } catch (err) { repondreErreur(res, err); }
  });

  return router;
}
