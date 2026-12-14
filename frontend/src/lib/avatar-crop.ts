export function avatarCrop(
  width: number,
  height: number,
  zoom: number,
  horizontal: number,
  vertical: number,
) {
  const side = Math.min(width, height) / zoom

  return {
    x: (width - side) * horizontal / 100,
    y: (height - side) * vertical / 100,
    side,
  }
}
