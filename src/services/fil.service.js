/**
 * fil.service.js
 * ------------------------------------------------------------
 * Logique métier du fil d'actualité : lecture et retrait d'une
 * publication. L'envoi des photos et vidéos reste dans les routes
 * du groupe (publication.routes.js), les j'aime / je n'aime pas
 * dans likes.routes.js et dislikes.routes.js.
 * ------------------------------------------------------------
 */
import * as filRepository from '../repositories/fil.repository.js';
import * as republicationRepository from '../repositories/republication.repository.js';
import { ErreurMetier } from './erreurs.js';
import { journaliser, extrait, ciblePublication } from './journal.service.js';
import { supprimerMedia } from './medias.service.js';

const LIMITE_FIL = 100;

/**
 * Mélange publications et republications, de la plus récente à la plus ancienne.
 * Une republication est classée à la date où elle a été faite, et non à celle de
 * la publication d'origine : elle remonte en haut du fil. Chaque entrée porte
 * `republie_par` / `republie_par_id` / `date_republication` (null pour une
 * publication d'origine), l'interface s'en sert pour le bandeau « X a republié ».
 */
export function fusionnerFil(publications, republications, limite = LIMITE_FIL) {
  const entrees = [
    ...publications.map((p) => ({ ...p, republie_par: null, republie_par_id: null, date_republication: null })),
    ...republications
  ];
  const dateDeTri = (entree) => entree.date_republication ?? entree.date;
  entrees.sort((a, b) => {
    const [da, db] = [dateDeTri(a), dateDeTri(b)];
    return da === db ? b.id - a.id : da < db ? 1 : -1;
  });
  return entrees.slice(0, limite);
}

export function lireFil(db, moi, filtres = {}) {
  const publications = filRepository.listerPublications(db, moi, filtres);
  // Les republications ne figurent que dans le fil général : le fil d'un compte
  // (?auteur=, utilisé par la modération) et une publication précise (?id=) ne
  // montrent que des publications d'origine, jamais celles d'un autre compte.
  if (filtres.auteur || filtres.id) return publications;
  return fusionnerFil(publications, republicationRepository.listerRepublications(db, moi, filtres));
}

// L'auteur retire sa publication ; un modérateur ou un admin peut retirer
// celle d'un autre compte (motif inscrit au journal).
export function supprimer(db, req, idPublication) {
  const publication = filRepository.trouverPublicationAvecAuteur(db, idPublication);
  if (!publication) throw new ErreurMetier('Publication introuvable.', 404);

  const parAuteur = publication.auteur_id === req.user.id;
  const estStaff = req.user.role === 'modo' || req.user.role === 'admin';
  if (!parAuteur && !estStaff) throw new ErreurMetier('Vous ne pouvez pas retirer cette publication.', 403);

  filRepository.supprimerPublication(db, publication.id);
  supprimerMedia(publication.nom_fichier, publication.type_fichier);   // photo ou vidéo sur le disque

  if (parAuteur) {
    journaliser(db, req, 'publication_supprimee', {
      cible: ciblePublication(publication),
      details: extrait(publication.description)
    });
  } else {
    const raison = String(req.body?.raison ?? '').trim() || 'Contenu contraire aux règles';
    journaliser(db, req, 'publication_moderee', {
      cible: { type: 'utilisateur', id: publication.auteur_id, nom: publication.auteur },
      details: `Publication n°${publication.id} retirée — ${raison} — « ${extrait(publication.description, 60)} »`
    });
  }
}
