/*
 * ============================================================
 *  TESTS - FILTRES PHOTO (côté serveur)
 * ============================================================
 * Les six filtres du cahier des charges (N&B, sépia, contraste,
 * saturation, vintage, froid) appliqués par le serveur avec
 * ffmpeg : catalogue identique à celui de l'éditeur, traduction
 * CSS → ffmpeg, vraie conversion de photos JPEG / PNG / WebP,
 * et champ « filtre » de POST /api/publications/photo.
 *
 * Les tests de conversion lancent le ffmpeg embarqué (ffmpeg-static,
 * installé par `npm install`) : ils sont ignorés s'il est absent.
 *
 *   npm test   (lance tous les fichiers *.test.js)
 * ============================================================
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import express from 'express';
import jwt from 'jsonwebtoken';
import ffmpegStatic from 'ffmpeg-static';

import { ouvrirBase } from './src/bdd/connexion.js';
import { installerDonneesInitiales } from './src/bdd/donnees-initiales.js';
import { creerRoutesPublication } from './src/routes/publication.routes.js';
import {
  FILTRES_PHOTO,
  listerFiltresPhoto,
  lireFiltreDemande,
  construireGrapheFiltre,
  detecterFormatImage,
  webpEstAnime,
  appliquerFiltrePhoto,
  ErreurFiltrePhoto
} from './src/services/filtres-photo.service.js';

const RACINE = path.dirname(fileURLToPath(import.meta.url));
const DOSSIER_PHOTOS = path.join(RACINE, 'src/public/uploads/temp');
const SANS_FFMPEG = ffmpegStatic && fs.existsSync(ffmpegStatic) ? false : 'ffmpeg-static introuvable (npm install)';

// ── Valeurs de référence ────────────────────────────────────
// Ce que donne le navigateur (Chromium, CanvasRenderingContext2D.filter avec la
// chaîne `css` de chaque filtre de l'éditeur) sur 16 couleurs unies : c'est
// exactement l'aperçu que voit l'utilisateur dans la page « Publier ».
const COULEURS_REFERENCE = [
  [0, 0, 0], [255, 255, 255], [128, 128, 128], [64, 64, 64],
  [255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0],
  [0, 255, 255], [255, 0, 255], [224, 172, 105], [135, 206, 235],
  [34, 139, 34], [250, 128, 114], [75, 0, 130], [210, 180, 140]
];

const ATTENDU_CHROMIUM = {
  nb: [
    [0, 0, 0], [255, 255, 255], [128, 128, 128], [60, 60, 60],
    [50, 50, 50], [184, 184, 184], [12, 12, 12], [242, 242, 242],
    [204, 204, 204], [70, 70, 70], [180, 180, 180], [196, 196, 196],
    [108, 108, 108], [154, 154, 154], [19, 19, 19], [185, 185, 185]
  ],
  sepia: [
    [0, 0, 0], [255, 255, 246], [164, 146, 114], [79, 70, 53],
    [168, 53, 34], [124, 208, 67], [28, 23, 118], [255, 255, 112],
    [159, 238, 193], [203, 82, 159], [249, 203, 131], [224, 226, 189],
    [93, 122, 56], [246, 174, 126], [62, 26, 69], [249, 210, 147]
  ],
  contraste: [
    [0, 0, 0], [255, 255, 255], [128, 128, 128], [38, 38, 38],
    [255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0],
    [0, 255, 255], [255, 0, 255], [255, 188, 86], [130, 239, 255],
    [0, 147, 0], [255, 125, 103], [57, 0, 142], [247, 201, 139]
  ],
  saturation: [
    [0, 0, 0], [255, 255, 255], [128, 128, 128], [60, 60, 60],
    [255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0],
    [0, 255, 255], [255, 0, 255], [255, 167, 34], [80, 222, 255],
    [0, 167, 0], [255, 104, 76], [119, 0, 228], [239, 179, 99]
  ],
  vintage: [
    [10, 10, 10], [255, 255, 248], [151, 142, 127], [80, 76, 69],
    [250, 27, 19], [38, 245, 11], [23, 20, 232], [255, 255, 22],
    [52, 255, 233], [255, 38, 242], [245, 189, 111], [171, 220, 221],
    [58, 142, 40], [255, 150, 119], [87, 20, 126], [234, 196, 141]
  ],
  froid: [
    [0, 0, 0], [255, 255, 255], [130, 130, 130], [60, 60, 60],
    [255, 0, 12], [11, 255, 0], [0, 0, 255], [255, 255, 0],
    [0, 255, 246], [247, 0, 255], [252, 174, 99], [123, 220, 246],
    [24, 145, 4], [255, 123, 120], [66, 0, 156], [230, 185, 139]
  ]
};

// ffmpeg calcule en entiers de 8 bits, le navigateur aussi, mais pas avec les mêmes
// arrondis : sur ces couleurs l'écart mesuré va jusqu'à 3 niveaux sur 255 (imperceptible).
const TOLERANCE = 4;

// ── Outils ──────────────────────────────────────────────────

// PNG écrit à la main : on maîtrise chaque pixel sans dépendance supplémentaire.
// `pixelDe(x, y)` renvoie [r, g, b] (ou [r, g, b, a] avec alpha).
function creerPng(largeur, hauteur, pixelDe, { alpha = false } = {}) {
  const canaux = alpha ? 4 : 3;
  const brut = Buffer.alloc((largeur * canaux + 1) * hauteur);   // chaque ligne commence par son filtre (0 = aucun)
  for (let y = 0; y < hauteur; y++) {
    for (let x = 0; x < largeur; x++) {
      const pixel = pixelDe(x, y);
      for (let k = 0; k < canaux; k++) brut[y * (largeur * canaux + 1) + 1 + x * canaux + k] = pixel[k] ?? 255;
    }
  }
  const bloc = (type, donnees) => {
    const longueur = Buffer.alloc(4);
    longueur.writeUInt32BE(donnees.length);
    const corps = Buffer.concat([Buffer.from(type, 'latin1'), donnees]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(corps));
    return Buffer.concat([longueur, corps, crc]);
  };
  const entete = Buffer.alloc(13);
  entete.writeUInt32BE(largeur, 0);
  entete.writeUInt32BE(hauteur, 4);
  entete[8] = 8;                    // 8 bits par canal
  entete[9] = alpha ? 6 : 2;        // RGBA ou RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    bloc('IHDR', entete),
    bloc('IDAT', zlib.deflateSync(brut)),
    bloc('IEND', Buffer.alloc(0))
  ]);
}

// Pixels décodés par ffmpeg (R, G, B, A à la suite), quel que soit le format du fichier.
const lirePixels = (chemin) =>
  execFileSync(ffmpegStatic, ['-v', 'error', '-i', chemin, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { maxBuffer: 1 << 26 });

const convertir = (source, destination, ...options) =>
  execFileSync(ffmpegStatic, ['-v', 'error', '-y', '-i', source, ...options, destination]);

const pixelA = (pixels, largeur, x, y) => [...pixels.subarray((y * largeur + x) * 4, (y * largeur + x) * 4 + 4)];

// Image de 4 × 4 pixels : une des 16 couleurs de référence par pixel.
const PNG_REFERENCE = creerPng(4, 4, (x, y) => COULEURS_REFERENCE[y * 4 + x]);

// Image formée de quatre aplats de 32 × 32 pixels (les JPEG et WebP sont « avec perte » :
// on lit le centre de chaque aplat plutôt que des pixels isolés).
const COULEURS_APLATS = [[224, 172, 105], [135, 206, 235], [34, 139, 34], [250, 128, 114]];
const INDEX_APLATS = COULEURS_APLATS.map((c) => COULEURS_REFERENCE.findIndex((r) => r.join() === c.join()));
const PNG_APLATS = creerPng(64, 64, (x, y) => COULEURS_APLATS[(y >= 32 ? 2 : 0) + (x >= 32 ? 1 : 0)]);
const CENTRES_APLATS = [[16, 16], [48, 16], [16, 48], [48, 48]];

// Insère l'orientation EXIF (1 à 8) dans un JPEG, comme le fait un téléphone tenu en travers.
function avecOrientationExif(jpeg, orientation) {
  const tiff = Buffer.from([
    0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 8,                          // en-tête TIFF, premier répertoire à l'octet 8
    0, 1,                                                         // une seule entrée
    0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0,           // étiquette 0x0112 (orientation), type SHORT
    0, 0, 0, 0                                                    // pas de répertoire suivant
  ]);
  const exif = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const segment = Buffer.from([0xff, 0xe1, (exif.length + 2) >> 8, (exif.length + 2) & 0xff]);
  return Buffer.concat([jpeg.subarray(0, 2), segment, exif, jpeg.subarray(2)]);
}

// ============================================================
//  CATALOGUE
// ============================================================
describe('filtres-photo.service.js - catalogue', () => {
  it('propose les six filtres du cahier des charges', () => {
    assert.deepEqual(FILTRES_PHOTO.map((f) => f.id), ['nb', 'sepia', 'contraste', 'saturation', 'vintage', 'froid']);
  });

  it('décrit chaque filtre : nom, description et étapes', () => {
    for (const filtre of FILTRES_PHOTO) {
      assert.ok(filtre.nom && filtre.description, `${filtre.id} : nom et description`);
      assert.ok(filtre.etapes.length > 0, `${filtre.id} : au moins une étape`);
      for (const { fonction, valeur } of filtre.etapes) {
        assert.equal(typeof fonction, 'string');
        assert.ok(Number.isFinite(valeur), `${filtre.id} : ${fonction}(${valeur})`);
      }
    }
  });

  it('listerFiltresPhoto donne id, nom et description, sans le détail des étapes', () => {
    const liste = listerFiltresPhoto();
    assert.equal(liste.length, 6);
    for (const filtre of liste) assert.deepEqual(Object.keys(filtre), ['id', 'nom', 'description']);
  });

  it('reste identique aux filtres de l’éditeur de la page Publier (mêmes identifiants, noms et réglages)', () => {
    const source = fs.readFileSync(path.join(RACINE, 'src/interface/editeur-image.js'), 'utf8');
    const { FILTRES_IMAGE } = vm.runInNewContext(`${source};({ FILTRES_IMAGE })`, {});
    const editeur = JSON.parse(JSON.stringify(FILTRES_IMAGE)).filter((f) => f.id !== 'aucun');

    // « sepia(.7) saturate(1.3) » → [{ fonction: 'sepia', valeur: 0.7 }, …]
    const lireCss = (css) => [...css.matchAll(/([a-z-]+)\(\s*(-?[\d.]+)(?:deg)?\s*\)/g)]
      .map(([, fonction, valeur]) => ({ fonction, valeur: parseFloat(valeur) }));

    assert.deepEqual(FILTRES_PHOTO.map((f) => f.id), editeur.map((f) => f.id));
    for (const filtre of editeur) {
      const serveur = FILTRES_PHOTO.find((f) => f.id === filtre.id);
      assert.equal(serveur.nom, filtre.nom, `${filtre.id} : nom`);
      assert.deepEqual(JSON.parse(JSON.stringify(serveur.etapes)), lireCss(filtre.css), `${filtre.id} : réglages`);
    }
  });
});

// ============================================================
//  CHAMP « filtre » DE LA REQUÊTE
// ============================================================
describe('filtres-photo.service.js - lireFiltreDemande', () => {
  it('ne demande aucun filtre si le champ est absent, vide ou « aucun »', () => {
    for (const valeur of [undefined, null, '', '   ', 'aucun', 'AUCUN']) {
      assert.equal(lireFiltreDemande(valeur), null, JSON.stringify(valeur));
    }
  });

  it('reconnaît un filtre sans tenir compte de la casse, des espaces ni des accents', () => {
    for (const valeur of ['sepia', 'Sepia', ' SÉPIA ', 'sépia']) assert.equal(lireFiltreDemande(valeur), 'sepia');
    assert.equal(lireFiltreDemande('nb'), 'nb');
  });

  it('refuse un filtre inconnu (400) et liste ceux qui existent', () => {
    assert.throws(() => lireFiltreDemande('arc-en-ciel'), (e) =>
      e instanceof ErreurFiltrePhoto && e.statut === 400 && /nb, sepia, contraste, saturation, vintage, froid/.test(e.message));
  });

  it('refuse les valeurs qui ne sont pas du texte et les noms hérités de Object', () => {
    for (const valeur of [['nb', 'sepia'], { id: 'nb' }, 42, true, 'constructor', '__proto__', 'toString']) {
      assert.throws(() => lireFiltreDemande(valeur), ErreurFiltrePhoto, JSON.stringify(valeur));
    }
  });
});

// ============================================================
//  TRADUCTION CSS → FFMPEG
// ============================================================
describe('filtres-photo.service.js - construireGrapheFiltre', () => {
  it('commence par passer l’image en RGBA (la transparence est conservée)', () => {
    assert.ok(construireGrapheFiltre([]).startsWith('format=rgba'));
    assert.equal(construireGrapheFiltre([]), 'format=rgba');
  });

  it('traduit contrast() et brightness() en table de correspondance affine', () => {
    assert.equal(
      construireGrapheFiltre([{ fonction: 'contrast', valeur: 1.4 }]),
      "format=rgba,lutrgb=r='val*1.4-51':g='val*1.4-51':b='val*1.4-51'"
    );
    assert.equal(
      construireGrapheFiltre([{ fonction: 'brightness', valeur: 1.05 }]),
      "format=rgba,lutrgb=r='val*1.05+0':g='val*1.05+0':b='val*1.05+0'"
    );
    // contrast(0.92) éclaircit légèrement les ombres : décalage positif
    assert.match(construireGrapheFiltre([{ fonction: 'contrast', valeur: 0.92 }]), /val\*0\.92\+10\.2/);
  });

  it('traduit grayscale(), sepia(), saturate() et hue-rotate() en matrice de canaux', () => {
    for (const [fonction, valeur] of [['grayscale', 1], ['sepia', 0.7], ['saturate', 1.9], ['hue-rotate', -6]]) {
      const graphe = construireGrapheFiltre([{ fonction, valeur }]);
      assert.match(graphe, /colorchannelmixer=rr=[-\d.]+:rg=[-\d.]+:rb=[-\d.]+:gr=[-\d.]+:gg=[-\d.]+:gb=[-\d.]+:br=[-\d.]+:bg=[-\d.]+:bb=[-\d.]+$/, fonction);
    }
  });

  it('grayscale(1) donne la luminance (0,2126 / 0,7152 / 0,0722) sur les trois lignes', () => {
    assert.equal(
      construireGrapheFiltre([{ fonction: 'grayscale', valeur: 1 }]),
      'format=rgba,colorchannelmixer=rr=0.2126:rg=0.7152:rb=0.0722:gr=0.2126:gg=0.7152:gb=0.0722:br=0.2126:bg=0.7152:bb=0.0722'
    );
  });

  it('enchaîne les étapes dans l’ordre de la chaîne CSS', () => {
    const graphe = construireGrapheFiltre(FILTRES_PHOTO.find((f) => f.id === 'vintage').etapes);
    const ordre = graphe.split(',').filter((p) => /^(lutrgb|colorchannelmixer)/.test(p)).map((p) => p.split('=')[0]);
    // sepia, contrast, brightness, saturate
    assert.deepEqual(ordre, ['colorchannelmixer', 'lutrgb', 'lutrgb', 'colorchannelmixer']);
  });

  it('n’écrit jamais de notation scientifique (illisible pour ffmpeg)', () => {
    for (const filtre of FILTRES_PHOTO) assert.doesNotMatch(construireGrapheFiltre(filtre.etapes), /\de[-+]?\d/i, filtre.id);
  });

  it('refuse une fonction qu’il ne sait pas traduire', () => {
    assert.throws(() => construireGrapheFiltre([{ fonction: 'blur', valeur: 4 }]), /non prise en charge/);
  });
});

// ============================================================
//  RECONNAISSANCE DU FORMAT
// ============================================================
describe('filtres-photo.service.js - detecterFormatImage', () => {
  const octets = (...valeurs) => Buffer.from(valeurs);

  it('reconnaît JPEG, PNG, WebP et GIF d’après les premiers octets', () => {
    assert.equal(detecterFormatImage(octets(0xff, 0xd8, 0xff, 0xe0, 0, 16)), 'jpeg');
    assert.equal(detecterFormatImage(PNG_REFERENCE.subarray(0, 32)), 'png');
    assert.equal(detecterFormatImage(Buffer.from('RIFF\x24\0\0\0WEBPVP8 ', 'latin1')), 'webp');
    assert.equal(detecterFormatImage(Buffer.from('GIF89a\x01\0\x01\0', 'latin1')), 'gif');
  });

  it('ne reconnaît ni un SVG, ni du texte, ni un fichier vide', () => {
    assert.equal(detecterFormatImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), null);
    assert.equal(detecterFormatImage(Buffer.from('#EXTM3U\n#EXT-X-VERSION:3\n')), null);
    assert.equal(detecterFormatImage(Buffer.alloc(0)), null);
  });

  it('ne se laisse pas tromper par un RIFF qui n’est pas du WebP', () => {
    assert.equal(detecterFormatImage(Buffer.from('RIFF\x24\0\0\0WAVEfmt ', 'latin1')), null);
  });

  it('repère un WebP animé grâce au drapeau du chunk VP8X', () => {
    const entete = (drapeaux) => {
      const b = Buffer.alloc(32);
      b.write('RIFF', 0, 'latin1'); b.write('WEBP', 8, 'latin1'); b.write('VP8X', 12, 'latin1');
      b[20] = drapeaux;
      return b;
    };
    assert.equal(webpEstAnime(entete(0x02)), true);
    assert.equal(webpEstAnime(entete(0x12)), true);
    assert.equal(webpEstAnime(entete(0x10)), false);   // WebP étendu mais fixe (ICC)
    assert.equal(webpEstAnime(Buffer.from('RIFF\x24\0\0\0WEBPVP8 \0\0\0\0\0\0\0\0\0\0\0\0', 'latin1')), false);
  });
});

// ============================================================
//  APPLICATION DU FILTRE - vrai ffmpeg
// ============================================================
describe('filtres-photo.service.js - appliquerFiltrePhoto', { skip: SANS_FFMPEG }, () => {
  let dossier;
  before(() => { dossier = fs.mkdtempSync(path.join(os.tmpdir(), 'hesstagram-filtres-')); });
  after(() => { fs.rmSync(dossier, { recursive: true, force: true }); });

  const ecrire = (nom, octets) => {
    const chemin = path.join(dossier, nom);
    fs.writeFileSync(chemin, octets);
    return chemin;
  };
  const fichiersDuDossier = () => fs.readdirSync(dossier).sort();

  for (const filtre of FILTRES_PHOTO) {
    it(`« ${filtre.id} » donne les mêmes couleurs que l’aperçu de l’éditeur`, async () => {
      const source = ecrire(`reference-${filtre.id}.png`, PNG_REFERENCE);
      const resultat = await appliquerFiltrePhoto(source, filtre.id);
      const pixels = lirePixels(resultat.chemin);
      COULEURS_REFERENCE.forEach((couleur, i) => {
        const [r, g, b, a] = pixelA(pixels, 4, i % 4, Math.floor(i / 4));
        const attendu = ATTENDU_CHROMIUM[filtre.id][i];
        assert.equal(a, 255);
        [r, g, b].forEach((valeur, k) => assert.ok(
          Math.abs(valeur - attendu[k]) <= TOLERANCE,
          `${filtre.id} sur rgb(${couleur}) : obtenu ${[r, g, b]}, attendu ${attendu}`
        ));
      });
    });
  }

  it('écrit le résultat à côté de la photo, sans toucher à la photo d’origine', async () => {
    const source = ecrire('origine.png', PNG_REFERENCE);
    const avant = fs.readFileSync(source);
    const resultat = await appliquerFiltrePhoto(source, 'sepia');

    assert.equal(resultat.nomFichier, 'origine-sepia.png');
    assert.equal(resultat.chemin, path.join(dossier, 'origine-sepia.png'));
    assert.equal(resultat.typeFichier, 'image/png');
    assert.equal(resultat.taille, fs.statSync(resultat.chemin).size);
    assert.ok(resultat.taille > 0);
    assert.deepEqual(fs.readFileSync(source), avant);
  });

  it('conserve les dimensions de l’image (même impaires)', async () => {
    const source = ecrire('impaire.png', creerPng(37, 23, (x, y) => [x * 6, y * 10, 128]));
    const resultat = await appliquerFiltrePhoto(source, 'vintage');
    assert.equal(lirePixels(resultat.chemin).length, 37 * 23 * 4);
  });

  it('noir & blanc : chaque pixel a ses trois canaux égaux', async () => {
    const source = ecrire('couleurs.png', creerPng(32, 32, (x, y) => [x * 8, y * 8, (x * y) % 256]));
    const resultat = await appliquerFiltrePhoto(source, 'nb');
    const pixels = lirePixels(resultat.chemin);
    for (let i = 0; i < pixels.length; i += 4) {
      assert.ok(pixels[i] === pixels[i + 1] && pixels[i + 1] === pixels[i + 2], `pixel ${i / 4} : ${[...pixels.subarray(i, i + 3)]}`);
    }
  });

  it('conserve la transparence d’un PNG', async () => {
    const alphas = [0, 64, 128, 255];
    const source = ecrire('transparent.png', creerPng(4, 1, (x) => [255, 0, 0, alphas[x]], { alpha: true }));
    const resultat = await appliquerFiltrePhoto(source, 'sepia');
    const pixels = lirePixels(resultat.chemin);
    assert.deepEqual(alphas.map((_, x) => pixelA(pixels, 4, x, 0)[3]), alphas);
    // La partie opaque est bien filtrée : le rouge pur donne le même brun que dans l'aperçu.
    const [r, g, b] = pixelA(pixels, 4, 3, 0);
    [r, g, b].forEach((valeur, k) => assert.ok(Math.abs(valeur - ATTENDU_CHROMIUM.sepia[4][k]) <= TOLERANCE, `${[r, g, b]}`));
  });

  it('JPEG : donne un JPEG (.jpg), même si la photo s’appelait .jpeg', async () => {
    const jpeg = ecrire('aplats-source.png', PNG_APLATS);
    convertir(jpeg, path.join(dossier, 'photo.jpeg'), '-q:v', '1', '-pix_fmt', 'yuvj420p');
    const resultat = await appliquerFiltrePhoto(path.join(dossier, 'photo.jpeg'), 'sepia');

    assert.equal(resultat.nomFichier, 'photo-sepia.jpg');
    assert.equal(resultat.typeFichier, 'image/jpeg');
    assert.deepEqual([...fs.readFileSync(resultat.chemin).subarray(0, 3)], [0xff, 0xd8, 0xff]);
    const pixels = lirePixels(resultat.chemin);
    CENTRES_APLATS.forEach(([x, y], n) => {
      const obtenu = pixelA(pixels, 64, x, y).slice(0, 3);
      const attendu = ATTENDU_CHROMIUM.sepia[INDEX_APLATS[n]];
      obtenu.forEach((valeur, k) => assert.ok(Math.abs(valeur - attendu[k]) <= 8, `aplat ${n} : obtenu ${obtenu}, attendu ${attendu}`));
    });
  });

  it('WebP : donne un WebP (.webp)', async () => {
    const png = ecrire('aplats-webp.png', PNG_APLATS);
    convertir(png, path.join(dossier, 'photo.webp'), '-c:v', 'libwebp', '-lossless', '1');
    const resultat = await appliquerFiltrePhoto(path.join(dossier, 'photo.webp'), 'contraste');

    assert.equal(resultat.nomFichier, 'photo-contraste.webp');
    assert.equal(resultat.typeFichier, 'image/webp');
    const debut = fs.readFileSync(resultat.chemin).subarray(0, 12);
    assert.equal(debut.subarray(0, 4).toString('latin1'), 'RIFF');
    assert.equal(debut.subarray(8, 12).toString('latin1'), 'WEBP');
    const pixels = lirePixels(resultat.chemin);
    CENTRES_APLATS.forEach(([x, y], n) => {
      const obtenu = pixelA(pixels, 64, x, y).slice(0, 3);
      const attendu = ATTENDU_CHROMIUM.contraste[INDEX_APLATS[n]];
      obtenu.forEach((valeur, k) => assert.ok(Math.abs(valeur - attendu[k]) <= 8, `aplat ${n} : obtenu ${obtenu}, attendu ${attendu}`));
    });
  });

  it('lit le contenu, pas l’extension : un PNG enregistré en .jpg (ou un JPEG sans extension) est filtré', async () => {
    const png = ecrire('vrai.png', PNG_APLATS);
    convertir(png, path.join(dossier, 'vrai.jpg'), '-q:v', '1', '-pix_fmt', 'yuvj420p');
    convertir(png, path.join(dossier, 'vrai.webp'), '-c:v', 'libwebp', '-lossless', '1');
    const attendus = [
      // [nom sous lequel la photo est enregistrée, vrai fichier, format de sortie]
      ['png-nomme.jpg', 'vrai.png', '.png', 'image/png'],
      ['jpeg-nomme.png', 'vrai.jpg', '.jpg', 'image/jpeg'],
      ['webp-nomme.jpg', 'vrai.webp', '.webp', 'image/webp'],
      ['jpeg-sans-extension', 'vrai.jpg', '.jpg', 'image/jpeg'],
      ['jpeg-nomme.exe', 'vrai.jpg', '.jpg', 'image/jpeg']
    ];
    for (const [nom, vrai, extension, type] of attendus) {
      fs.copyFileSync(path.join(dossier, vrai), path.join(dossier, nom));
      const resultat = await appliquerFiltrePhoto(path.join(dossier, nom), 'nb');
      assert.equal(resultat.typeFichier, type, nom);
      assert.equal(path.extname(resultat.nomFichier), extension, nom);
      assert.equal(lirePixels(resultat.chemin).length, 64 * 64 * 4, nom);
    }
  });

  it('refuse une image plus grande que la limite de pixels (400)', async () => {
    const source = ecrire('grande.png', PNG_APLATS);   // 64 × 64 = 4096 pixels
    await assert.rejects(appliquerFiltrePhoto(source, 'nb', { pixelsMax: 1000 }), (e) =>
      e instanceof ErreurFiltrePhoto && e.statut === 400 && /trop grande/.test(e.message));
    assert.equal((await appliquerFiltrePhoto(source, 'nb', { pixelsMax: 4096 })).taille > 0, true);
    assert.equal(fichiersDuDossier().filter((n) => n.startsWith('grande-')).length, 1, 'un seul fichier de sortie : celui de l’essai réussi');
  });

  it('respecte l’orientation EXIF d’une photo de téléphone (la sortie est remise à l’endroit)', async () => {
    // 24 × 12 : rouge | vert en haut, bleu | jaune en bas
    const png = ecrire('orientation.png', creerPng(24, 12, (x, y) => [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0]][(y >= 6 ? 2 : 0) + (x >= 12 ? 1 : 0)]));
    convertir(png, path.join(dossier, 'base.jpg'), '-q:v', '1', '-pix_fmt', 'yuvj420p');
    const base = fs.readFileSync(path.join(dossier, 'base.jpg'));
    const lettre = ([r, g, b]) => (r > 128 ? (g > 128 ? 'J' : 'R') : (g > 128 ? 'V' : 'B'));   // R, V, B, J(aune)
    const coins = (pixels, largeur, hauteur) => [[2, 2], [largeur - 3, 2], [2, hauteur - 3], [largeur - 3, hauteur - 3]]
      .map(([x, y]) => lettre(pixelA(pixels, largeur, x, y))).join('');

    // Orientation 1 (normale) : rien ne bouge.
    ecrire('o1.jpg', avecOrientationExif(base, 1));
    assert.equal(coins(lirePixels((await appliquerFiltrePhoto(path.join(dossier, 'o1.jpg'), 'contraste')).chemin), 24, 12), 'RVBJ');

    // Orientation 6 (téléphone tourné de 90° vers la droite) : l'image est 12 × 24, le bas-gauche passe en haut-gauche.
    ecrire('o6.jpg', avecOrientationExif(base, 6));
    const r6 = await appliquerFiltrePhoto(path.join(dossier, 'o6.jpg'), 'contraste');
    assert.equal(lirePixels(r6.chemin).length, 12 * 24 * 4);
    assert.equal(coins(lirePixels(r6.chemin), 12, 24), 'BRJV');
  });

  it('refuse un GIF, un SVG et tout fichier qui n’est pas une photo JPEG, PNG ou WebP (400)', async () => {
    const fichiers = {
      'anime.gif': Buffer.from('GIF89a\x01\0\x01\0\x80\0\0\0\0\0\xff\xff\xff!\xf9\x04\x01\0\0\0\0,\0\0\0\0\x01\0\x01\0\0\x02\x02D\x01\0;', 'latin1'),
      'dessin.svg': Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>'),
      'liste.jpg': Buffer.from('#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:1,\nfile:///etc/hostname\n')
    };
    for (const [nom, octets] of Object.entries(fichiers)) {
      const avant = fichiersDuDossier();
      await assert.rejects(appliquerFiltrePhoto(ecrire(nom, octets), 'nb'), (e) =>
        e instanceof ErreurFiltrePhoto && e.statut === 400 && /JPEG, PNG et WebP/.test(e.message), nom);
      assert.deepEqual(fichiersDuDossier(), [...avant, nom].sort(), `${nom} : aucun fichier de sortie`);
    }
  });

  it('refuse un WebP animé (400)', async () => {
    const entete = Buffer.alloc(32);
    entete.write('RIFF', 0, 'latin1'); entete.write('WEBP', 8, 'latin1'); entete.write('VP8X', 12, 'latin1');
    entete[20] = 0x02;
    await assert.rejects(appliquerFiltrePhoto(ecrire('anime.webp', entete), 'nb'), (e) =>
      e instanceof ErreurFiltrePhoto && e.statut === 400 && /animées/.test(e.message));
  });

  it('refuse une image abîmée (400) sans laisser de fichier de sortie', async () => {
    const abimee = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 0x5a)]);
    const avant = fichiersDuDossier();
    await assert.rejects(appliquerFiltrePhoto(ecrire('abimee.jpg', abimee), 'nb'), (e) =>
      e instanceof ErreurFiltrePhoto && e.statut === 400 && /illisible/.test(e.message));
    assert.deepEqual(fichiersDuDossier(), [...avant, 'abimee.jpg'].sort());
  });

  it('refuse un filtre inconnu (400) avant de toucher au fichier', async () => {
    const source = ecrire('inconnu.png', PNG_REFERENCE);
    const avant = fichiersDuDossier();
    await assert.rejects(appliquerFiltrePhoto(source, 'arc-en-ciel'), (e) => e instanceof ErreurFiltrePhoto && e.statut === 400);
    assert.deepEqual(fichiersDuDossier(), avant);
  });
});

// ============================================================
//  ROUTE - POST /api/publications/photo (champ « filtre »)
// ============================================================
describe('POST /api/publications/photo - champ « filtre »', { skip: SANS_FFMPEG }, () => {
  let db, serveur, base, token, fichiersCrees;
  const lister = () => new Set(fs.readdirSync(DOSSIER_PHOTOS));
  const nouveaux = (avant) => [...lister()].filter((nom) => !avant.has(nom));

  before(async () => {
    db = ouvrirBase(':memory:');
    installerDonneesInitiales(db, { avecDemonstration: false, silencieux: true });
    const { lastInsertRowid } = db
      .prepare('INSERT INTO utilisateur (nom, mdp, date, role, banni) VALUES (?, ?, ?, ?, 0)')
      .run('photographe', 'hash-de-test', new Date().toISOString(), 'user');
    token = jwt.sign({ id: Number(lastInsertRowid), nom: 'photographe', role: 'user' }, 'secret-de-test');   // verifierToken décode sans vérifier

    const app = express();
    app.use('/api/publications', creerRoutesPublication(db));
    serveur = app.listen(0);
    await new Promise((resolve) => serveur.once('listening', resolve));
    base = `http://127.0.0.1:${serveur.address().port}`;
    fichiersCrees = new Set();
  });

  after(() => {
    // Efface les photos que les tests ont publiées dans uploads/temp.
    for (const { nom_fichier: nom } of db.prepare('SELECT nom_fichier FROM publication').all()) {
      fs.rmSync(path.join(DOSSIER_PHOTOS, path.basename(nom)), { force: true });
    }
    for (const nom of fichiersCrees) fs.rmSync(path.join(DOSSIER_PHOTOS, nom), { force: true });
    serveur.closeAllConnections?.();
    serveur.close();
    db.close();
  });

  async function envoyer({ octets, nom = 'photo.png', type = 'image/png', champs = {}, avecToken = true }) {
    const formulaire = new FormData();
    if (octets) formulaire.append('photo', new Blob([octets], { type }), nom);
    for (const [cle, valeur] of Object.entries(champs)) formulaire.append(cle, valeur);
    const reponse = await fetch(`${base}/api/publications/photo`, {
      method: 'POST',
      headers: avecToken ? { Authorization: `Bearer ${token}` } : {},
      body: formulaire
    });
    return { statut: reponse.status, corps: await reponse.json() };
  }

  const dernierePublication = () => db.prepare('SELECT * FROM publication ORDER BY id DESC LIMIT 1').get();
  const nbPublications = () => db.prepare('SELECT COUNT(*) AS n FROM publication').get().n;

  // Vérifie qu'une requête refusée n'a laissé aucun fichier dans uploads/temp.
  async function refusee(requete, statutAttendu, motif) {
    const avant = lister();
    const publications = nbPublications();
    const { statut, corps } = await requete();
    const orphelins = nouveaux(avant);
    orphelins.forEach((nom) => fichiersCrees.add(nom));
    assert.equal(statut, statutAttendu, JSON.stringify(corps));
    assert.equal(corps.success, false);
    assert.match(corps.message, motif);
    assert.equal(nbPublications(), publications, 'rien n’est publié');
    assert.deepEqual(orphelins, [], 'aucun fichier ne reste dans uploads/temp');
  }

  it('GET /filtres liste les six filtres', async () => {
    const reponse = await fetch(`${base}/api/publications/filtres`);
    const corps = await reponse.json();
    assert.equal(reponse.status, 200);
    assert.equal(corps.success, true);
    assert.deepEqual(corps.filtres.map((f) => f.id), ['nb', 'sepia', 'contraste', 'saturation', 'vintage', 'froid']);
    assert.ok(corps.filtres.every((f) => f.nom && f.description && !('etapes' in f)));
  });

  it('sans le champ « filtre », la photo est publiée telle quelle (comportement inchangé)', async () => {
    const { statut, corps } = await envoyer({ octets: PNG_REFERENCE, champs: { description: 'Sans filtre' } });
    assert.equal(statut, 201);
    assert.equal(corps.success, true);
    assert.ok(corps.publication.lastInsertRowid, 'même forme de réponse qu’avant');

    const publication = dernierePublication();
    assert.equal(publication.type_fichier, 'image/png');
    assert.doesNotMatch(publication.nom_fichier, /-(nb|sepia|contraste|saturation|vintage|froid)\./);
    assert.deepEqual(fs.readFileSync(path.join(DOSSIER_PHOTOS, publication.nom_fichier)), PNG_REFERENCE);
  });

  it('« aucun » équivaut à pas de filtre', async () => {
    const { statut } = await envoyer({ octets: PNG_REFERENCE, champs: { filtre: 'aucun' } });
    assert.equal(statut, 201);
    assert.deepEqual(fs.readFileSync(path.join(DOSSIER_PHOTOS, dernierePublication().nom_fichier)), PNG_REFERENCE);
  });

  it('avec un filtre, publie la photo filtrée et efface la photo reçue', async () => {
    const avant = lister();
    const { statut, corps } = await envoyer({ octets: PNG_REFERENCE, champs: { description: 'Filtrée', filtre: 'sepia' } });
    assert.equal(statut, 201, JSON.stringify(corps));
    assert.equal(corps.success, true);

    const publication = dernierePublication();
    assert.equal(publication.description, 'Filtrée');
    assert.equal(publication.type_fichier, 'image/png');
    assert.match(publication.nom_fichier, /-sepia\.png$/);
    assert.deepEqual(nouveaux(avant), [publication.nom_fichier], 'un seul fichier : la photo filtrée');

    // Le fichier publié est la photo filtrée : rouge pur → brun sépia, comme dans l'aperçu.
    const pixels = lirePixels(path.join(DOSSIER_PHOTOS, publication.nom_fichier));
    const [r, g, b] = pixelA(pixels, 4, 0, 1);   // 5ᵉ couleur de référence : rouge pur
    [r, g, b].forEach((valeur, k) => assert.ok(Math.abs(valeur - ATTENDU_CHROMIUM.sepia[4][k]) <= TOLERANCE, `${[r, g, b]}`));
  });

  it('accepte le filtre quel que soit le format : JPEG et WebP gardent leur format', async () => {
    const dossier = fs.mkdtempSync(path.join(os.tmpdir(), 'hesstagram-route-'));
    try {
      fs.writeFileSync(path.join(dossier, 'a.png'), PNG_APLATS);
      convertir(path.join(dossier, 'a.png'), path.join(dossier, 'a.jpg'), '-q:v', '1', '-pix_fmt', 'yuvj420p');
      convertir(path.join(dossier, 'a.png'), path.join(dossier, 'a.webp'), '-c:v', 'libwebp', '-lossless', '1');

      const jpeg = await envoyer({ octets: fs.readFileSync(path.join(dossier, 'a.jpg')), nom: 'IMG_0001.JPG', type: 'image/jpeg', champs: { filtre: 'nb' } });
      assert.equal(jpeg.statut, 201, JSON.stringify(jpeg.corps));
      assert.equal(dernierePublication().type_fichier, 'image/jpeg');
      assert.match(dernierePublication().nom_fichier, /-nb\.jpg$/);

      const webp = await envoyer({ octets: fs.readFileSync(path.join(dossier, 'a.webp')), nom: 'a.webp', type: 'image/webp', champs: { filtre: 'froid' } });
      assert.equal(webp.statut, 201, JSON.stringify(webp.corps));
      assert.equal(dernierePublication().type_fichier, 'image/webp');
      assert.match(dernierePublication().nom_fichier, /-froid\.webp$/);
    } finally {
      fs.rmSync(dossier, { recursive: true, force: true });
    }
  });

  it('une capture PNG enregistrée en .jpg est filtrée et publiée comme PNG', async () => {
    const { statut, corps } = await envoyer({ octets: PNG_APLATS, nom: 'capture.jpg', type: 'image/jpeg', champs: { filtre: 'vintage' } });
    assert.equal(statut, 201, JSON.stringify(corps));
    assert.equal(dernierePublication().type_fichier, 'image/png');
    assert.match(dernierePublication().nom_fichier, /-vintage\.png$/);
  });

  it('filtre inconnu : 400, rien n’est publié et le fichier reçu est effacé', async () => {
    await refusee(() => envoyer({ octets: PNG_REFERENCE, champs: { filtre: 'arc-en-ciel' } }), 400, /Filtre inconnu/);
  });

  it('GIF avec un filtre : 400, rien n’est publié et le fichier reçu est effacé', async () => {
    const gif = Buffer.from('GIF89a\x01\0\x01\0\x80\0\0\0\0\0\xff\xff\xff!\xf9\x04\x01\0\0\0\0,\0\0\0\0\x01\0\x01\0\0\x02\x02D\x01\0;', 'latin1');
    await refusee(() => envoyer({ octets: gif, nom: 'anime.gif', type: 'image/gif', champs: { filtre: 'nb' } }), 400, /JPEG, PNG et WebP/);
  });

  it('le même GIF sans filtre reste accepté (les filtres sont facultatifs)', async () => {
    const gif = Buffer.from('GIF89a\x01\0\x01\0\x80\0\0\0\0\0\xff\xff\xff!\xf9\x04\x01\0\0\0\0,\0\0\0\0\x01\0\x01\0\0\x02\x02D\x01\0;', 'latin1');
    const { statut } = await envoyer({ octets: gif, nom: 'anime.gif', type: 'image/gif' });
    assert.equal(statut, 201);
    assert.equal(dernierePublication().type_fichier, 'image/gif');
  });

  it('image abîmée avec un filtre : 400 et aucun fichier ne reste', async () => {
    const abimee = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 0x5a)]);
    await refusee(() => envoyer({ octets: abimee, nom: 'abimee.jpg', type: 'image/jpeg', champs: { filtre: 'sepia' } }), 400, /illisible/);
  });

  it('un filtre sans fichier garde la réponse habituelle (400 « Aucun fichier »)', async () => {
    const { statut, corps } = await envoyer({ champs: { filtre: 'nb' } });
    assert.equal(statut, 400);
    assert.match(corps.message, /Aucun fichier image/);
  });

  it('sans connexion : 401, la photo n’est ni reçue ni filtrée', async () => {
    const avant = lister();
    const { statut } = await envoyer({ octets: PNG_REFERENCE, champs: { filtre: 'nb' }, avecToken: false });
    assert.equal(statut, 401);
    assert.deepEqual(nouveaux(avant), []);
  });
});
