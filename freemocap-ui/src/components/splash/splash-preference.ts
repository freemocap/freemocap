import {loadFromStorage, saveToStorage} from '@/store/persistence';

const KEY = 'splash.showsOnLaunch';

export const splashShowsOnLaunch = (): boolean => loadFromStorage(KEY, true);
export const setSplashShowsOnLaunch = (shows: boolean): void => saveToStorage(KEY, shows);
