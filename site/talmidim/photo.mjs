// קבצים בדפדפן: הקטנת תמונה לפני ההעלאה (עד 1200 פיקסלים, JPEG), וקריאת קובץ כ־data URL.

export function fileToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('read'));
    reader.readAsDataURL(blob);
  });
}

async function decode(file) {
  // createImageBitmap מכבד את כיוון הצילום (EXIF). דפדפן ישן: אלמנט img רגיל.
  if (typeof createImageBitmap === 'function') {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { /* ננסה בדרך השנייה */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return img;
  } finally { URL.revokeObjectURL(url); }
}

/**
 * תמונה מוכנה להעלאה: מוקטנת כך שהצלע הארוכה עד max פיקסלים, JPEG, ובגודל שהשרת מקבל.
 * @returns {Promise<{ dataUrl: string, blob: Blob }>} זורק Error כשהקובץ אינו תמונה שהדפדפן יודע לקרוא
 */
export async function preparePhoto(file, { max = 1200, maxBytes = 1_600_000 } = {}) {
  const image = await decode(file);
  const w = image.width || image.naturalWidth;
  const h = image.height || image.naturalHeight;
  if (!w || !h) throw new Error('empty');
  let scale = Math.min(1, max / Math.max(w, h));
  let blob = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const g = canvas.getContext('2d');
    g.fillStyle = '#fff';                                   // רקע לבן לתמונה שקופה
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.drawImage(image, 0, 0, canvas.width, canvas.height);
    blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', attempt === 0 ? 0.86 : 0.78));
    if (blob && blob.size <= maxBytes) break;
    scale *= 0.75;
  }
  image.close?.();
  if (!blob) throw new Error('encode');
  return { dataUrl: await fileToDataUrl(blob), blob };
}
