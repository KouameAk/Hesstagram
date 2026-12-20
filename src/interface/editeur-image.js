// editeur-image.js — retouche d'une photo avant publication : recadrage (rognage),
// rotation, filtres de couleur et réglages manuels (luminosité, contraste,
// saturation). Contrairement à une fenêtre modale, l'éditeur est construit
// directement DANS la page de publication (étape 2 de publier.html), à côté de la
// description : l'utilisateur voit sa photo, la retouche, écrit sa légende et publie,
// le tout sur un seul écran. Dépend de app.js (icone).
//
// Fonctionnement d'ensemble :
//   1. creerEditeurImage(conteneur, fichier) construit l'interface de retouche
//      (onglets Recadrer/Filtres/Réglages, cadre de recadrage, boutons de rotation,
//      vignettes de filtres, curseurs) à l'intérieur de `conteneur`, et branche
//      toute l'interactivité (glisser, redimensionner, pivoter, changer de filtre…).
//   2. La retouche est « vivante » : il n'y a pas de bouton « Appliquer » séparé —
//      le cadre, la rotation, le filtre et les réglages choisis à l'écran SONT
//      l'état courant à tout instant.
//   3. Au moment de publier, la page appelante appelle `editeur.obtenirFichier()`,
//      qui redessine uniquement la zone cadrée (pivotée, avec le filtre et les
//      réglages choisis) sur un <canvas> hors écran et retourne le fichier final
//      (Blob → File). Si l'utilisateur n'a rien touché, on obtient simplement une
//      copie de la photo d'origine (aucun recadrage, aucune rotation, filtre « Normal »).
//   4. `editeur.detruire()` doit être appelé quand on quitte l'édition (retour à
//      l'étape 1 pour changer de fichier) pour libérer l'URL de l'aperçu et les
//      écouteurs globaux posés sur `document` pour le glisser-déposer du cadre.
//
// Tout se passe côté navigateur : aucune requête serveur n'est nécessaire pour
// prévisualiser ou calculer la retouche, seul le résultat final (déjà recadré,
// pivoté et filtré) est envoyé au moment de la publication.
//
// Le haut de ce fichier contient des fonctions « pures » (sans accès au DOM) :
// elles sont testées dans editeur-image.test.js. L'interface vient ensuite.

// ── Filtres de couleur proposés ──
// Chaque filtre est une chaîne de fonctions CSS `filter` (grayscale, sepia, etc.).
// Cette même chaîne sert deux fois : une fois posée sur l'aperçu <img> à l'écran
// (rendu instantané par le navigateur), une fois posée sur le contexte 2D du
// <canvas> final (CanvasRenderingContext2D.filter accepte la même syntaxe que le
// CSS) : le rendu exporté est donc rigoureusement identique à l'aperçu.
const FILTRES_IMAGE = [
  { id: 'aucun', nom: 'Normal', css: 'none' },
  { id: 'nb', nom: 'Noir & blanc', css: 'grayscale(1) contrast(1.05)' },
  { id: 'sepia', nom: 'Sépia', css: 'sepia(.7) saturate(1.3) contrast(1.05)' },
  { id: 'contraste', nom: 'Contraste+', css: 'contrast(1.4) saturate(1.1)' },
  { id: 'saturation', nom: 'Saturation+', css: 'saturate(1.9) contrast(1.05)' },
  { id: 'vintage', nom: 'Vintage', css: 'sepia(.35) contrast(.92) brightness(1.05) saturate(1.35)' },
  { id: 'froid', nom: 'Froid', css: 'saturate(1.15) hue-rotate(-6deg) brightness(1.02) contrast(1.08)' }
];

// ── Réglages manuels ──
// Chaque curseur va de -100 à +100 ; 0 = photo inchangée. La valeur du curseur est
// convertie en facteur CSS : `1 + (valeur / 100) * amplitude`. Exemple pour la
// luminosité (amplitude 0,5) : -100 → brightness(0.5), 0 → inchangé, +100 → brightness(1.5).
// La saturation a une amplitude de 1 pour pouvoir aller jusqu'au noir et blanc (-100).
const REGLAGES_IMAGE = [
  { id: 'luminosite', nom: 'Luminosité', fonction: 'brightness', amplitude: 0.5 },
  { id: 'contraste', nom: 'Contraste', fonction: 'contrast', amplitude: 0.5 },
  { id: 'saturation', nom: 'Saturation', fonction: 'saturate', amplitude: 1 }
];

// Taille minimale (en pixels affichés) sous laquelle le cadre de recadrage ne peut
// pas descendre, pour éviter un cadre invisible ou un export vide.
const EDIT_TAILLE_MIN = 32;

/**
 * Assemble la chaîne `filter` finale : d'abord le filtre choisi (Sépia, Vintage…),
 * puis les réglages manuels par-dessus. Un réglage à 0 est ignoré ; sans aucun
 * filtre ni réglage, on renvoie 'none'.
 * @param {string} filtreCss chaîne CSS du filtre choisi (voir FILTRES_IMAGE)
 * @param {Object<string, number>} valeurs valeur de chaque curseur, par id de REGLAGES_IMAGE
 * @returns {string}
 */
function construireFiltreCss(filtreCss, valeurs) {
  const parties = [];
  if (filtreCss && filtreCss !== 'none') parties.push(filtreCss);
  for (const reglage of REGLAGES_IMAGE) {
    const valeur = Math.max(-100, Math.min(100, Number(valeurs && valeurs[reglage.id]) || 0));
    if (valeur === 0) continue;
    parties.push(`${reglage.fonction}(${Number((1 + (valeur / 100) * reglage.amplitude).toFixed(3))})`);
  }
  return parties.length ? parties.join(' ') : 'none';
}

/**
 * Dimensions d'une image une fois pivotée : un quart de tour (90° ou 270°)
 * échange la largeur et la hauteur, un demi-tour les laisse telles quelles.
 * @param {number} largeur largeur de l'image d'origine
 * @param {number} hauteur hauteur de l'image d'origine
 * @param {number} rotation angle en degrés, multiple de 90 (0, 90, 180, 270…)
 * @returns {{ largeur: number, hauteur: number }}
 */
function dimensionsApresRotation(largeur, hauteur, rotation) {
  return Math.abs(rotation) % 180 === 90 ? { largeur: hauteur, hauteur: largeur } : { largeur, hauteur };
}

/**
 * Taille d'affichage d'une image dans l'éditeur : réduite pour tenir dans
 * largeurMax × hauteurMax en gardant ses proportions, mais jamais agrandie
 * au-delà de sa taille réelle.
 * @returns {{ largeur: number, hauteur: number, echelle: number }} tailles en pixels entiers
 */
function tailleAffichage(largeur, hauteur, largeurMax, hauteurMax) {
  const echelle = Math.min(largeurMax / largeur, hauteurMax / hauteur, 1);
  return {
    largeur: Math.max(1, Math.round(largeur * echelle)),
    hauteur: Math.max(1, Math.round(hauteur * echelle)),
    echelle
  };
}

/**
 * Découpe une chaîne de filtre CSS en liste [nom, valeur] :
 * 'sepia(.7) hue-rotate(-6deg)' → [['sepia', 0.7], ['hue-rotate', -6]].
 * Un pourcentage est converti en nombre (120% → 1.2) ; un angle reste en degrés.
 */
function lireFiltreCss(filtreCss) {
  const motif = /([a-z-]+)\(\s*(-?(?:\d+\.?\d*|\.\d+))(deg|%)?\s*\)/g;
  const fonctions = [];
  let trouve;
  while ((trouve = motif.exec(filtreCss || ''))) {
    const nombre = parseFloat(trouve[2]);
    fonctions.push([trouve[1], trouve[3] === '%' ? nombre / 100 : nombre]);
  }
  return fonctions;
}

/**
 * Matrice 3×3 (+ décalage) d'une fonction de filtre CSS, d'après la spécification
 * « Filter Effects » du W3C. Résultat : R' = m[0]*R + m[1]*G + m[2]*B + decalage,
 * et de même pour G' (m[3..5]) et B' (m[6..8]), avec R, G, B entre 0 et 255.
 * `tronque` indique que le navigateur tronque le résultat à l'entier inférieur au
 * lieu de l'arrondir (c'est le cas de brightness et contrast dans Chrome).
 * Renvoie null pour une fonction que l'on ne sait pas calculer (ignorée).
 */
function matriceFiltre(nom, valeur) {
  const v = Math.max(0, valeur);
  switch (nom) {
    case 'brightness':
      return { m: [v, 0, 0, 0, v, 0, 0, 0, v], decalage: 0, tronque: true };
    case 'contrast':
      return { m: [v, 0, 0, 0, v, 0, 0, 0, v], decalage: 127.5 * (1 - v), tronque: true };
    case 'grayscale': {
      const a = 1 - Math.min(1, v);
      return {
        m: [0.2126 + 0.7874 * a, 0.7152 - 0.7152 * a, 0.0722 - 0.0722 * a,
          0.2126 - 0.2126 * a, 0.7152 + 0.2848 * a, 0.0722 - 0.0722 * a,
          0.2126 - 0.2126 * a, 0.7152 - 0.7152 * a, 0.0722 + 0.9278 * a],
        decalage: 0
      };
    }
    case 'sepia': {
      const a = 1 - Math.min(1, v);
      return {
        m: [0.393 + 0.607 * a, 0.769 - 0.769 * a, 0.189 - 0.189 * a,
          0.349 - 0.349 * a, 0.686 + 0.314 * a, 0.168 - 0.168 * a,
          0.272 - 0.272 * a, 0.534 - 0.534 * a, 0.131 + 0.869 * a],
        decalage: 0
      };
    }
    case 'saturate':
      return {
        m: [0.213 + 0.787 * v, 0.715 - 0.715 * v, 0.072 - 0.072 * v,
          0.213 - 0.213 * v, 0.715 + 0.285 * v, 0.072 - 0.072 * v,
          0.213 - 0.213 * v, 0.715 - 0.715 * v, 0.072 + 0.928 * v],
        decalage: 0
      };
    case 'hue-rotate': {
      const angle = (valeur * Math.PI) / 180, c = Math.cos(angle), s = Math.sin(angle);
      return {
        m: [0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928,
          0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.140, 0.072 - c * 0.072 - s * 0.283,
          0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072],
        decalage: 0
      };
    }
    default:
      return null;
  }
}

/**
 * Applique « à la main » un filtre CSS sur des pixels RGBA (tableau de
 * getImageData). Sert de solution de secours quand le navigateur ne sait pas
 * appliquer un filtre au <canvas> (CanvasRenderingContext2D.filter, absent de
 * Safari / iOS) : sans ça, la photo publiée n'aurait ni filtre ni réglages alors
 * que l'aperçu à l'écran les montre. Les fonctions s'enchaînent dans l'ordre de la
 * chaîne, comme dans le navigateur, avec un écrêtage et un passage à l'entier
 * entre chaque (le navigateur travaille lui aussi sur des pixels de 8 bits).
 * Le canal alpha (transparence) n'est jamais modifié.
 * @param {Uint8ClampedArray} pixels tableau R,G,B,A,R,G,B,A… modifié sur place
 * @param {string} filtreCss ex. 'sepia(.7) brightness(1.2)'
 * @returns {Uint8ClampedArray} le même tableau
 */
function appliquerFiltreSurPixels(pixels, filtreCss) {
  const etapes = lireFiltreCss(filtreCss).map(([nom, valeur]) => matriceFiltre(nom, valeur)).filter(Boolean);
  if (!etapes.length) return pixels;
  // Écrête entre 0 et 255 puis ramène à un entier : Chrome tronque le résultat de
  // brightness() et contrast() (+ 1e-6 pour ne pas tomber sous un entier exact à cause
  // des arrondis de calcul) et arrondit celui des autres fonctions. Reproduire ces
  // deux règles donne la même image que le navigateur à moins d'un niveau près.
  const borner = (x, tronque) => {
    const y = x < 0 ? 0 : x > 255 ? 255 : x;
    return tronque ? Math.floor(y + 1e-6) : Math.round(y);
  };
  for (let i = 0; i < pixels.length; i += 4) {
    let r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
    for (const { m, decalage, tronque } of etapes) {
      const r2 = m[0] * r + m[1] * g + m[2] * b + decalage;
      const g2 = m[3] * r + m[4] * g + m[5] * b + decalage;
      const b2 = m[6] * r + m[7] * g + m[8] * b + decalage;
      r = borner(r2, tronque); g = borner(g2, tronque); b = borner(b2, tronque);
    }
    pixels[i] = r; pixels[i + 1] = g; pixels[i + 2] = b;
  }
  return pixels;
}

/** Le navigateur sait-il appliquer `ctx.filter` sur un canvas ? (Chrome, Firefox, Edge : oui) */
function canvasSaitFiltrer() {
  return typeof CanvasRenderingContext2D !== 'undefined' && 'filter' in CanvasRenderingContext2D.prototype;
}

/**
 * Construit l'éditeur de retouche à l'intérieur de `conteneur`, pour la photo
 * `fichierSource`. `conteneur` doit déjà être visible dans la page
 * (pas de `hidden`/`display:none`) : ses dimensions servent à calculer la
 * taille d'affichage de la photo.
 * @param {HTMLElement} conteneur élément vide qui accueille l'interface de retouche
 * @param {File} fichierSource photo choisie par l'utilisateur (input type="file")
 * @returns {{ obtenirFichier: () => Promise<File>, detruire: () => void }}
 */
function creerEditeurImage(conteneur, fichierSource) {
  const urlSource = URL.createObjectURL(fichierSource);
  let filtreActif = FILTRES_IMAGE[0];
  let ratioActif = null;             // null = format « libre » ; sinon largeur / hauteur imposée
  let rotation = 0;                  // 0, 90, 180 ou 270 : quarts de tour dans le sens des aiguilles d'une montre
  const reglages = { luminosite: 0, contraste: 0, saturation: 0 };   // valeur des curseurs, de -100 à +100

  // Cadre de recadrage exprimé en pixels *affichés* (coordonnées de #edit-stage,
  // pas les pixels réels de la photo — la conversion se fait dans obtenirFichier()).
  // Il s'applique à la photo *après* rotation : c'est ce que l'on voit à l'écran.
  let rect = { x: 0, y: 0, w: 0, h: 0 };
  let stageW = 0, stageH = 0;

  conteneur.innerHTML = `
    <div class="segmented" style="margin-bottom:14px">
      <button type="button" class="active" data-edit-onglet="cadrage">${icone('recadrer')}Recadrer</button>
      <button type="button" data-edit-onglet="filtres">${icone('filtre')}Filtres</button>
      <button type="button" data-edit-onglet="reglages">${icone('curseurs')}Réglages</button>
    </div>

    <div class="edit-stage-conteneur">
      <div class="edit-stage" id="edit-stage">
        <img class="edit-image" id="edit-image" alt="Photo à retoucher">
        <div class="edit-rideau" data-rideau="haut"></div>
        <div class="edit-rideau" data-rideau="bas"></div>
        <div class="edit-rideau" data-rideau="gauche"></div>
        <div class="edit-rideau" data-rideau="droite"></div>
        <div class="edit-cadre" id="edit-cadre">
          <div class="edit-grille"></div>
          <span class="edit-poignee n" data-poignee="n"></span>
          <span class="edit-poignee s" data-poignee="s"></span>
          <span class="edit-poignee e" data-poignee="e"></span>
          <span class="edit-poignee w" data-poignee="w"></span>
          <span class="edit-poignee nw" data-poignee="nw"></span>
          <span class="edit-poignee ne" data-poignee="ne"></span>
          <span class="edit-poignee sw" data-poignee="sw"></span>
          <span class="edit-poignee se" data-poignee="se"></span>
        </div>
      </div>
    </div>

    <div class="edit-panneau" id="edit-panneau-cadrage">
      <span class="label">Format du recadrage</span>
      <div class="chips" id="edit-ratios" style="margin-top:8px">
        <button type="button" class="chip active" data-ratio="libre">Libre</button>
        <button type="button" class="chip" data-ratio="1:1">1:1</button>
        <button type="button" class="chip" data-ratio="4:5">4:5</button>
        <button type="button" class="chip" data-ratio="16:9">16:9</button>
      </div>
      <span class="label" style="display:block;margin-top:16px">Rotation</span>
      <div class="edit-rotation">
        <button type="button" class="btn btn-sm" id="edit-rotation-gauche">${icone('rotation_gauche', 'icone-sm')}90° à gauche</button>
        <button type="button" class="btn btn-sm" id="edit-rotation-droite">${icone('rotation_droite', 'icone-sm')}90° à droite</button>
      </div>
    </div>

    <div class="edit-panneau" id="edit-panneau-filtres" hidden>
      <span class="label">Filtre de couleur</span>
      <div class="edit-filtres" id="edit-filtres" style="margin-top:8px"></div>
    </div>

    <div class="edit-panneau" id="edit-panneau-reglages" hidden>
      <div class="edit-reglages-entete">
        <span class="label">Réglages manuels</span>
        <button type="button" class="btn btn-ghost btn-xs" id="edit-reglages-reinit" disabled>Réinitialiser</button>
      </div>
      ${REGLAGES_IMAGE.map(r => `
        <div class="edit-reglage">
          <label for="edit-reglage-${r.id}">${r.nom}</label>
          <input type="range" id="edit-reglage-${r.id}" data-reglage="${r.id}" min="-100" max="100" step="1" value="0">
          <output for="edit-reglage-${r.id}" id="edit-valeur-${r.id}">0</output>
        </div>`).join('')}
    </div>`;

  const stage = conteneur.querySelector('#edit-stage');
  const cadre = conteneur.querySelector('#edit-cadre');
  const image = conteneur.querySelector('#edit-image');
  const rideaux = {
    haut: conteneur.querySelector('[data-rideau="haut"]'),
    bas: conteneur.querySelector('[data-rideau="bas"]'),
    gauche: conteneur.querySelector('[data-rideau="gauche"]'),
    droite: conteneur.querySelector('[data-rideau="droite"]')
  };
  image.src = urlSource;

  // ── Onglets Recadrer / Filtres / Réglages ──
  conteneur.querySelectorAll('[data-edit-onglet]').forEach(bouton => {
    bouton.onclick = () => {
      conteneur.querySelectorAll('[data-edit-onglet]').forEach(b => b.classList.toggle('active', b === bouton));
      ['cadrage', 'filtres', 'reglages'].forEach(nom => {
        conteneur.querySelector(`#edit-panneau-${nom}`).hidden = bouton.dataset.editOnglet !== nom;
      });
    };
  });

  // Aperçu à l'écran : filtre choisi + réglages manuels, posés sur la photo entière.
  function majApercuFiltre() {
    image.style.filter = construireFiltreCss(filtreActif.css, reglages);
  }

  // ── Vignettes de filtres : une miniature par filtre, avec le filtre CSS déjà appliqué ──
  const zoneFiltres = conteneur.querySelector('#edit-filtres');
  zoneFiltres.innerHTML = FILTRES_IMAGE.map(f => `
    <button type="button" class="edit-filtre ${f.id === 'aucun' ? 'active' : ''}" data-filtre="${f.id}">
      <span class="edit-filtre-vignette" style="background-image:url('${urlSource}');filter:${f.css}"></span>
      <span>${f.nom}</span>
    </button>`).join('');
  zoneFiltres.querySelectorAll('[data-filtre]').forEach(bouton => {
    bouton.onclick = () => {
      filtreActif = FILTRES_IMAGE.find(f => f.id === bouton.dataset.filtre);
      zoneFiltres.querySelectorAll('[data-filtre]').forEach(b => b.classList.toggle('active', b === bouton));
      majApercuFiltre();
    };
  });

  // ── Réglages manuels : trois curseurs de -100 à +100 (0 = inchangé) ──
  const boutonReinit = conteneur.querySelector('#edit-reglages-reinit');
  conteneur.querySelectorAll('[data-reglage]').forEach(curseur => {
    curseur.addEventListener('input', () => {
      const id = curseur.dataset.reglage;
      reglages[id] = Number(curseur.value);
      conteneur.querySelector(`#edit-valeur-${id}`).textContent = reglages[id] > 0 ? `+${reglages[id]}` : `${reglages[id]}`;
      boutonReinit.disabled = REGLAGES_IMAGE.every(r => reglages[r.id] === 0);
      majApercuFiltre();
    });
  });
  boutonReinit.onclick = () => {
    conteneur.querySelectorAll('[data-reglage]').forEach(curseur => {
      curseur.value = 0;
      curseur.dispatchEvent(new Event('input'));
    });
  };

  // ── Rotation par quarts de tour ──
  // Pivoter change la forme de la photo affichée (une photo en paysage devient en
  // portrait) : on recalcule donc la zone d'affichage, et le cadre de recadrage
  // repart sur la photo entière (en respectant le format imposé s'il y en a un).
  function pivoter(sens) {
    if (!stageW) return;   // photo pas encore chargée : rien à pivoter
    rotation = (rotation + sens * 90 + 360) % 360;
    zoneFiltres.querySelectorAll('.edit-filtre-vignette').forEach(v => { v.style.transform = `rotate(${rotation}deg)`; });
    calculerAffichage();
  }
  conteneur.querySelector('#edit-rotation-gauche').onclick = () => pivoter(-1);
  conteneur.querySelector('#edit-rotation-droite').onclick = () => pivoter(1);

  // ── Formats de recadrage (Libre / 1:1 / 4:5 / 16:9) ──
  // En format imposé, seules les 4 poignées d'angle restent actives (voir CSS
  // `.edit-cadre.ratio-fixe`) : redimensionner un seul bord casserait le ratio.
  conteneur.querySelector('#edit-ratios').querySelectorAll('.chip').forEach(bouton => {
    bouton.onclick = () => {
      conteneur.querySelector('#edit-ratios').querySelectorAll('.chip').forEach(b => b.classList.toggle('active', b === bouton));
      if (bouton.dataset.ratio === 'libre') {
        ratioActif = null;
      } else {
        const [largeur, hauteur] = bouton.dataset.ratio.split(':').map(Number);
        ratioActif = largeur / hauteur;
      }
      cadre.classList.toggle('ratio-fixe', ratioActif !== null);
      appliquerRatioAuCadre();
    };
  });

  // Recentre un cadre respectant `ratioActif`, aussi grand que possible dans la
  // zone affichée. Appelé au choix d'un format, pas en mode « Libre ».
  function appliquerRatioAuCadre() {
    if (ratioActif === null || !stageW) { dessinerCadre(); return; }
    let largeur = stageW, hauteur = stageW / ratioActif;
    if (hauteur > stageH) { hauteur = stageH; largeur = stageH * ratioActif; }
    rect = { x: (stageW - largeur) / 2, y: (stageH - hauteur) / 2, w: largeur, h: hauteur };
    dessinerCadre();
  }

  // Reflète `rect` (le cadre de recadrage) dans le DOM : position/taille du
  // cadre lui-même, et les 4 « rideaux » qui assombrissent tout ce qui est en
  // dehors du cadre (technique des 4 rectangles, plus simple ici qu'un clip-path
  // car elle n'empêche pas les poignées de déborder légèrement du cadre).
  function dessinerCadre() {
    cadre.style.left = `${rect.x}px`;
    cadre.style.top = `${rect.y}px`;
    cadre.style.width = `${rect.w}px`;
    cadre.style.height = `${rect.h}px`;
    rideaux.haut.style.cssText = `left:0px;top:0px;width:${stageW}px;height:${rect.y}px`;
    rideaux.bas.style.cssText = `left:0px;top:${rect.y + rect.h}px;width:${stageW}px;height:${stageH - rect.y - rect.h}px`;
    rideaux.gauche.style.cssText = `left:0px;top:${rect.y}px;width:${rect.x}px;height:${rect.h}px`;
    rideaux.droite.style.cssText = `left:${rect.x + rect.w}px;top:${rect.y}px;width:${stageW - rect.x - rect.w}px;height:${rect.h}px`;
  }

  const limiter = (valeur, min, max) => Math.min(Math.max(valeur, min), max);

  // ── Déplacement et redimensionnement du cadre (souris ou tactile) ──
  // `glisse` mémorise la manipulation en cours entre pointerdown et pointerup ;
  // les écouteurs move/up sont posés sur `document` (et non sur le cadre) pour
  // continuer à suivre le pointeur même s'il sort du cadre pendant le geste.
  let glisse = null;

  cadre.addEventListener('pointerdown', e => {
    if (e.target.closest('.edit-poignee')) return;   // les poignées gèrent leur propre geste
    glisse = { type: 'deplacer', depart: { x: e.clientX, y: e.clientY }, rectDepart: { ...rect } };
    e.preventDefault();
  });

  cadre.querySelectorAll('.edit-poignee').forEach(poignee => {
    poignee.addEventListener('pointerdown', e => {
      glisse = { type: 'redimensionner', poignee: poignee.dataset.poignee, ancre: ancrePourPoignee(poignee.dataset.poignee) };
      e.preventDefault();
      e.stopPropagation();   // ne pas déclencher aussi le pointerdown du cadre (déplacement)
    });
  });

  // Le « point d'ancrage » d'une poignée est le coin ou le bord opposé, qui ne
  // bouge pas pendant le redimensionnement (ex. tirer la poignée « se » agrandit
  // le cadre depuis le coin haut-gauche, qui reste fixe).
  function ancrePourPoignee(nom) {
    const { x, y, w, h } = rect;
    return {
      nw: { x: x + w, y: y + h }, ne: { x, y: y + h }, sw: { x: x + w, y }, se: { x, y },
      n: { y: y + h }, s: { y }, e: { x }, w: { x: x + w }
    }[nom];
  }

  document.addEventListener('pointermove', surDeplacementPointeur);
  document.addEventListener('pointerup', surRelachementPointeur);

  function surDeplacementPointeur(e) {
    if (!glisse) return;
    if (glisse.type === 'deplacer') {
      const dx = e.clientX - glisse.depart.x, dy = e.clientY - glisse.depart.y;
      rect = {
        ...glisse.rectDepart,
        x: limiter(glisse.rectDepart.x + dx, 0, stageW - glisse.rectDepart.w),
        y: limiter(glisse.rectDepart.y + dy, 0, stageH - glisse.rectDepart.h)
      };
    } else {
      const stageRect = stage.getBoundingClientRect();
      const px = limiter(e.clientX - stageRect.left, 0, stageW);
      const py = limiter(e.clientY - stageRect.top, 0, stageH);
      rect = redimensionnerCadre(glisse.poignee, glisse.ancre, px, py);
    }
    dessinerCadre();
  }

  function surRelachementPointeur() { glisse = null; }

  // Calcule le nouveau cadre pendant un redimensionnement.
  // `direction` indique, pour chaque poignée, de quel côté de l'ancre se trouve
  // le point que l'utilisateur déplace (ex. « se » grandit vers la droite/bas).
  function redimensionnerCadre(nomPoignee, ancre, px, py) {
    const DIRECTIONS = { nw: [-1, -1], ne: [1, -1], sw: [-1, 1], se: [1, 1], n: [0, -1], s: [0, 1], e: [1, 0], w: [-1, 0] };
    const [dx, dy] = DIRECTIONS[nomPoignee];
    let { x, y, w, h } = rect;

    if (dx !== 0) {
      w = Math.max(EDIT_TAILLE_MIN, dx === 1 ? px - ancre.x : ancre.x - px);
      x = dx === 1 ? ancre.x : ancre.x - w;
    }
    if (dy !== 0) {
      h = Math.max(EDIT_TAILLE_MIN, dy === 1 ? py - ancre.y : ancre.y - py);
      y = dy === 1 ? ancre.y : ancre.y - h;
    }

    // Poignée d'angle + format imposé : on ajuste la dimension la moins tirée
    // pour respecter le ratio, ancrée sur le coin opposé.
    if (ratioActif && dx !== 0 && dy !== 0) {
      if (w / ratioActif > h) h = w / ratioActif; else w = h * ratioActif;
      x = dx === 1 ? ancre.x : ancre.x - w;
      y = dy === 1 ? ancre.y : ancre.y - h;
    }

    // Le cadre ne doit jamais déborder de l'image affichée.
    if (x < 0) { w += x; x = 0; }
    if (y < 0) { h += y; y = 0; }
    if (x + w > stageW) w = stageW - x;
    if (y + h > stageH) h = stageH - y;
    return { x, y, w: Math.max(EDIT_TAILLE_MIN, w), h: Math.max(EDIT_TAILLE_MIN, h) };
  }

  // ── Zone d'affichage de la photo : calculée une fois ses dimensions connues, puis
  // à chaque rotation. La photo n'est jamais agrandie au-delà de sa taille réelle,
  // et limitée à la largeur disponible dans `conteneur` puisqu'on est maintenant
  // dans la page et non plus dans une fenêtre centrée. Le cadre est remis sur la
  // photo entière (= aucun recadrage par défaut). ──
  function calculerAffichage() {
    const pivotee = dimensionsApresRotation(image.naturalWidth, image.naturalHeight, rotation);
    // `|| 560` / `|| 840` : filet de sécurité si la page n'a pas encore de mise en
    // page utilisable à cet instant précis (conteneur ou fenêtre à 0px) — sans
    // ça, le cadre se retrouverait figé à 0×0 pour le reste de l'édition.
    const taille = tailleAffichage(
      pivotee.largeur, pivotee.hauteur,
      Math.min(560, conteneur.clientWidth || 560),
      Math.min(420, (window.innerHeight || 840) * 0.5)
    );
    stageW = taille.largeur;
    stageH = taille.hauteur;
    stage.style.width = `${stageW}px`;
    stage.style.height = `${stageH}px`;

    // L'<img> garde ses proportions d'origine : c'est une rotation CSS, autour de
    // son centre, qui la couche. Pour un quart de tour, sa largeur et sa hauteur
    // sont donc échangées par rapport à la zone d'affichage.
    const quartDeTour = rotation % 180 !== 0;
    image.style.width = `${quartDeTour ? stageH : stageW}px`;
    image.style.height = `${quartDeTour ? stageW : stageH}px`;
    image.style.transform = `translate(-50%, -50%) rotate(${rotation}deg)`;

    rect = { x: 0, y: 0, w: stageW, h: stageH };
    appliquerRatioAuCadre();
  }

  // `imagePrete` permet à obtenirFichier() d'attendre que le premier calcul ait eu
  // lieu avant d'exporter.
  let resoudreImagePrete;
  const imagePrete = new Promise(resolve => { resoudreImagePrete = resolve; });
  image.onload = () => {
    calculerAffichage();
    resoudreImagePrete();
  };

  // ── Export : appelé par la page au moment de publier. On redessine uniquement
  // la zone cadrée, pivotée et avec le filtre + les réglages choisis, sur un
  // <canvas> hors écran, puis on exporte ce canvas en fichier (remplace le
  // fichier d'origine dans l'envoi). ──
  async function obtenirFichier() {
    await imagePrete;
    const largeurReelle = image.naturalWidth, hauteurReelle = image.naturalHeight;
    const pivotee = dimensionsApresRotation(largeurReelle, hauteurReelle, rotation);
    const echelleX = pivotee.largeur / stageW, echelleY = pivotee.hauteur / stageH;   // pixels affichés → pixels réels

    // Origine du cadre en pixels réels, arrondie : en l'absence de mise à l'échelle,
    // chaque pixel de la photo tombe alors exactement sur un pixel du canvas (pas de flou).
    const originX = Math.round(rect.x * echelleX), originY = Math.round(rect.y * echelleY);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(rect.w * echelleX));
    canvas.height = Math.max(1, Math.round(rect.h * echelleY));
    const ctx = canvas.getContext('2d');

    const filtre = construireFiltreCss(filtreActif.css, reglages);
    const filtreNatif = canvasSaitFiltrer();
    if (filtreNatif) ctx.filter = filtre;

    // On dessine la photo entière, pivotée autour de son centre, puis décalée pour
    // que le coin haut-gauche du cadre tombe sur le coin haut-gauche du canvas :
    // tout ce qui est hors du cadre est simplement rogné par les bords du canvas.
    ctx.translate(-originX, -originY);
    ctx.translate(pivotee.largeur / 2, pivotee.hauteur / 2);
    ctx.rotate((rotation * Math.PI) / 180);
    ctx.drawImage(image, -largeurReelle / 2, -hauteurReelle / 2);

    // Navigateur sans filtre de canvas (Safari) : on applique le filtre pixel par pixel.
    if (!filtreNatif && filtre !== 'none') {
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
      appliquerFiltreSurPixels(pixels.data, filtre);
      ctx.putImageData(pixels, 0, 0);
    }

    // Le PNG conserve la transparence, sinon on ré-encode en JPEG (plus léger).
    // Un GIF animé perdrait son animation en passant par le canvas : il est
    // donc lui aussi aplati en une seule image (limitation assumée, voir le
    // fichier valentin-filtreposte.md à la racine du projet).
    const type = fichierSource.type === 'image/png' ? 'image/png' : 'image/jpeg';
    const extension = type === 'image/png' ? 'png' : 'jpg';
    const nom = `${fichierSource.name.replace(/\.\w+$/, '')}.${extension}`;
    const blob = await new Promise(res => canvas.toBlob(res, type, 0.92));
    return new File([blob], nom, { type });
  }

  // ── Nettoyage : à appeler quand on quitte l'édition (retour à l'étape 1). ──
  function detruire() {
    document.removeEventListener('pointermove', surDeplacementPointeur);
    document.removeEventListener('pointerup', surRelachementPointeur);
    URL.revokeObjectURL(urlSource);
  }

  return { obtenirFichier, detruire };
}
