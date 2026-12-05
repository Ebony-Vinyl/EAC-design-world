const TYPES = ['zoom-in', 'zoom-out', 'pan-left', 'pan-right', 'pan-up', 'pan-down'];

export function validateClipMotion(motion, index) {
  if (motion === undefined || motion === null) return null;
  const label = index === undefined ? 'motion' : `片段 ${index} 的 motion`;
  if (typeof motion !== 'object' || Array.isArray(motion)) {
    throw new TypeError(`${label} 必须是对象或 null`);
  }
  if (!TYPES.includes(motion.type)) {
    throw new TypeError(`${label}.type 必须是 ${TYPES.join('、')} 之一`);
  }
  const amount = motion.amount === undefined ? 0.12 : motion.amount;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0 || amount > 0.5) {
    throw new TypeError(`${label}.amount 必须是 0 到 0.5 之间的有限数字`);
  }
  return { type: motion.type, amount };
}
