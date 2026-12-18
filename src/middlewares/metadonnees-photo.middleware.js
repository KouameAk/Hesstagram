// Retire les métadonnées (position GPS, appareil, date…) d'une photo envoyée.
// sharp réécrit l'image et ne recopie aucune métadonnée.
import sharp from 'sharp';
import fs from 'node:fs/promises';
import path from 'node:path';

const EXTENSIONS = { jpeg: '.jpg', png: '.png', webp: '.webp', gif: '.gif' };

export async function retirerMetadonnees(req, res, next) {
  if (!req.file) return next();
  const source = req.file.path;

  try {
    const original = await fs.readFile(source);
    const { format, pages } = await sharp(original).metadata();
    if (!EXTENSIONS[format]) throw new Error(`Format non accepté : ${format}`);

    let image = sharp(original, { animated: true });
    // Redresse la photo avant de perdre l'information d'orientation (pas pour les images animées).
    if (!(pages > 1)) image = image.rotate();
    const propre = await image.toFormat(format, format === 'jpeg' || format === 'webp' ? { quality: 92 } : {}).toBuffer();

    // Le fichier d'origine est remplacé, avec l'extension qui correspond à son contenu.
    const destination = source.slice(0, source.length - path.extname(source).length) + EXTENSIONS[format];
    await fs.unlink(source);
    await fs.writeFile(destination, propre);

    req.file.path = destination;
    req.file.filename = path.basename(destination);
    req.file.mimetype = `image/${format}`;
    req.file.size = propre.length;
    next();
  } catch (err) {
    console.error('[Métadonnées]', err.message);
    await fs.rm(source, { force: true });   // on ne garde jamais une photo non nettoyée
    res.status(400).json({ success: false, message: 'Image illisible ou format non accepté (JPEG, PNG, GIF ou WebP).' });
  }
}
