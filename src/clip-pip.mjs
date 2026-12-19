// Shared by save, the browser cut preview and the final FFmpeg composite. The inset
// contains the same letterboxed frame as a full-size layer, including its grade.
export const pipCorners = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];

export function validateClipPip(pip, kind) {
  if (pip == null) return null;
  if (!['video', 'image'].includes(kind)) throw new TypeError('画中画需要视频或图片素材');
  if (typeof pip !== 'object' || Array.isArray(pip) || pip.version !== 1 || !pipCorners.includes(pip.corner)) {
    throw new TypeError('画中画版本或位置无效');
  }
  if (!Number.isFinite(pip.width) || pip.width < 0.15 || pip.width > 0.6) throw new RangeError('画中画宽度须为画面的 15% 到 60%');
  if (!Number.isFinite(pip.margin) || pip.margin < 0 || pip.margin > 0.15) throw new RangeError('画中画边距须为画面的 0% 到 15%');
  return { version: 1, corner: pip.corner, width: pip.width, margin: pip.margin };
}

export function pictureInPictureRect(clip, frame) {
  const pip = validateClipPip(clip.pip, clip.kind);
  if (!pip) return null;
  // Match the chroma grid of the yuv420p intermediates, even on odd percentage sizes.
  const even = value => 2 * Math.round(value / 2);
  const width = even(frame.width * pip.width), height = even(frame.height * pip.width);
  const dx = even(frame.width * pip.margin), dy = even(frame.height * pip.margin);
  const x = pip.corner.endsWith('left') ? dx : frame.width - width - dx;
  const y = pip.corner.startsWith('top') ? dy : frame.height - height - dy;
  return { x, y, width, height };
}
