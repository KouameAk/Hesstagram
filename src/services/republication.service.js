/**
 * republication.service.js
 * ------------------------------------------------------------
 * Logique métier des republications : republier la publication
 * d'un autre compte, ou retirer sa republication. Chaque
 * changement laisse une trace au journal.
 * ------------------------------------------------------------
 */
import * as filRepository from '../repositories/fil.repository.js';
import * as republicationRepository from '../repositories/republication.repository.js';
import { ErreurMetier } from './erreurs.js';
import { journaliser, extrait, ciblePublication } from './journal.service.js';

function trouverPublication(db, idPublication) {
  const publication = filRepository.trouverPublicationAvecAuteur(db, idPublication);
  if (!publication) throw new ErreurMetier('Publication introuvable.', 404);
  return publication;
}

/**
 * Republie une publication sur le fil du compte connecté.
 * Un compte ne republie pas sa propre publication (elle est déjà sur son fil).
 * Republier deux fois la même publication ne change rien : `cree` vaut alors false.
 * @returns {{ cree: boolean, republie: true, reposts: number }}
 */
export function republier(db, req, idPublication) {
  const publication = trouverPublication(db, idPublication);
  if (publication.auteur_id === req.user.id) {
    throw new ErreurMetier('Vous ne pouvez pas republier votre propre publication.', 403);
  }

  const { cree, reposts } = republicationRepository.ajouterRepublication(db, req.user.id, publication.id);
  if (cree) {
    journaliser(db, req, 'publication_republiee', {
      cible: ciblePublication(publication),
      details: extrait(publication.description)
    });
  }
  return { cree, republie: true, reposts };
}

/**
 * Retire la republication du compte connecté. Sans effet s'il n'en avait pas.
 * @returns {{ retire: boolean, republie: false, reposts: number }}
 */
export function retirerRepublication(db, req, idPublication) {
  const publication = trouverPublication(db, idPublication);

  const { retire, reposts } = republicationRepository.retirerRepublication(db, req.user.id, publication.id);
  if (retire) {
    journaliser(db, req, 'republication_retiree', {
      cible: ciblePublication(publication),
      details: extrait(publication.description)
    });
  }
  return { retire, republie: false, reposts };
}
