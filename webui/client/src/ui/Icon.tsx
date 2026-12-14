import { useEffect, useState } from 'react';

import { useDarkMode } from '../app/theme';
import { loadIconUrl, peekIconUrl } from './iconSource';
import type { IconName } from './icons.gen';

interface IconProps {
  name: IconName;
  /** Height in CSS pixels; the width follows the icon's proportions, as on the desktop. */
  size?: number;
  /** Text for assistive technology; without it the icon is decorative. */
  label?: string;
  className?: string;
}

/**
 * One of the desktop's icons (resources/images), coloured for the current theme as the desktop
 * colours it. Drawn as an <img>, so an icon's ids and scripts never reach the page.
 */
export function Icon({ name, size = 16, label, className }: IconProps) {
  const dark = useDarkMode();
  const [loaded, setLoaded] = useState<{ key: string; url: string }>();
  const key = `${dark}:${name}`;
  const url = peekIconUrl(name, dark) ?? (loaded?.key === key ? loaded.url : undefined);

  useEffect(() => {
    if (url) return;
    let current = true;
    loadIconUrl(name, dark).then(
      (u) => current && setLoaded({ key, url: u }),
      (error: unknown) => console.error(error),
    );
    return () => {
      current = false;
    };
  }, [name, dark, key, url]);

  const className_ = ['orca-icon', className].filter(Boolean).join(' ');
  if (!url)
    return <span className={className_} style={{ height: size, minWidth: size }} aria-hidden="true" />;
  return (
    <img
      className={className_}
      src={url}
      height={size}
      alt={label ?? ''}
      aria-hidden={label ? undefined : true}
      draggable={false}
    />
  );
}
