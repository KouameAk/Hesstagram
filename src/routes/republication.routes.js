/**
 * republication.routes.js
 * ------------------------------------------------------------
 * Endpoints des republications, montés sur /api/publications à
 * côté des routes du groupe (photo, video, like, dislike) :
 *
 *   POST   /api/publications/:id/republier   republier sur son fil
 *   DELETE /api/publications/:id/republier   retirer sa republication
 *
 * Réponse : { message, publicationId, republie, reposts }
 * (même principe que like / dislike : l'état et le compteur à jour
 * reviennent dans la réponse, l'interface n'a pas à recharger le fil).
 * ------------------------------------------------------------
 */
import { Router } from 'express';
import * as republicationService from '../services/republication.service.js';
import { repondreErreur } from '../services/erreurs.js';
import { exigerSession } from '../middlewares/session.middleware.js';

export function creerRoutesRepublications(db) {
  const router = Router();

  router.post('/:id(\\d+)/republier', exigerSession, (req, res) => {
    try {
      const idPublication = Number(req.params.id);
      const { cree, republie, reposts } = republicationService.republier(db, req, idPublication);
      res.status(cree ? 201 : 200).json({
        message: cree ? 'Publication republiée' : 'Publication déjà republiée',
        publicationId: idPublication,
        republie,
        reposts
      });
    } catch (err) { repondreErreur(res, err); }
  });

  router.delete('/:id(\\d+)/republier', exigerSession, (req, res) => {
    try {
      const idPublication = Number(req.params.id);
      const { retire, republie, reposts } = republicationService.retirerRepublication(db, req, idPublication);
      res.json({
        message: retire ? 'Republication retirée' : 'La publication n’était pas republiée',
        publicationId: idPublication,
        republie,
        reposts
      });
    } catch (err) { repondreErreur(res, err); }
  });

  return router;
}
