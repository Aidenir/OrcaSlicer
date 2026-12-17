import { expect, it } from 'vitest';
import { toolpathObj } from './toolpathObj';

it('matches desktop caps, cross sections and selected moves', async () => {
  const source = {
    getViewVisibleRange: (): [number, number] => [1, 2],
    getVertex: (i: number) => ({
      type: 10,
      position: new Float32Array([i, 0, 1]),
      width: 0.4,
      height: 0.2,
      role: 1,
    }),
    isExtrusionRoleVisible: () => true,
  };
  const obj = await toolpathObj(source)!.text();
  expect(obj.match(/^v /gm)).toHaveLength(10);
  expect(obj.match(/^f /gm)).toHaveLength(16);
  for (const vertex of ['0.9 0 1', '2.1 0 1', '1 -0.2 1', '2 0 1.1'])
    expect(obj).toContain('v ' + vertex + '\n');
  expect(toolpathObj({ ...source, isExtrusionRoleVisible: () => false })).toBeUndefined();
});
