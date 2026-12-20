// Requêtes SQL du système d'amis.
// Dans la table `ami` : id_utilisateur1 = celui qui demande, id_utilisateur2 = celui qui reçoit.

// La relation entre deux comptes, dans un sens ou dans l'autre (ou undefined).
export function trouverRelation(db, a, b) {
  return db
    .prepare(
      `SELECT * FROM ami
       WHERE (id_utilisateur1 = ? AND id_utilisateur2 = ?)
          OR (id_utilisateur1 = ? AND id_utilisateur2 = ?)`,
    )
    .get(a, b, b, a);
}

export function creerDemande(db, idDemandeur, idReceveur) {
  db.prepare("INSERT INTO ami (id_utilisateur1, id_utilisateur2, statut) VALUES (?, ?, 'en_attente')")
    .run(idDemandeur, idReceveur);
}

// Seul le receveur peut accepter. Renvoie false s'il n'y avait pas de demande.
export function accepterDemande(db, idDemandeur, idReceveur) {
  return db
    .prepare("UPDATE ami SET statut = 'accepte' WHERE id_utilisateur1 = ? AND id_utilisateur2 = ? AND statut = 'en_attente'")
    .run(idDemandeur, idReceveur).changes > 0;
}

// Refuser, annuler une demande ou retirer un ami : on supprime la ligne.
export function supprimerRelation(db, a, b) {
  return db
    .prepare(
      `DELETE FROM ami
       WHERE (id_utilisateur1 = ? AND id_utilisateur2 = ?)
          OR (id_utilisateur1 = ? AND id_utilisateur2 = ?)`,
    )
    .run(a, b, b, a).changes > 0;
}

export function listerAmis(db, id) {
  return db
    .prepare(
      `SELECT u.id, u.nom FROM ami a
       JOIN utilisateur u ON u.id = CASE WHEN a.id_utilisateur1 = ? THEN a.id_utilisateur2 ELSE a.id_utilisateur1 END
       WHERE (a.id_utilisateur1 = ? OR a.id_utilisateur2 = ?) AND a.statut = 'accepte'
       ORDER BY u.nom`,
    )
    .all(id, id, id);
}

export function listerDemandesRecues(db, id) {
  return db
    .prepare(
      `SELECT u.id, u.nom FROM ami a
       JOIN utilisateur u ON u.id = a.id_utilisateur1
       WHERE a.id_utilisateur2 = ? AND a.statut = 'en_attente'
       ORDER BY u.nom`,
    )
    .all(id);
}

export function listerDemandesEnvoyees(db, id) {
  return db
    .prepare(
      `SELECT u.id, u.nom FROM ami a
       JOIN utilisateur u ON u.id = a.id_utilisateur2
       WHERE a.id_utilisateur1 = ? AND a.statut = 'en_attente'
       ORDER BY u.nom`,
    )
    .all(id);
}
