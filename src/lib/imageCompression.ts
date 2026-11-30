/**
 * Réduit les photos de justificatifs avant stockage : largeur max 1600 px,
 * JPEG qualité 0,72. Les originaux déjà enregistrés ne sont jamais modifiés.
 */
export async function compresserPhoto(file: Blob): Promise<File> {
  if (!file.type.startsWith('image/')) return file as File
  const bitmap = await createImageBitmap(file).catch(() => null)
  if (!bitmap) return file as File
  try {
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height))
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) return file as File
    context.drawImage(bitmap, 0, 0, width, height)
    const compressed = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.72))
    if (!compressed) return file as File
    // Ne pas remplacer un original déjà plus léger par un fichier plus lourd.
    if (compressed.size >= file.size) return file as File
    const name = file instanceof File ? file.name.replace(/\.[^.]+$/, '.jpg') : 'photo.jpg'
    return new File([compressed], name, { type: 'image/jpeg', lastModified: Date.now() })
  } finally {
    bitmap.close()
  }
}
