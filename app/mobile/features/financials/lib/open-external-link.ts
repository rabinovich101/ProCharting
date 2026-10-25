import { Linking } from 'react-native';

/** Opens a stored URL (a company's or a fund issuer's site); one no app can open leaves the page as it is. */
export const openExternalLink = (href: string): void => {
  Linking.openURL(href).catch(() => undefined);
};
