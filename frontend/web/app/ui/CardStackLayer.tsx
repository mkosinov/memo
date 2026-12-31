'use client';

import { motion, type HTMLMotionProps } from 'framer-motion';
import { STACK } from './cardStack';

export function CardStackLayer({
  depth, style, children, ...props
}: HTMLMotionProps<'div'> & { depth: number }) {
  const layer = STACK[Math.min(depth, STACK.length - 1)];
  return (
    <motion.div
      {...props}
      style={{ zIndex: layer.zIndex, transformOrigin: 'center top', ...style }}
    >
      {children}
    </motion.div>
  );
}
