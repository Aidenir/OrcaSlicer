import { describe, expect, it } from 'vitest';

import { rotateRelative } from './rotation';

const close = (a: readonly number[], b: readonly number[]) =>
  a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, 3));

describe('rotateRelative', () => {
  it('adds a turn about one axis to an instance not rotated', () => {
    close(rotateRelative([0, 0, 0], [0, 0, 30]), [0, 0, 30]);
    close(rotateRelative([0, 0, 0], [45, 0, 0]), [45, 0, 0]);
  });

  it('adds turns about Z', () => {
    close(rotateRelative([0, 0, 30], [0, 0, 15]), [0, 0, 45]);
  });

  it('turns about the world axes, not the instance own ones', () => {
    // Turned 90° about Z, a turn about world X is one about the instance's −Y.
    close(rotateRelative([0, 0, 90], [30, 0, 0]), [0, -30, 90]);
  });
});
