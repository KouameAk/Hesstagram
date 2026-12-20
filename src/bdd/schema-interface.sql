-- ═══════════════════════════════════════════════════════════════
--  Tables ajoutées pour les consoles de modération et d'administration.
--  Exécuté après BDD.sqlite (schéma du groupe, inchangé) par
--  src/bdd/donnees-initiales.js.
-- ═══════════════════════════════════════════════════════════════

-- Suspension d'un compte : raison, date de début, date de fin (NULL = illimitée).
-- La colonne `utilisateur.banni` reste synchronisée pour les écrans du groupe.
CREATE TABLE IF NOT EXISTS `suspension` (
    `id_utilisateur` INTEGER PRIMARY KEY,
    `raison` TEXT NOT NULL,
    `date` DATETIME NOT NULL,
    `fin` DATETIME,
    `id_admin` INTEGER,
    FOREIGN KEY (`id_utilisateur`) REFERENCES `utilisateur` (`id`)
);

-- Demande de ban envoyée par un modérateur, traitée par un administrateur.
-- Statut : 'en_attente', 'acceptee' ou 'refusee'.
CREATE TABLE IF NOT EXISTS `demande_ban` (
    `id` INTEGER PRIMARY KEY AUTOINCREMENT,
    `id_vise` INTEGER NOT NULL,
    `id_modo` INTEGER NOT NULL,
    `raison` TEXT NOT NULL,
    `date` DATETIME NOT NULL,
    `statut` TEXT NOT NULL DEFAULT 'en_attente',
    FOREIGN KEY (`id_vise`) REFERENCES `utilisateur` (`id`) ON DELETE CASCADE,
    FOREIGN KEY (`id_modo`) REFERENCES `utilisateur` (`id`) ON DELETE CASCADE
);

-- Journal des actions (tableau de bord, décisions, journal du site).
-- Volontairement sans clé étrangère : le nom et le rôle sont recopiés, la trace
-- reste lisible même après la suppression du compte.
CREATE TABLE IF NOT EXISTS `journal` (
    `id` INTEGER PRIMARY KEY AUTOINCREMENT,
    `date` DATETIME NOT NULL,
    `id_utilisateur` INTEGER,
    `nom_utilisateur` TEXT,
    `role_utilisateur` TEXT,
    `categorie` TEXT NOT NULL,
    `action` TEXT NOT NULL,
    `cible_type` TEXT,
    `cible_id` INTEGER,
    `cible_nom` TEXT,
    `details` TEXT,
    `ip` TEXT
);

CREATE INDEX IF NOT EXISTS `journal_utilisateur` ON `journal` (`id_utilisateur`);
CREATE INDEX IF NOT EXISTS `journal_cible` ON `journal` (`cible_type`, `cible_id`);

-- Republication : un compte republie la publication d'un autre sur son propre fil.
-- Un compte ne peut republier une même publication qu'une fois (UNIQUE).
-- Les colonnes `publication.partage` (nombre de republications) et
-- `publication.republie` (au moins une) du schéma du groupe restent synchronisées
-- avec cette table, comme les compteurs `like` / `dislike`.
CREATE TABLE IF NOT EXISTS `republication` (
    `id` INTEGER PRIMARY KEY AUTOINCREMENT,
    `id_utilisateur` INTEGER NOT NULL,
    `id_pub` INTEGER NOT NULL,
    `date` DATETIME NOT NULL,
    UNIQUE (`id_utilisateur`, `id_pub`),
    FOREIGN KEY (`id_utilisateur`) REFERENCES `utilisateur` (`id`),
    FOREIGN KEY (`id_pub`) REFERENCES `publication` (`id`)
);

CREATE INDEX IF NOT EXISTS `republication_pub` ON `republication` (`id_pub`);
