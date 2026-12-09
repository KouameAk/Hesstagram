/*
 * ============================================================
 *  TESTS UNITAIRES - ÉDITEUR D'IMAGE (retouche avant publication)
 * ============================================================
 * src/interface/editeur-image.js est un script de navigateur : on
 * le charge ici dans un contexte `vm` vide (sans DOM) pour tester
 * ses fonctions pures — assemblage du filtre CSS, rotation, taille
 * d'affichage, filtre appliqué pixel par pixel.
 * La partie interactive (glisser le cadre, curseurs, export du
 * canvas) se vérifie dans un navigateur.
 *
 *   npm test   (lance tous les fichiers *.test.js)
 * ============================================================
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const lire = chemin => fs.readFileSync(new URL(chemin, import.meta.url), 'utf8');

// Le script déclare ses fonctions au premier niveau, sans export : on ajoute une
// dernière expression qui les rassemble, et vm.runInNewContext la renvoie.
const editeur = vm.runInNewContext(
  `${lire('./src/interface/editeur-image.js')}
;({ FILTRES_IMAGE, REGLAGES_IMAGE, construireFiltreCss, dimensionsApresRotation, tailleAffichage,
    lireFiltreCss, matriceFiltre, appliquerFiltreSurPixels, canvasSaitFiltrer })`,
  {}
);

// Les objets créés dans le contexte vm ne sont pas du même « monde » que ceux du
// test : on les convertit en objets ordinaires avant de les comparer.
const plat = valeur => JSON.parse(JSON.stringify(valeur));

// Applique un filtre à un seul pixel RGBA et renvoie le résultat sous forme de tableau.
const filtrer = (filtreCss, ...rgba) => Array.from(editeur.appliquerFiltreSurPixels(new Uint8ClampedArray(rgba), filtreCss));

describe('Éditeur d\'image — filtre CSS final (filtre + réglages manuels)', () => {
  const aucunReglage = { luminosite: 0, contraste: 0, saturation: 0 };

  it('renvoie "none" sans filtre ni réglage', () => {
    assert.equal(editeur.construireFiltreCss('none', aucunReglage), 'none');
    assert.equal(editeur.construireFiltreCss('none', undefined), 'none');
  });

  it('garde tel quel le filtre choisi quand aucun curseur n\'est touché', () => {
    const sepia = 'sepia(.7) saturate(1.3) contrast(1.05)';
    assert.equal(editeur.construireFiltreCss(sepia, aucunReglage), sepia);
  });

  it('convertit chaque curseur (-100 à +100) en facteur CSS', () => {
    assert.equal(editeur.construireFiltreCss('none', { ...aucunReglage, luminosite: 20 }), 'brightness(1.1)');
    assert.equal(editeur.construireFiltreCss('none', { ...aucunReglage, luminosite: 100 }), 'brightness(1.5)');
    assert.equal(editeur.construireFiltreCss('none', { ...aucunReglage, luminosite: -100 }), 'brightness(0.5)');
    assert.equal(editeur.construireFiltreCss('none', { ...aucunReglage, contraste: -40 }), 'contrast(0.8)');
    assert.equal(editeur.construireFiltreCss('none', { ...aucunReglage, saturation: 50 }), 'saturate(1.5)');
    assert.equal(editeur.construireFiltreCss('none', { ...aucunReglage, saturation: -100 }), 'saturate(0)');
    assert.equal(editeur.construireFiltreCss('none', { ...aucunReglage, saturation: 100 }), 'saturate(2)');
  });

  it('pose les réglages après le filtre, dans l\'ordre luminosité, contraste, saturation', () => {
    const filtre = editeur.construireFiltreCss('sepia(.7)', { saturation: 20, contraste: -20, luminosite: 10 });
    assert.equal(filtre, 'sepia(.7) brightness(1.05) contrast(0.9) saturate(1.2)');
  });

  it('ignore les réglages à 0, hors course ou invalides', () => {
    assert.equal(editeur.construireFiltreCss('none', { luminosite: 500 }), 'brightness(1.5)');
    assert.equal(editeur.construireFiltreCss('none', { luminosite: -500 }), 'brightness(0.5)');
    assert.equal(editeur.construireFiltreCss('none', { luminosite: 'abc', contraste: null }), 'none');
  });

  it('propose trois réglages : luminosité, contraste, saturation', () => {
    assert.deepEqual(plat(editeur.REGLAGES_IMAGE).map(r => r.id), ['luminosite', 'contraste', 'saturation']);
  });
});

describe('Éditeur d\'image — rotation et taille d\'affichage', () => {
  it('échange largeur et hauteur pour un quart de tour, pas pour un demi-tour', () => {
    for (const angle of [0, 180, 360]) {
      assert.deepEqual(plat(editeur.dimensionsApresRotation(400, 300, angle)), { largeur: 400, hauteur: 300 });
    }
    for (const angle of [90, 270, -90]) {
      assert.deepEqual(plat(editeur.dimensionsApresRotation(400, 300, angle)), { largeur: 300, hauteur: 400 });
    }
  });

  it('réduit une grande photo pour qu\'elle tienne dans la zone, en gardant ses proportions', () => {
    const taille = plat(editeur.tailleAffichage(4000, 3000, 560, 420));
    assert.deepEqual([taille.largeur, taille.hauteur], [560, 420]);
    assert.equal(taille.echelle, 0.14);
  });

  it('est limitée par la hauteur pour une photo en portrait', () => {
    const taille = plat(editeur.tailleAffichage(1000, 2000, 560, 420));
    assert.deepEqual([taille.largeur, taille.hauteur], [210, 420]);
  });

  it('n\'agrandit jamais une petite photo', () => {
    const taille = plat(editeur.tailleAffichage(200, 100, 560, 420));
    assert.deepEqual([taille.largeur, taille.hauteur, taille.echelle], [200, 100, 1]);
  });

  it('garde au moins 1 pixel dans chaque dimension', () => {
    const taille = plat(editeur.tailleAffichage(5000, 2, 100, 100));
    assert.equal(taille.hauteur, 1);
  });
});

describe('Éditeur d\'image — lecture d\'une chaîne de filtre CSS', () => {
  it('extrait le nom et la valeur de chaque fonction', () => {
    assert.deepEqual(
      plat(editeur.lireFiltreCss('sepia(.7) hue-rotate(-6deg) contrast(1.05) brightness(120%)')),
      [['sepia', 0.7], ['hue-rotate', -6], ['contrast', 1.05], ['brightness', 1.2]]
    );
  });

  it('renvoie une liste vide pour "none" ou une valeur vide', () => {
    assert.deepEqual(plat(editeur.lireFiltreCss('none')), []);
    assert.deepEqual(plat(editeur.lireFiltreCss('')), []);
    assert.deepEqual(plat(editeur.lireFiltreCss(undefined)), []);
  });

  it('sait calculer toutes les fonctions utilisées par les filtres proposés', () => {
    // Garde-fou : si quelqu'un ajoute un filtre avec une fonction CSS que le calcul
    // pixel par pixel ne connaît pas, ce test échoue au lieu de laisser Safari
    // publier une photo sans le filtre affiché à l'écran.
    for (const filtre of editeur.FILTRES_IMAGE) {
      const fonctions = plat(editeur.lireFiltreCss(filtre.css));
      const attendues = filtre.css === 'none' ? 0 : (filtre.css.match(/\(/g) || []).length;
      assert.equal(fonctions.length, attendues, `filtre « ${filtre.id} » : une fonction n'a pas pu être lue`);
      for (const [nom, valeur] of fonctions) {
        assert.notEqual(editeur.matriceFiltre(nom, valeur), null, `filtre « ${filtre.id} » : fonction ${nom}() non gérée`);
      }
    }
  });
});

describe('Éditeur d\'image — filtre appliqué pixel par pixel (secours sans ctx.filter)', () => {
  it('ne change rien avec "none", une valeur vide ou une fonction inconnue', () => {
    assert.deepEqual(filtrer('none', 10, 20, 30, 255), [10, 20, 30, 255]);
    assert.deepEqual(filtrer('', 10, 20, 30, 255), [10, 20, 30, 255]);
    assert.deepEqual(filtrer('blur(2px)', 10, 20, 30, 255), [10, 20, 30, 255]);
  });

  it('brightness et contrast tronquent le résultat, les autres fonctions l\'arrondissent (comme Chrome)', () => {
    assert.deepEqual(filtrer('brightness(1.1)', 15, 15, 15, 255), [16, 16, 16, 255]);   // 16,5 → 16
    assert.deepEqual(filtrer('brightness(1.01)', 99, 99, 99, 255), [99, 99, 99, 255]);   // 99,99 → 99
    assert.deepEqual(filtrer('saturate(1)', 99, 99, 99, 255), [99, 99, 99, 255]);        // matrice : arrondi
    assert.equal(editeur.matriceFiltre('brightness', 1.2).tronque, true);
    assert.equal(editeur.matriceFiltre('contrast', 1.2).tronque, true);
    assert.notEqual(editeur.matriceFiltre('sepia', 1).tronque, true);
  });

  it('brightness : multiplie les couleurs et plafonne à 255', () => {
    assert.deepEqual(filtrer('brightness(2)', 100, 50, 200, 255), [200, 100, 255, 255]);
    assert.deepEqual(filtrer('brightness(0.5)', 100, 50, 200, 255), [50, 25, 100, 255]);
    assert.deepEqual(filtrer('brightness(1)', 100, 50, 200, 255), [100, 50, 200, 255]);
  });

  it('contrast : 0 ramène tout au gris moyen, 1 ne change rien', () => {
    assert.deepEqual(filtrer('contrast(0)', 10, 120, 250, 255), [127, 127, 127, 255]);   // 127,5 tronqué, comme Chrome
    assert.deepEqual(filtrer('contrast(1)', 10, 120, 250, 255), [10, 120, 250, 255]);
    assert.deepEqual(filtrer('contrast(1.5)', 100, 200, 10, 255), [86, 236, 0, 255]);
  });

  it('grayscale(1) donne un gris de même luminosité (formule du W3C)', () => {
    assert.deepEqual(filtrer('grayscale(1)', 255, 0, 0, 255), [54, 54, 54, 255]);
    assert.deepEqual(filtrer('grayscale(1)', 255, 255, 255, 255), [255, 255, 255, 255]);
    assert.deepEqual(filtrer('grayscale(0)', 12, 34, 56, 255), [12, 34, 56, 255]);
  });

  it('saturate(0) désature, saturate(1) ne change rien', () => {
    assert.deepEqual(filtrer('saturate(0)', 255, 0, 0, 255), [54, 54, 54, 255]);
    assert.deepEqual(filtrer('saturate(1)', 255, 0, 0, 255), [255, 0, 0, 255]);
  });

  it('sepia(1) donne un blanc légèrement jaune', () => {
    assert.deepEqual(filtrer('sepia(1)', 255, 255, 255, 255), [255, 255, 239, 255]);
  });

  it('hue-rotate(0deg) ne change rien', () => {
    assert.deepEqual(filtrer('hue-rotate(0deg)', 40, 90, 160, 255), [40, 90, 160, 255]);
  });

  it('hue-rotate(120deg) fait passer le rouge au vert', () => {
    const [r, g, b] = filtrer('hue-rotate(120deg)', 255, 0, 0, 255);
    assert.ok(g > r && g > b, `le vert devrait dominer, obtenu ${[r, g, b]}`);
  });

  it('enchaîne les fonctions dans l\'ordre, en plafonnant entre chacune comme le navigateur', () => {
    // 200 → 400 (plafonné à 255) → 127,5 (tronqué à 127) ; sans plafonnement intermédiaire on obtiendrait 200.
    assert.deepEqual(filtrer('brightness(2) brightness(.5)', 200, 100, 50, 255), [127, 100, 50, 255]);
  });

  it('ne modifie jamais la transparence', () => {
    const [r, g, b, alpha] = filtrer('grayscale(1) brightness(1.5)', 200, 100, 50, 128);
    assert.equal(alpha, 128);
    assert.ok(r === g && g === b, 'un gris a trois canaux identiques');
  });

  it('traite plusieurs pixels et renvoie le même tableau, modifié sur place', () => {
    const pixels = new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 255, 255]);
    const resultat = editeur.appliquerFiltreSurPixels(pixels, 'grayscale(1)');
    assert.equal(resultat, pixels);
    assert.deepEqual(Array.from(pixels), [54, 54, 54, 255, 18, 18, 18, 255]);
  });

  it('canvasSaitFiltrer() répond false (sans erreur) hors navigateur', () => {
    assert.equal(editeur.canvasSaitFiltrer(), false);
  });
});

describe('Éditeur d\'image — intégration à l\'interface', () => {
  it('chaque icône utilisée par l\'éditeur existe dans le dictionnaire ICONES de app.js', () => {
    const bloc = lire('./src/interface/app.js').match(/const ICONES = \{([\s\S]*?)\n\};/);
    assert.ok(bloc, 'dictionnaire ICONES introuvable dans app.js');
    const icones = Object.keys(vm.runInNewContext(`({${bloc[1]}})`));
    const utilisees = [...lire('./src/interface/editeur-image.js').matchAll(/icone\('([a-z_]+)'/g)].map(m => m[1]);
    assert.ok(utilisees.length >= 5, 'aucune icône détectée dans l\'éditeur');
    for (const nom of new Set(utilisees)) {
      assert.ok(icones.includes(nom), `icône « ${nom} » absente de ICONES`);
    }
  });

  it('la page de publication charge bien le script de l\'éditeur', () => {
    assert.match(lire('./src/interface/publier.html'), /<script src="\/editeur-image\.js"><\/script>/);
  });
});
