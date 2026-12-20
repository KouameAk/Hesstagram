/*
 * ============================================================
 *  TESTS UNITAIRES - REPUBLICATIONS (reposts)
 * ============================================================
 * Republier la publication d'un autre compte, la retirer, voir
 * les republications dans le fil, et leur nettoyage quand une
 * publication ou un compte est supprimé.
 *
 *   npm test   (lance tous les fichiers *.test.js)
 * ============================================================
 */
import { describe, it, beforeEach, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import express from 'express';

import { ouvrirBase } from './src/bdd/connexion.js';
import { installerDonneesInitiales } from './src/bdd/donnees-initiales.js';
import * as republicationService from './src/services/republication.service.js';
import * as filService from './src/services/fil.service.js';
import * as administrationService from './src/services/administration.service.js';
import { listerJournal } from './src/repositories/journal.repository.js';
import { trouverPublicationsParHashtagPourLeFil } from './src/repositories/hashtag.repository.js';
import { creerRoutesRepublications } from './src/routes/republication.routes.js';
import { ErreurMetier } from './src/services/erreurs.js';

// ── Outils ──────────────────────────────────────────────────

function baseVide() {
  const db = ouvrirBase(':memory:');
  installerDonneesInitiales(db, { avecDemonstration: false, silencieux: true });
  return db;
}

function creerCompte(db, nom, role = 'user') {
  const info = db
    .prepare('INSERT INTO utilisateur (nom, mdp, date, role, banni) VALUES (?, ?, ?, ?, 0)')
    .run(nom, 'hash-de-test', new Date().toISOString(), role);
  return { id: Number(info.lastInsertRowid), nom, role };
}

function creerPublication(db, idUtilisateur, { type = 'image/png', date = new Date().toISOString(), description = 'Une photo' } = {}) {
  return Number(db
    .prepare(`INSERT INTO publication (id_utilisateur, date, description, nom_fichier, type_fichier, vue, "like", "dislike", partage, republie)
              VALUES (?, ?, ?, 'inexistant.png', ?, 0, 0, 0, 0, 0)`)
    .run(idUtilisateur, date, description, type).lastInsertRowid);
}

const requeteDe = (user, body = {}) => ({ user, ip: '127.0.0.1', body });
const lirePublication = (db, id) => db.prepare('SELECT partage, republie FROM publication WHERE id = ?').get(id);
const nbRepublications = (db, idPub) => db.prepare('SELECT COUNT(*) AS n FROM republication WHERE id_pub = ?').get(idPub).n;

// ============================================================
//  SERVICE - republier / retirer
// ============================================================
describe('republication.service.js - republier et retirer', () => {
  let db, auteur, lea, tom, idPub;
  beforeEach(() => {
    db = baseVide();
    auteur = creerCompte(db, 'auteur');
    lea = creerCompte(db, 'lea');
    tom = creerCompte(db, 'tom');
    idPub = creerPublication(db, auteur.id);
  });

  it('republie la publication d’un autre compte et met à jour les compteurs', () => {
    const r = republicationService.republier(db, requeteDe(lea), idPub);
    assert.deepEqual({ ...r }, { cree: true, republie: true, reposts: 1 });
    assert.equal(lirePublication(db, idPub).partage, 1);
    assert.equal(lirePublication(db, idPub).republie, 1);
  });

  it('republier deux fois la même publication ne la compte qu’une fois', () => {
    republicationService.republier(db, requeteDe(lea), idPub);
    const r = republicationService.republier(db, requeteDe(lea), idPub);
    assert.equal(r.cree, false);
    assert.equal(r.reposts, 1);
    assert.equal(nbRepublications(db, idPub), 1);
  });

  it('compte les republications de plusieurs comptes', () => {
    republicationService.republier(db, requeteDe(lea), idPub);
    const r = republicationService.republier(db, requeteDe(tom), idPub);
    assert.equal(r.reposts, 2);
    assert.equal(lirePublication(db, idPub).partage, 2);
  });

  it('refuse de republier sa propre publication (403)', () => {
    assert.throws(
      () => republicationService.republier(db, requeteDe(auteur), idPub),
      (err) => err instanceof ErreurMetier && err.statut === 403
    );
    assert.equal(nbRepublications(db, idPub), 0);
  });

  it('refuse une publication inexistante (404), pour republier comme pour retirer', () => {
    for (const action of [republicationService.republier, republicationService.retirerRepublication]) {
      assert.throws(() => action(db, requeteDe(lea), 999), (err) => err instanceof ErreurMetier && err.statut === 404);
    }
  });

  it('retire sa republication et remet les compteurs à jour', () => {
    republicationService.republier(db, requeteDe(lea), idPub);
    const r = republicationService.retirerRepublication(db, requeteDe(lea), idPub);
    assert.deepEqual({ ...r }, { retire: true, republie: false, reposts: 0 });
    assert.equal(lirePublication(db, idPub).partage, 0);
    assert.equal(lirePublication(db, idPub).republie, 0);
  });

  it('ne retire que la republication du compte connecté', () => {
    republicationService.republier(db, requeteDe(lea), idPub);
    republicationService.republier(db, requeteDe(tom), idPub);
    const r = republicationService.retirerRepublication(db, requeteDe(lea), idPub);
    assert.equal(r.reposts, 1);
    assert.equal(lirePublication(db, idPub).republie, 1);
  });

  it('retirer sans avoir republié ne change rien', () => {
    const r = republicationService.retirerRepublication(db, requeteDe(lea), idPub);
    assert.equal(r.retire, false);
    assert.equal(r.reposts, 0);
  });

  it('inscrit la republication et son retrait au journal (catégorie contenu), une seule fois chacun', () => {
    republicationService.republier(db, requeteDe(lea), idPub);
    republicationService.republier(db, requeteDe(lea), idPub);   // sans effet : pas de seconde ligne
    republicationService.retirerRepublication(db, requeteDe(lea), idPub);
    republicationService.retirerRepublication(db, requeteDe(lea), idPub);   // sans effet non plus

    const lignes = listerJournal(db, { limite: 50 }).lignes.filter((l) => l.action.includes('republi'));
    assert.deepEqual(lignes.map((l) => l.action).sort(), ['publication_republiee', 'republication_retiree']);
    const ajout = lignes.find((l) => l.action === 'publication_republiee');
    assert.equal(ajout.categorie, 'contenu');
    assert.equal(ajout.nom_utilisateur, 'lea');
    assert.equal(ajout.cible_type, 'publication');
    assert.equal(ajout.cible_id, idPub);
  });
});

// ============================================================
//  FIL - les republications dans le fil d'actualité
// ============================================================
describe('fil.service.js - republications dans le fil', () => {
  let db, auteur, lea, tom;
  beforeEach(() => {
    db = baseVide();
    auteur = creerCompte(db, 'auteur');
    lea = creerCompte(db, 'lea');
    tom = creerCompte(db, 'tom');
  });

  it('ajoute la republication au fil général, avec le compte qui a republié', () => {
    const idPub = creerPublication(db, auteur.id);
    republicationService.republier(db, requeteDe(lea), idPub);

    const fil = filService.lireFil(db, tom.id, {});
    assert.equal(fil.length, 2);   // la publication d'origine + la republication
    const republication = fil.find((e) => e.republie_par);
    assert.equal(republication.id, idPub);
    assert.equal(republication.republie_par, 'lea');
    assert.equal(republication.republie_par_id, lea.id);
    assert.ok(republication.date_republication);
    assert.equal(republication.auteur, 'auteur');
    const origine = fil.find((e) => !e.republie_par);
    assert.equal(origine.republie_par_id, null);
    assert.equal(origine.date_republication, null);
  });

  it('classe la republication à la date où elle a été faite, pas à celle de la publication', () => {
    const vieille = creerPublication(db, auteur.id, { date: '2026-01-01T10:00:00.000Z', description: 'vieille' });
    creerPublication(db, auteur.id, { date: '2026-02-01T10:00:00.000Z', description: 'récente' });
    republicationService.republier(db, requeteDe(lea), vieille);   // republiée maintenant

    const fil = filService.lireFil(db, tom.id, {});
    assert.deepEqual(fil.map((e) => [e.description, e.republie_par]), [['vieille', 'lea'], ['récente', null], ['vieille', null]]);
  });

  it('indique le nombre de republications et si je les ai faites', () => {
    const idPub = creerPublication(db, auteur.id);
    republicationService.republier(db, requeteDe(lea), idPub);
    republicationService.republier(db, requeteDe(tom), idPub);

    const vueParLea = filService.lireFil(db, lea.id, { id: idPub })[0];
    const vueParAuteur = filService.lireFil(db, auteur.id, { id: idPub })[0];
    assert.equal(vueParLea.nb_repost, 2);
    assert.equal(vueParLea.mon_repost, 1);
    assert.equal(vueParAuteur.nb_repost, 2);
    assert.equal(vueParAuteur.mon_repost, 0);
  });

  it('applique le filtre photo / vidéo aux republications', () => {
    const photo = creerPublication(db, auteur.id, { type: 'image/png' });
    const video = creerPublication(db, auteur.id, { type: 'video/mp4' });
    republicationService.republier(db, requeteDe(lea), photo);
    republicationService.republier(db, requeteDe(lea), video);

    const photos = filService.lireFil(db, tom.id, { type: 'photo' });
    assert.ok(photos.every((e) => String(e.type_fichier).startsWith('image/')));
    assert.equal(photos.filter((e) => e.republie_par).length, 1);
    const videos = filService.lireFil(db, tom.id, { type: 'video' });
    assert.ok(videos.every((e) => String(e.type_fichier).startsWith('video/')));
    assert.equal(videos.filter((e) => e.republie_par).length, 1);
  });

  it('ne met jamais de republication dans le fil d’un compte (?auteur=) ni sur une publication précise (?id=)', () => {
    // La modération liste les publications d'un compte pour les retirer : y voir celles d'un
    // autre compte, republiées, ferait retirer la publication d'origine par erreur.
    const idPub = creerPublication(db, auteur.id);
    republicationService.republier(db, requeteDe(lea), idPub);

    assert.equal(filService.lireFil(db, tom.id, { auteur: lea.id }).length, 0);
    assert.equal(filService.lireFil(db, tom.id, { auteur: auteur.id }).length, 1);
    assert.equal(filService.lireFil(db, tom.id, { id: idPub }).filter((e) => e.republie_par).length, 0);
  });

  it('une republication retirée disparaît du fil', () => {
    const idPub = creerPublication(db, auteur.id);
    republicationService.republier(db, requeteDe(lea), idPub);
    republicationService.retirerRepublication(db, requeteDe(lea), idPub);
    assert.equal(filService.lireFil(db, tom.id, {}).length, 1);
  });

  it('le fil d’un hashtag renvoie aussi nb_repost et mon_repost', () => {
    const idPub = creerPublication(db, auteur.id);
    db.prepare('INSERT INTO hashtag (nom, nombre_utilisation, id_pub) VALUES (?, 1, ?)').run('ete', idPub);
    republicationService.republier(db, requeteDe(lea), idPub);

    const [carte] = trouverPublicationsParHashtagPourLeFil(db, lea.id, 'ete');
    assert.equal(carte.nb_repost, 1);
    assert.equal(carte.mon_repost, 1);
  });

  it('fusionnerFil trie par date de tri décroissante et coupe à la limite', () => {
    const pub = (id, date) => ({ id, date });
    const repub = (id, date, dateRepublication) => ({ id, date, date_republication: dateRepublication, republie_par: 'x', republie_par_id: 9 });
    const fil = filService.fusionnerFil(
      [pub(1, '2026-03-01'), pub(2, '2026-01-01')],
      [repub(2, '2026-01-01', '2026-04-01'), repub(1, '2026-03-01', '2026-02-01')]
    );
    assert.deepEqual(fil.map((e) => [e.id, e.republie_par ? 'repub' : 'pub']), [[2, 'repub'], [1, 'pub'], [1, 'repub'], [2, 'pub']]);
    assert.equal(filService.fusionnerFil([pub(1, 'a'), pub(2, 'b'), pub(3, 'c')], [], 2).length, 2);
  });
});

// ============================================================
//  SUPPRESSIONS - rien ne reste accroché à une publication ou un compte supprimé
// ============================================================
describe('republications - suppression d’une publication ou d’un compte', () => {
  let db, admin, auteur, lea, tom, idPub;
  beforeEach(() => {
    db = baseVide();
    admin = creerCompte(db, 'chef', 'admin');
    auteur = creerCompte(db, 'auteur');
    lea = creerCompte(db, 'lea');
    tom = creerCompte(db, 'tom');
    idPub = creerPublication(db, auteur.id);
    republicationService.republier(db, requeteDe(lea), idPub);
    republicationService.republier(db, requeteDe(tom), idPub);
  });

  it('supprimer une publication supprime aussi ses republications', () => {
    filService.supprimer(db, requeteDe(auteur), idPub);
    assert.equal(nbRepublications(db, idPub), 0);
    assert.equal(db.prepare('SELECT 1 FROM publication WHERE id = ?').get(idPub), undefined);
  });

  it('supprimer le compte d’un auteur supprime les republications de ses publications', () => {
    administrationService.supprimerCompte(db, requeteDe(admin), auteur.id, 'Test');
    assert.equal(nbRepublications(db, idPub), 0);
    assert.ok(db.prepare('SELECT 1 FROM utilisateur WHERE id = ?').get(lea.id), 'les comptes qui avaient republié restent');
  });

  it('supprimer un compte retire ses republications et recalcule le compteur des publications des autres', () => {
    administrationService.supprimerCompte(db, requeteDe(admin), lea.id, 'Test');
    assert.equal(nbRepublications(db, idPub), 1);
    assert.deepEqual({ ...lirePublication(db, idPub) }, { partage: 1, republie: 1 });

    administrationService.supprimerCompte(db, requeteDe(admin), tom.id, 'Test');
    assert.deepEqual({ ...lirePublication(db, idPub) }, { partage: 0, republie: 0 });
  });
});

// ============================================================
//  ROUTES - POST / DELETE /api/publications/:id/republier
// ============================================================
describe('republication.routes.js - API', () => {
  let db, serveur, base, auteur, lea, idPub, utilisateurCourant;

  before(async () => {
    db = baseVide();
    auteur = creerCompte(db, 'auteur');
    lea = creerCompte(db, 'lea');
    idPub = creerPublication(db, auteur.id);

    const app = express();
    app.use(express.json());
    // Remplace le contrôle de session (testé ailleurs) : le test choisit qui est connecté.
    app.use((req, res, next) => { req.user = utilisateurCourant; next(); });
    app.use('/api/publications', creerRoutesRepublications(db));
    await new Promise((resolve) => { serveur = app.listen(0, resolve); });
    base = `http://127.0.0.1:${serveur.address().port}/api/publications`;
  });
  after(() => new Promise((resolve) => serveur.close(resolve)));

  const appeler = async (methode, id) => {
    const reponse = await fetch(`${base}/${id}/republier`, { method: methode });
    return { statut: reponse.status, corps: await reponse.json().catch(() => null) };
  };

  it('POST republie (201), un second POST répond 200 sans doubler', async () => {
    utilisateurCourant = lea;
    const premier = await appeler('POST', idPub);
    assert.equal(premier.statut, 201);
    assert.deepEqual({ ...premier.corps }, { message: 'Publication republiée', publicationId: idPub, republie: true, reposts: 1 });
    const second = await appeler('POST', idPub);
    assert.equal(second.statut, 200);
    assert.equal(second.corps.reposts, 1);
  });

  it('DELETE retire la republication (200)', async () => {
    utilisateurCourant = lea;
    const r = await appeler('DELETE', idPub);
    assert.equal(r.statut, 200);
    assert.deepEqual({ ...r.corps }, { message: 'Republication retirée', publicationId: idPub, republie: false, reposts: 0 });
  });

  it('refuse sa propre publication (403), une publication inconnue (404) et l’absence de connexion (401)', async () => {
    utilisateurCourant = auteur;
    assert.equal((await appeler('POST', idPub)).statut, 403);
    utilisateurCourant = lea;
    assert.equal((await appeler('POST', 9999)).statut, 404);
    utilisateurCourant = undefined;
    assert.equal((await appeler('POST', idPub)).statut, 401);
    assert.equal((await appeler('DELETE', idPub)).statut, 401);
  });

  it('ne reconnaît pas un identifiant qui n’est pas un nombre', async () => {
    utilisateurCourant = lea;
    assert.equal((await appeler('POST', 'abc')).statut, 404);
  });
});

// ============================================================
//  INTERFACE - icône et libellés de la console d'administration
// ============================================================
describe('republications - interface', () => {
  const lire = (chemin) => fs.readFileSync(new URL(chemin, import.meta.url), 'utf8');

  it('l’icône « republier » existe dans app.js', () => {
    const bloc = lire('./src/interface/app.js').match(/const ICONES = \{([\s\S]*?)\n\};/);
    assert.ok(Object.keys(vm.runInNewContext(`({${bloc[1]}})`)).includes('republier'));
  });

  it('la console d’administration sait nommer les deux nouvelles actions du journal', () => {
    const admin = lire('./src/interface/admin.html');
    assert.match(admin, /publication_republiee: \['Publication republiée', 'republier'\]/);
    assert.match(admin, /republication_retiree: \['Republication retirée', 'republier'\]/);
  });

  it('la carte de publication appelle la route /republier', () => {
    assert.match(lire('./src/interface/publications.js'), /\/api\/publications\/\$\{p\.id\}\/republier/);
  });
});
