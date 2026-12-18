// Requêtes SQL des demandes de ban.

export function creerDemande(db, idVise, idModo, raison) {
  db.prepare('INSERT INTO demande_ban (id_vise, id_modo, raison, date) VALUES (?, ?, ?, ?)')
    .run(idVise, idModo, raison, new Date().toISOString());
}

// Demandes pas encore traitées, avec le nom du compte visé et du modérateur.
export function listerDemandesEnAttente(db) {
  return db
    .prepare(
      `SELECT d.id, d.raison, d.date, v.nom AS vise, m.nom AS modo
       FROM demande_ban d
       JOIN utilisateur v ON v.id = d.id_vise
       JOIN utilisateur m ON m.id = d.id_modo
       WHERE d.statut = 'en_attente'
       ORDER BY d.date`,
    )
    .all();
}

export function trouverDemandeEnAttente(db, id) {
  return db.prepare("SELECT * FROM demande_ban WHERE id = ? AND statut = 'en_attente'").get(id);
}

export function demandeExisteDeja(db, idVise) {
  return Boolean(db.prepare("SELECT 1 FROM demande_ban WHERE id_vise = ? AND statut = 'en_attente'").get(idVise));
}

export function changerStatut(db, id, statut) {
  db.prepare('UPDATE demande_ban SET statut = ? WHERE id = ?').run(statut, id);
}
