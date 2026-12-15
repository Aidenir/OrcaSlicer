import type { SliceResult } from '../api/projects';
import { format } from '../i18n/format';

type GcodeWarning = NonNullable<SliceResult['gcode_warnings']>[number];

/**
 * What the preview warns of once the G-code is processed, in the desktop's words
 * (GLCanvas3D::_set_warning_notification), and whether it is an error that keeps the plate from printing.
 */
export function gcodeWarning(
  t: (msgid: string) => string,
  warning: GcodeWarning,
): { text: string; error: boolean } {
  switch (warning.kind) {
    case 'conflict':
      return {
        text: format(
          t(
            'Conflicts of G-code paths have been found at layer %d, Z = %.2lfmm. Please separate the conflicted objects farther (%s <-> %s).',
          ),
          warning.layer ?? 0,
          warning.height ?? 0,
          warning.objects?.[0] ?? '',
          warning.objects?.[1] ?? '',
        ),
        error: false,
      };
    case 'outside_height':
      return { text: t('A G-code path goes beyond the max print height.'), error: true };
    case 'outside_plate':
      return { text: t('A G-code path goes beyond plate boundaries.'), error: true };
  }
}
