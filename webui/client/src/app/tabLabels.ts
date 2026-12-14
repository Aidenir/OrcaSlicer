import { useT } from '../i18n/store';
import type { TabId } from './routes';

/** The tabs' names: the desktop's msgids, so the desktop's translations apply. */
export function useTabLabel(): (tab: TabId) => string {
  const { t } = useT();
  return (tab) => {
    switch (tab) {
      case 'home':
        return t('Home');
      case 'prepare':
        return t('Prepare');
      case 'preview':
        return t('Preview');
      case 'device':
        return t('Device');
      case 'project':
        return t('Project');
    }
  };
}
