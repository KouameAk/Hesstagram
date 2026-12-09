import fs from 'node:fs';
import { appliquerFiltrePhoto, lireFiltreDemande, ErreurFiltrePhoto } from '../services/filtres-photo.service.js';

const effacer = (chemin) => fs.promises.unlink(chemin).catch(() => {});

// À placer après traiterUploadPhoto sur POST /api/publications/photo.
//
// Champ facultatif « filtre » du formulaire (nb, sepia, contraste, saturation,
// vintage, froid ; liste complète : GET /api/publications/filtres). Sans ce champ,
// ou avec « aucun », la photo est publiée telle quelle. Sinon le filtre est appliqué
// par le serveur : le fichier filtré remplace celui qui vient d'être reçu dans
// req.file, et la route publie ensuite ce fichier comme n'importe quelle photo.
//
// Si le filtre est refusé, le fichier reçu est effacé (aucun fichier orphelin dans
// uploads/temp) et la réponse est un JSON { success: false, message }.
export async function traiterFiltrePhoto(req, res, next) {
  let resultat;
  try {
    const idFiltre = lireFiltreDemande(req.body?.filtre);
    if (!idFiltre || !req.file) return next();
    resultat = await appliquerFiltrePhoto(req.file.path, idFiltre);
  } catch (err) {
    if (req.file) await effacer(req.file.path);
    if (err instanceof ErreurFiltrePhoto) {
      return res.status(err.statut).json({ success: false, message: err.message });
    }
    console.error('[Filtre Photo] Erreur:', err);
    return res.status(500).json({ success: false, message: 'Erreur interne au serveur lors de l’application du filtre.' });
  }

  // Le fichier filtré prend la place du fichier reçu : la route n'a rien à changer.
  const original = req.file.path;
  req.file.filename = resultat.nomFichier;
  req.file.path = resultat.chemin;
  req.file.mimetype = resultat.typeFichier;
  req.file.size = resultat.taille;
  await effacer(original);
  next();
}
