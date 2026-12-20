/**
 * filtres-photo.service.js
 * ------------------------------------------------------------
 * Filtres photo appliqués côté serveur, avec ffmpeg (le même
 * binaire ffmpeg-static que la conversion des vidéos).
 *
 * Les six filtres du cahier des charges (noir & blanc, sépia,
 * contraste, saturation, vintage, froid) sont ceux que propose
 * l'éditeur de la page « Publier » (FILTRES_IMAGE dans
 * editeur-image.js) : mêmes identifiants, mêmes réglages. Chacun
 * est décrit ici comme une suite de fonctions de filtre CSS
 * (grayscale, sepia, contrast…), puis traduit en filtres ffmpeg
 * qui calculent la même chose pixel par pixel (formules de la
 * spécification « Filter Effects » du W3C, résultat borné entre
 * deux étapes comme le fait le navigateur). Une photo filtrée par
 * le serveur ressemble donc à l'aperçu de l'éditeur ; un test
 * (filtres-photos.test.js) vérifie que les deux listes restent
 * identiques.
 *
 * Utilisé par le middleware filtre-photo.middleware.js : champ
 * facultatif « filtre » de POST /api/publications/photo.
 * ------------------------------------------------------------
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import ffmpegStatic from 'ffmpeg-static';

// Erreur « métier » : `statut` est le code HTTP à renvoyer (400 = demande
// refusée, 500 = le serveur n'a pas réussi à traiter l'image).
export class ErreurFiltrePhoto extends Error {
  constructor(message, statut = 400) {
    super(message);
    this.name = 'ErreurFiltrePhoto';
    this.statut = statut;
  }
}

// ── Catalogue ───────────────────────────────────────────────

const figer = (id, nom, description, etapes) => Object.freeze({
  id,
  nom,
  description,
  etapes: Object.freeze(etapes.map(([fonction, valeur]) => Object.freeze({ fonction, valeur })))
});

// `etapes` : fonctions de filtre CSS appliquées dans l'ordre, comme la chaîne
// `filter` de l'éditeur (hue-rotate en degrés).
export const FILTRES_PHOTO = Object.freeze([
  figer('nb', 'Noir & blanc', 'Niveaux de gris, avec un léger gain de contraste.', [
    ['grayscale', 1], ['contrast', 1.05]
  ]),
  figer('sepia', 'Sépia', 'Teinte brune chaude, comme une photo ancienne.', [
    ['sepia', 0.7], ['saturate', 1.3], ['contrast', 1.05]
  ]),
  figer('contraste', 'Contraste+', 'Clairs plus clairs, ombres plus profondes.', [
    ['contrast', 1.4], ['saturate', 1.1]
  ]),
  figer('saturation', 'Saturation+', 'Couleurs nettement plus vives.', [
    ['saturate', 1.9], ['contrast', 1.05]
  ]),
  figer('vintage', 'Vintage', 'Ton chaud et délavé, contraste adouci.', [
    ['sepia', 0.35], ['contrast', 0.92], ['brightness', 1.05], ['saturate', 1.35]
  ]),
  figer('froid', 'Froid', 'Dominante légèrement bleutée.', [
    ['saturate', 1.15], ['hue-rotate', -6], ['brightness', 1.02], ['contrast', 1.08]
  ])
]);

// Liste destinée à l'API (GET /api/publications/filtres) : sans le détail des étapes.
export function listerFiltresPhoto() {
  return FILTRES_PHOTO.map(({ id, nom, description }) => ({ id, nom, description }));
}

export function trouverFiltrePhoto(id) {
  return FILTRES_PHOTO.find((filtre) => filtre.id === id) ?? null;
}

const messageFiltreInconnu = () =>
  `Filtre inconnu. Filtres disponibles : ${FILTRES_PHOTO.map((f) => f.id).join(', ')}.`;

/**
 * Lit la valeur du champ « filtre » d'une requête.
 * @returns {string|null} l'identifiant du filtre, ou null s'il n'y en a pas (champ
 *   absent, vide ou « aucun » : la photo est publiée telle quelle).
 * @throws {ErreurFiltrePhoto} 400 si le filtre n'existe pas.
 */
export function lireFiltreDemande(valeur) {
  if (valeur === undefined || valeur === null) return null;
  if (typeof valeur !== 'string') throw new ErreurFiltrePhoto(messageFiltreInconnu());
  // Insensible à la casse et aux accents : « Sépia » et « sepia » désignent le même filtre.
  const id = valeur.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  if (id === '' || id === 'aucun') return null;
  if (!trouverFiltrePhoto(id)) throw new ErreurFiltrePhoto(messageFiltreInconnu());
  return id;
}

// ── Traduction CSS → ffmpeg ─────────────────────────────────

// Nombre écrit sans notation scientifique (que le lecteur d'expressions de
// ffmpeg accepte mal) et sans bruit d'arrondi.
const ecrire = (x) => String(Number(x.toFixed(6)));

// Matrice 3×3 (lignes R, G, B ; colonnes R, G, B) d'une fonction de filtre CSS,
// d'après la spécification « Filter Effects » du W3C.
function matriceCss(fonction, valeur) {
  const v = Math.max(0, valeur);
  switch (fonction) {
    case 'grayscale': {
      const a = 1 - Math.min(1, v);
      return [
        0.2126 + 0.7874 * a, 0.7152 - 0.7152 * a, 0.0722 - 0.0722 * a,
        0.2126 - 0.2126 * a, 0.7152 + 0.2848 * a, 0.0722 - 0.0722 * a,
        0.2126 - 0.2126 * a, 0.7152 - 0.7152 * a, 0.0722 + 0.9278 * a
      ];
    }
    case 'sepia': {
      const a = 1 - Math.min(1, v);
      return [
        0.393 + 0.607 * a, 0.769 - 0.769 * a, 0.189 - 0.189 * a,
        0.349 - 0.349 * a, 0.686 + 0.314 * a, 0.168 - 0.168 * a,
        0.272 - 0.272 * a, 0.534 - 0.534 * a, 0.131 + 0.869 * a
      ];
    }
    case 'saturate':
      return [
        0.213 + 0.787 * v, 0.715 - 0.715 * v, 0.072 - 0.072 * v,
        0.213 - 0.213 * v, 0.715 + 0.285 * v, 0.072 - 0.072 * v,
        0.213 - 0.213 * v, 0.715 - 0.715 * v, 0.072 + 0.928 * v
      ];
    case 'hue-rotate': {
      const angle = (valeur * Math.PI) / 180;
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      return [
        0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928,
        0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.140, 0.072 - c * 0.072 - s * 0.283,
        0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072
      ];
    }
    default:
      return null;
  }
}

// R' = a × R + b (et de même pour G et B) : brightness et contrast.
// lutrgb borne le résultat entre 0 et 255 et le tronque à l'entier inférieur,
// comme Chrome pour ces deux fonctions.
function etapeAffine(a, b) {
  const expression = `'val*${ecrire(a)}${b < 0 ? '-' : '+'}${ecrire(Math.abs(b))}'`;
  return `lutrgb=r=${expression}:g=${expression}:b=${expression}`;
}

function etapeFfmpeg(fonction, valeur) {
  if (fonction === 'brightness') return etapeAffine(Math.max(0, valeur), 0);
  // contrast(c) : on s'éloigne (ou se rapproche) du gris moyen, 127,5.
  if (fonction === 'contrast') return etapeAffine(Math.max(0, valeur), 127.5 * (1 - Math.max(0, valeur)));

  const matrice = matriceCss(fonction, valeur);
  if (!matrice) throw new Error(`Fonction de filtre non prise en charge : ${fonction}`);
  const coefficients = ['rr', 'rg', 'rb', 'gr', 'gg', 'gb', 'br', 'bg', 'bb'];
  // colorchannelmixer n'accepte que des coefficients entre -2 et 2.
  if (matrice.some((x) => Math.abs(x) > 2)) throw new Error(`Réglage trop fort pour ${fonction}(${valeur})`);
  return `colorchannelmixer=${coefficients.map((nom, i) => `${nom}=${ecrire(matrice[i])}`).join(':')}`;
}

/**
 * Chaîne de filtres ffmpeg (-vf) équivalente à une suite de fonctions CSS.
 * L'image passe d'abord en RGBA (la transparence d'un PNG ou d'un WebP est
 * conservée), puis chaque étape est une fonction ffmpeg qui borne son résultat.
 * @param {{fonction: string, valeur: number}[]} etapes
 * @returns {string}
 */
export function construireGrapheFiltre(etapes) {
  return ['format=rgba', ...etapes.map(({ fonction, valeur }) => etapeFfmpeg(fonction, valeur))].join(',');
}

// ── Reconnaissance du format ────────────────────────────────

// Le format se lit dans les premiers octets du fichier, jamais dans son nom ni
// dans le type annoncé par le navigateur : ffmpeg ne reçoit que de vraies images.
const SIGNATURES = {
  jpeg: [[0xff, 0xd8, 0xff]],
  png: [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
  gif: [[0x47, 0x49, 0x46, 0x38]]
};

/**
 * @param {Uint8Array} octets début du fichier (32 octets suffisent)
 * @returns {'jpeg'|'png'|'webp'|'gif'|null} null si le format est inconnu
 */
export function detecterFormatImage(octets) {
  const commencePar = (signature, decalage = 0) => signature.every((o, i) => octets[decalage + i] === o);
  for (const [format, signatures] of Object.entries(SIGNATURES)) {
    if (signatures.some((signature) => commencePar(signature))) return format;
  }
  // WebP : « RIFF », 4 octets de taille, puis « WEBP ».
  if (commencePar([0x52, 0x49, 0x46, 0x46]) && commencePar([0x57, 0x45, 0x42, 0x50], 8)) return 'webp';
  return null;
}

// Un WebP animé porte le bit d'animation (0x02) dans les drapeaux du chunk VP8X.
export function webpEstAnime(octets) {
  return octets.length > 20
    && Buffer.from(octets.subarray(12, 16)).toString('latin1') === 'VP8X'
    && (octets[20] & 0x02) !== 0;
}

// Pour chaque format : le lecteur de ffmpeg (imposé d'après le contenu du fichier,
// car l'extension peut mentir : un PNG enregistré en « .jpg » est fréquent) et le
// fichier de sortie. La sortie garde le format de la photo envoyée, pour que le
// type enregistré en base (type_fichier) reste exact.
const FORMATS = {
  jpeg: { lecteur: 'jpeg_pipe', extension: '.jpg', type: 'image/jpeg', options: ['-c:v', 'mjpeg', '-q:v', '2', '-pix_fmt', 'yuvj420p'] },
  png: { lecteur: 'png_pipe', extension: '.png', type: 'image/png', options: ['-c:v', 'png'] },
  webp: { lecteur: 'webp_pipe', extension: '.webp', type: 'image/webp', options: ['-c:v', 'libwebp', '-quality', '92'] }
};

// ── Application du filtre ───────────────────────────────────

const DELAI_MAX_MS = 30_000;               // une photo de 20 Mo se traite en moins d'une seconde
const PIXELS_MAX = 100_000_000;            // 100 mégapixels : au-delà, ffmpeg refuse de décoder (mémoire)

async function lireEntete(chemin, longueur = 32) {
  const fichier = await fs.promises.open(chemin, 'r');
  try {
    const tampon = Buffer.alloc(longueur);
    const { bytesRead } = await fichier.read(tampon, 0, longueur, 0);
    return tampon.subarray(0, bytesRead);
  } finally {
    await fichier.close();
  }
}

function lancerFfmpeg(arguments_) {
  return new Promise((resolve, reject) => {
    execFile(ffmpegStatic, arguments_, {
      timeout: DELAI_MAX_MS,
      killSignal: 'SIGKILL',
      maxBuffer: 1024 * 1024,
      windowsHide: true
    }, (erreur, _stdout, stderr) => {
      if (erreur) {
        erreur.stderr = stderr;
        reject(erreur);
      } else {
        resolve();
      }
    });
  });
}

const effacer = (chemin) => fs.promises.unlink(chemin).catch(() => {});

/**
 * Applique un filtre à une photo déjà enregistrée sur le disque et écrit le
 * résultat à côté, dans le même dossier. La photo d'origine n'est pas touchée :
 * c'est à l'appelant de l'effacer une fois le résultat adopté.
 * @param {string} cheminSource photo JPEG, PNG ou WebP
 * @param {string} idFiltre identifiant d'un filtre de FILTRES_PHOTO
 * @param {{pixelsMax?: number}} [options] pixelsMax : taille maximale de l'image décodée
 * @returns {Promise<{nomFichier: string, chemin: string, typeFichier: string, taille: number}>}
 * @throws {ErreurFiltrePhoto} 400 (filtre inconnu, format ou image refusés) ou 500 (ffmpeg indisponible)
 */
export async function appliquerFiltrePhoto(cheminSource, idFiltre, { pixelsMax = PIXELS_MAX } = {}) {
  const filtre = trouverFiltrePhoto(idFiltre);
  if (!filtre) throw new ErreurFiltrePhoto(messageFiltreInconnu());

  const entete = await lireEntete(cheminSource);
  const format = detecterFormatImage(entete);
  if (!FORMATS[format]) {
    throw new ErreurFiltrePhoto('Les filtres s’appliquent aux photos JPEG, PNG et WebP (pas aux GIF, SVG ni autres formats).');
  }
  if (format === 'webp' && webpEstAnime(entete)) {
    throw new ErreurFiltrePhoto('Les filtres ne s’appliquent pas aux images WebP animées.');
  }
  if (!ffmpegStatic) {
    throw new ErreurFiltrePhoto('Le traitement des filtres n’est pas disponible sur ce serveur.', 500);
  }

  const sortie = FORMATS[format];
  const base = path.basename(cheminSource, path.extname(cheminSource));
  const nomFichier = `${base}-${filtre.id}${sortie.extension}`;
  const chemin = path.join(path.dirname(cheminSource), nomFichier);

  try {
    await lancerFfmpeg([
      '-v', 'error', '-nostdin', '-y',
      // On impose le lecteur du format reconnu plus haut : ffmpeg ne suit pas une liste
      // de lecture déguisée en image. Seul l'accès au fichier local est autorisé.
      '-protocol_whitelist', 'file',
      '-f', sortie.lecteur,
      '-max_pixels', String(pixelsMax),
      '-i', cheminSource,
      '-vf', construireGrapheFiltre(filtre.etapes),
      '-frames:v', '1',
      '-map_metadata', '-1',
      ...sortie.options,
      '-f', 'image2', '-update', '1',
      chemin
    ]);
    const { size: taille } = await fs.promises.stat(chemin);
    if (!taille) throw new Error('fichier de sortie vide');
    return { nomFichier, chemin, typeFichier: sortie.type, taille };
  } catch (erreur) {
    await effacer(chemin);
    // Dans les logs : les dernières lignes de ffmpeg, qui disent pourquoi (jamais renvoyées au navigateur).
    const raison = String(erreur.stderr || erreur.message).trim().split('\n').slice(-3).join(' | ');
    console.error(`[Filtre Photo] Échec du filtre « ${filtre.id} » sur ${path.basename(cheminSource)} : ${raison}`);
    // Code de sortie de ffmpeg : l'image n'a pas pu être lue (fichier abîmé).
    // Autre cas (ffmpeg introuvable, délai dépassé…) : problème du serveur.
    if (typeof erreur.code === 'number') {
      throw new ErreurFiltrePhoto('Impossible d’appliquer le filtre : l’image est illisible, abîmée ou trop grande.');
    }
    throw new ErreurFiltrePhoto('Le filtre n’a pas pu être appliqué, réessayez plus tard.', 500);
  }
}
