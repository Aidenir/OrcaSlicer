import { describe, expect, it } from 'vitest';

import { themedSvg } from './iconSource';

const SVG =
  '<svg><path fill="#262E30"/><path stroke="#949494"/><rect fill="#009688"/><g fill="#0x00AE42"/></svg>';

describe('themedSvg', () => {
  it('applies the light table', () => {
    expect(themedSvg('cog', SVG, false)).toBe(
      '<svg><path fill="#262E30"/><path stroke="#7C8282"/><rect fill="#009688"/><g fill="#009688"/></svg>',
    );
  });

  it('applies the dark table in the desktop order', () => {
    // "#0x00AE42" is replaced after "#009688", so it ends up as the light Orca colour, as on the desktop.
    expect(themedSvg('cog', SVG, true)).toBe(
      '<svg><path fill="#EFEFF0"/><path stroke="#949494"/><rect fill="#00675b"/><g fill="#009688"/></svg>',
    );
  });

  it('darkens unquoted Orca colours only in toggle_on icons', () => {
    const style = '<svg style="fill:#009688"/>';
    expect(themedSvg('switch', style, true)).toBe(style);
    expect(themedSvg('toggle_on', style, true)).toBe('<svg style="fill:#00675b"/>');
  });

  it('leaves printer thumbnails alone', () => {
    expect(themedSvg('printer_thumbnail_x1', SVG, true)).toBe(SVG);
  });
});
