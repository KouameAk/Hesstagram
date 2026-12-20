/**
 * amis.routes.js
 * ------------------------------------------------------------
 *   GET    /api/amis               mes amis et mes demandes
 *   POST   /api/amis               envoyer une demande ({ id } ou { nom })
 *   POST   /api/amis/:id/accepter  accepter la demande du compte :id
 *   DELETE /api/amis/:id           refuser, annuler ou retirer
 * ------------------------------------------------------------
 */
import { Router } from 'express';
import * as amis from '../repositories/ami.repository.js';
import { trouverParId } from '../repositories/comptes.repository.js';
import { trouverParNom } from '../repositories/utilisateur.repository.js';
import { ErreurMetier, repondreErreur } from '../services/erreurs.js';
import { exigerSession } from '../middlewares/session.middleware.js';

export function creerRoutesAmis(db) {
  const router = Router();

  router.get('/amis', exigerSession, (req, res) => {
    res.json({
      amis: amis.listerAmis(db, req.user.id),
      recues: amis.listerDemandesRecues(db, req.user.id),
      envoyees: amis.listerDemandesEnvoyees(db, req.user.id)
    });
  });

  router.post('/amis', exigerSession, (req, res) => {
    try {
      const nom = String(req.body?.nom ?? '').trim();
      const autre = nom ? trouverParNom(db, nom) : trouverParId(db, Number(req.body?.id));
      if (!autre) throw new ErreurMetier('Utilisateur introuvable.', 404);
      if (autre.id === req.user.id) throw new ErreurMetier('Impossible de s’ajouter soi-même.');

      const relation = amis.trouverRelation(db, req.user.id, autre.id);
      if (relation?.statut === 'accepte') throw new ErreurMetier('Vous êtes déjà amis.');
      if (relation?.id_utilisateur1 === req.user.id) throw new ErreurMetier('Demande déjà envoyée.');
      if (relation) throw new ErreurMetier('Cette personne vous a déjà envoyé une demande : acceptez-la dans la page Amis.');

      amis.creerDemande(db, req.user.id, autre.id);
      res.status(201).json({ ok: true, nom: autre.nom });
    } catch (err) { repondreErreur(res, err); }
  });

  router.post('/amis/:id/accepter', exigerSession, (req, res) => {
    try {
      if (!amis.accepterDemande(db, Number(req.params.id), req.user.id)) {
        throw new ErreurMetier('Aucune demande en attente.', 404);
      }
      res.json({ ok: true });
    } catch (err) { repondreErreur(res, err); }
  });

  router.delete('/amis/:id', exigerSession, (req, res) => {
    try {
      if (!amis.supprimerRelation(db, req.user.id, Number(req.params.id))) {
        throw new ErreurMetier('Aucune relation avec ce compte.', 404);
      }
      res.json({ ok: true });
    } catch (err) { repondreErreur(res, err); }
  });

  return router;
}
