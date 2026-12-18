// Lecture des groupes. La création et les clés utilisent les fonctions
// déjà présentes dans messagerie.repository.js.

export function listerGroupes(db, idUtilisateur) {
  return db
    .prepare(
      `SELECT c.id, c.nom,
              (SELECT COUNT(*) FROM conversation_membre WHERE id_conversation = c.id) AS nb_membres,
              (SELECT COUNT(*) FROM message msg
                WHERE msg.id_conversation = c.id AND msg.id > m.dernier_lu
                  AND msg.id_utilisateur != m.id_utilisateur) AS non_lus
       FROM conversation c
       JOIN conversation_membre m ON m.id_conversation = c.id AND m.id_utilisateur = ?
       WHERE c.type = 'groupe'
       ORDER BY c.id DESC`,
    )
    .all(idUtilisateur);
}

// Le groupe, seulement si ce compte en est membre (sinon undefined).
export function trouverGroupe(db, idGroupe, idUtilisateur) {
  return db
    .prepare(
      `SELECT c.id, c.nom FROM conversation c
       JOIN conversation_membre m ON m.id_conversation = c.id AND m.id_utilisateur = ?
       WHERE c.id = ? AND c.type = 'groupe'`,
    )
    .get(idUtilisateur, idGroupe);
}

export function listerMembres(db, idGroupe) {
  return db
    .prepare(
      `SELECT u.id, u.nom FROM conversation_membre m
       JOIN utilisateur u ON u.id = m.id_utilisateur
       WHERE m.id_conversation = ? ORDER BY u.nom`,
    )
    .all(idGroupe);
}

export function enregistrerCleCreateur(db, idGroupe, clePublique) {
  db.prepare('UPDATE cle_groupe_partagee SET cle_publique_createur = ? WHERE id_conversation = ?')
    .run(clePublique, idGroupe);
}

export function lireCleCreateur(db, idGroupe, idUtilisateur) {
  return db
    .prepare('SELECT cle_publique_createur AS cle FROM cle_groupe_partagee WHERE id_conversation = ? AND id_utilisateur = ?')
    .get(idGroupe, idUtilisateur)?.cle;
}

export function marquerLus(db, idGroupe, idUtilisateur, dernierId) {
  db.prepare('UPDATE conversation_membre SET dernier_lu = ? WHERE id_conversation = ? AND id_utilisateur = ?')
    .run(dernierId, idGroupe, idUtilisateur);
}

// Messages du groupe (apres = id du dernier message déjà reçu).
export function listerMessages(db, idGroupe, apres) {
  return db
    .prepare(
      `SELECT msg.id, msg.id_utilisateur AS expediteurId, u.nom AS expediteur,
              msg.iv, msg.ciphertext, msg.auth_tag AS authTag,
              replace(msg.date, ' ', 'T') || 'Z' AS date
       FROM message msg
       JOIN utilisateur u ON u.id = msg.id_utilisateur
       WHERE msg.id_conversation = ? AND msg.id > ?
       ORDER BY msg.id`,
    )
    .all(idGroupe, apres);
}
