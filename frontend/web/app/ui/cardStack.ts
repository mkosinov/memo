export const STACK_COUNT = 7;

export const STACK = Array.from({ length: STACK_COUNT }, (_, index) => ({
  scale: +(1 - index * 0.1).toFixed(1),
  x: index * 30,
  top: `${1 + index * 5}%`,
  zIndex: 30 - index * 5,
}));

export const SWIPE_THRESHOLD = 80;
export const SWIPE_VELOCITY = 500;
export const STACK_SPRING = { type: 'spring', stiffness: 180, damping: 20, mass: 2.4 } as const;
