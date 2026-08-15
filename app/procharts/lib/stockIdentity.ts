const COMPANY_NAME_STOP_WORDS = new Set([
  'and',
  'class',
  'co',
  'com',
  'company',
  'common',
  'corp',
  'corporation',
  'group',
  'holding',
  'holdings',
  'inc',
  'incorporated',
  'limited',
  'ltd',
  'ordinary',
  'of',
  'plc',
  'reit',
  'share',
  'shares',
  'stock',
  'the',
]);

const LOGO_PATH_STOP_WORDS = new Set([
  ...COMPANY_NAME_STOP_WORDS,
  'admin',
  'asset',
  'assets',
  'big',
  'file',
  'finnhubimage',
  'gif',
  'image',
  'images',
  'jpeg',
  'jpg',
  'logo',
  'png',
  'publicdatany',
  'static',
  'svg',
  'webp',
]);

const getRawIdentityTokens = (value: string) => value.toLowerCase().match(/[a-z0-9]+/g) ?? [];

const getIdentityTokens = (value: string, stopWords: ReadonlySet<string>) =>
  getRawIdentityTokens(value).filter((token) => !stopWords.has(token));

const getCompanyIdentityTokens = (name: string) => {
  const tokens = getRawIdentityTokens(name);
  return tokens.filter((token, index) => {
    if (COMPANY_NAME_STOP_WORDS.has(token)) return false;

    const previousToken = tokens[index - 1];
    return !(
      token.length === 1 &&
      (previousToken === 'class' || previousToken === 'share' || previousToken === 'shares')
    );
  });
};

const getCompanyIdentityKey = (name: string) => getCompanyIdentityTokens(name).join('');

const identityTokensMatch = (left: string, right: string) =>
  left === right ||
  (Math.min(left.length, right.length) >= 4 && (left.startsWith(right) || right.startsWith(left)));

const normalizeClassShareSymbol = (symbol: string) =>
  symbol
    .trim()
    .toUpperCase()
    .replace(/^([A-Z0-9]+)[.-]([A-Z])$/, '$1-$2');

export const stockSymbolsMatch = (left: string, right: string) =>
  left.trim().toUpperCase() === right.trim().toUpperCase() ||
  normalizeClassShareSymbol(left) === normalizeClassShareSymbol(right);

export const stockCompanyNamesMatch = (left: string, right: string) => {
  const leftKey = getCompanyIdentityKey(left);
  return leftKey.length > 0 && leftKey === getCompanyIdentityKey(right);
};

export const isStockLogoIdentityMatch = (logoReference: string, symbol: string, name: string) => {
  let logoPath = logoReference;
  try {
    logoPath = decodeURIComponent(new URL(logoReference).pathname);
  } catch {
    // Scanner logo ids are slugs rather than full URLs.
  }

  const logoFileName = logoPath.split('/').filter(Boolean).at(-1) ?? '';
  const logoStem = logoFileName.replace(/\.[a-z0-9]+$/i, '').replace(/--big$/i, '');
  const logoTokens = new Set(getIdentityTokens(logoStem, LOGO_PATH_STOP_WORDS));
  const ticker = symbol.toLowerCase().replace(/[^a-z0-9]/g, '');
  const normalizedLogoStem = logoStem.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (ticker.length >= 2 && normalizedLogoStem === ticker) return true;

  const companyTokens = getCompanyIdentityTokens(name);
  const logoIdentityTokens = [...logoTokens];
  return (
    companyTokens.length > 0 &&
    logoIdentityTokens.length > 0 &&
    logoIdentityTokens.every((logoToken) =>
      companyTokens.some((companyToken) => identityTokensMatch(companyToken, logoToken)),
    )
  );
};
