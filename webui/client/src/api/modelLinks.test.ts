import { expect, it } from 'vitest';
import { modelLink, supported } from './modelLinks';

it('accepts shared model links without forwarding tracking parameters', () => {
  expect(modelLink('https://www.thingiverse.com/thing:763622/files?ref=a')).toMatchObject({
    site: 'thingiverse',
    id: '763622',
    url: 'https://thingiverse.com/thing:763622/files',
  });
  expect(modelLink(' https://www.printables.com/de/model/3161-3dbenchy/files ')).toMatchObject({
    site: 'printables',
    id: '3161',
  });
  expect(modelLink('https://makerworld.com/en/models/14551-light#profileId-21437')).toMatchObject({
    site: 'makerworld',
    id: '14551',
    profile: '21437',
  });
  for (const url of [
    'https://www.printables.com.evil.test/model/1',
    'http://makerworld.com@localhost/models/3',
    'https://makerworld.com/models/3abc',
    'https://thingiverse.com:8000/thing:4',
    'file:///thing:2',
  ])
    expect(modelLink(url)).toBeUndefined();
  expect(supported('sample.STL')).toBe(true);
  expect(supported('../sample.STL')).toBe(false);
  expect(supported('plate.gcode.3mf')).toBe(false);
});
