/**
 * republication.repository.js
 * ------------------------------------------------------------
 * SQL des republications : un compte republie sur son fil la
 * publication d'un autre compte (une seule fois par publication).
 *
 * Les colonnes `partage` (nombre de republications) et `republie`
 * (au moins une) de la table publication, héritées du schéma du
 * groupe, sont recalculées à chaque changement, dans la même
 * transaction — comme les compteurs `like` et `dislike`.
 * ------------------------------------------------------------
 */
import { SQL_COLONNES_PUBLICATION } from './fil.repository.js';

// Recalcule les deux colonnes de la publication à partir de la table republication.
export function synchroniserCompteurs(db, idPublication) {
  db.prepare(
    `UPDATE publication
     SET partage = (SELECT COUNT(*) FROM republication WHERE id_pub = ?),
         republie = EXISTS(SELECT 1 FROM republication WHERE id_pub = ?)
     WHERE id = ?`,
  ).run(idPublication, idPublication, idPublication);
}

export function compterRepublications(db, idPublication) {
  return db.prepare('SELECT COUNT(*) AS n FROM republication WHERE id_pub = ?').get(idPublication).n;
}

// node:sqlite n'a pas de db.transaction() : BEGIN / COMMIT / ROLLBACK à la main.
function dansUneTransaction(db, travail) {
  db.exec('BEGIN');
  try {
    const resultat = travail();
    db.exec('COMMIT');
    return resultat;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/**
 * Enregistre la republication. Sans effet si le compte l'avait déjà faite.
 * @returns {{ cree: boolean, reposts: number }} `cree` = faux si elle existait déjà
 */
export function ajouterRepublication(db, idUtilisateur, idPublication) {
  return dansUneTransaction(db, () => {
    const info = db
      .prepare('INSERT OR IGNORE INTO republication (id_utilisateur, id_pub, date) VALUES (?, ?, ?)')
      .run(idUtilisateur, idPublication, new Date().toISOString());
    synchroniserCompteurs(db, idPublication);
    return { cree: info.changes > 0, reposts: compterRepublications(db, idPublication) };
  });
}

/**
 * Retire la republication. Sans effet si le compte n'avait rien republié.
 * @returns {{ retire: boolean, reposts: number }}
 */
export function retirerRepublication(db, idUtilisateur, idPublication) {
  return dansUneTransaction(db, () => {
    const info = db
      .prepare('DELETE FROM republication WHERE id_utilisateur = ? AND id_pub = ?')
      .run(idUtilisateur, idPublication);
    synchroniserCompteurs(db, idPublication);
    return { retire: info.changes > 0, reposts: compterRepublications(db, idPublication) };
  });
}

/**
 * Les republications, sous la même forme que les publications du fil
 * (voir SQL_COLONNES_PUBLICATION), plus :
 *   republie_par_id, republie_par : le compte qui a republié
 *   date_republication            : quand — c'est cette date qui classe l'entrée dans le fil
 * Filtre : type (photo | video), appliqué à la publication d'origine.
 */
export function listerRepublications(db, moi, { type } = {}) {
  const conditions = [];
  if (type === 'photo') conditions.push("p.type_fichier LIKE 'image/%'");
  if (type === 'video') conditions.push("p.type_fichier LIKE 'video/%'");

  return db
    .prepare(
      `SELECT ${SQL_COLONNES_PUBLICATION},
              r.date AS date_republication, ru.id AS republie_par_id, ru.nom AS republie_par
       FROM republication r
       JOIN publication p ON p.id = r.id_pub
       JOIN utilisateur u ON u.id = p.id_utilisateur
       JOIN utilisateur ru ON ru.id = r.id_utilisateur
       ${conditions.length ? 'WHERE ' + conditions.join(' AND ') : ''}
       ORDER BY r.date DESC, r.id DESC
       LIMIT 100`,
    )
    .all(moi, moi, moi);
}
