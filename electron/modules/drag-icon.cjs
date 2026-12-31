// Let the shell render the preview off the main thread, including for large images.
async function dragIcon(app, nativeImage, file, image) {
  if (image) {
    try {
      const icon = await nativeImage.createThumbnailFromPath(file, { width:64, height:64 });
      if (!icon.isEmpty()) return icon;
    } catch { /* use the file icon */ }
  }
  try {
    const icon = await app.getFileIcon(file, { size:'normal' });
    if (icon && !icon.isEmpty()) return icon;
  } catch { /* caller supplies a fallback */ }
}

module.exports = { dragIcon };
