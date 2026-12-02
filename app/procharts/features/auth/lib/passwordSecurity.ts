export const PASSWORD_MIN_LENGTH = 15;
// GoTrue rejects credentials above bcrypt's 72-byte input boundary. This is a
// UTF-8 byte limit, not a JavaScript string-length limit; see the `maximum`
// requirement below for the authoritative check.
export const PASSWORD_MAX_LENGTH = 72;
export const PASSWORD_PASSPHRASE_LENGTH = 20;
export const PASSWORD_GENERATOR_LENGTH = 20;

const PASSWORD_SEQUENCE_LENGTH = 5;
const PASSWORD_CHARACTER_GROUPS = {
  lower: 'abcdefghijkmnopqrstuvwxyz',
  upper: 'ABCDEFGHJKLMNPQRSTUVWXYZ',
  number: '23456789',
  symbol: '!@#$%^&*()-_=+[]{};:,.?',
} as const;
const PASSWORD_GENERATOR_GROUPS = Object.values(PASSWORD_CHARACTER_GROUPS);
const PASSWORD_GENERATOR_POOL = PASSWORD_GENERATOR_GROUPS.join('');
const PASSWORD_BLOCKED_TERMS = [
  'password',
  'passw0rd',
  'qwerty',
  'letmein',
  'welcome',
  'admin',
  'login',
  'changeme',
  'default',
  'procharting',
  'procharts',
  'tradingvoo',
  'binance',
  'tradingview',
] as const;
const PASSWORD_SEQUENCE_SOURCES = [
  'abcdefghijklmnopqrstuvwxyz',
  'qwertyuiop',
  'asdfghjkl',
  'zxcvbnm',
  '0123456789',
] as const;

export interface PasswordSecurityContext {
  displayName?: string;
  email?: string;
}

export interface PasswordSecurityRequirement {
  id: 'visible' | 'length' | 'maximum' | 'variety' | 'common' | 'personal' | 'patterns';
  isMet: boolean;
  label: string;
}

export interface PasswordSecurityReport {
  isValid: boolean;
  metCount: number;
  missingRequirements: string[];
  requirements: PasswordSecurityRequirement[];
  state: 'empty' | 'building' | 'ready';
}

export type AuthOperation = 'login' | 'signup' | 'forgot-password' | 'reset-password' | 'oauth';

interface AuthErrorLike {
  code?: unknown;
  message?: unknown;
  name?: unknown;
  status?: unknown;
}

const getPasswordCharacterTypeCount = (password: string) =>
  Number(/[a-z]/.test(password)) +
  Number(/[A-Z]/.test(password)) +
  Number(/[0-9]/.test(password)) +
  Number(/[^A-Za-z0-9]/.test(password));

const getPasswordCharacters = (password: string) => Array.from(password);

const hasPasswordSequence = (password: string) => {
  const normalized = password.toLowerCase();

  return PASSWORD_SEQUENCE_SOURCES.some((source) => {
    const reversed = source.split('').reverse().join('');

    for (let index = 0; index <= source.length - PASSWORD_SEQUENCE_LENGTH; index += 1) {
      const forward = source.slice(index, index + PASSWORD_SEQUENCE_LENGTH);
      const backward = reversed.slice(index, index + PASSWORD_SEQUENCE_LENGTH);

      if (normalized.includes(forward) || normalized.includes(backward)) {
        return true;
      }
    }

    return false;
  });
};

const hasRepeatedPasswordRun = (password: string) => {
  const characters = getPasswordCharacters(password);
  let runLength = 1;

  for (let index = 1; index < characters.length; index += 1) {
    if (characters[index] === characters[index - 1]) {
      runLength += 1;
      if (runLength >= 5) return true;
    } else {
      runLength = 1;
    }
  }

  return false;
};

const getPasswordContextTerms = ({ displayName = '', email = '' }: PasswordSecurityContext) => {
  const terms = new Set<string>();
  const [emailLocalPart] = email.toLowerCase().split('@');

  for (const value of [emailLocalPart ?? '', displayName.toLowerCase()]) {
    value
      .split(/[^a-z0-9]+/)
      .filter((part) => part.length >= 3)
      .forEach((part) => terms.add(part));
  }

  return [...terms];
};

export const getPasswordSecurityReport = (
  password: string,
  context: PasswordSecurityContext = {},
): PasswordSecurityReport => {
  const normalizedPassword = password.toLowerCase();
  const characterTypeCount = getPasswordCharacterTypeCount(password);
  const contextTerms = getPasswordContextTerms(context);
  const hasCommonTerm = PASSWORD_BLOCKED_TERMS.some((term) => normalizedPassword.includes(term));
  const hasContextTerm = contextTerms.some((term) => normalizedPassword.includes(term));
  const passwordCharacterLength = getPasswordCharacters(password).length;
  const hasPassphraseLength = passwordCharacterLength >= PASSWORD_PASSPHRASE_LENGTH;
  const passwordByteLength = new TextEncoder().encode(password).byteLength;

  const requirements: PasswordSecurityRequirement[] = [
    {
      id: 'visible',
      label: 'Use at least one visible character.',
      isMet: /\S/.test(password),
    },
    {
      id: 'length',
      label: `Use at least ${PASSWORD_MIN_LENGTH} characters.`,
      isMet: passwordCharacterLength >= PASSWORD_MIN_LENGTH,
    },
    {
      id: 'maximum',
      label: `Keep it within the ${PASSWORD_MAX_LENGTH}-byte secure credential limit.`,
      isMet: passwordByteLength <= PASSWORD_MAX_LENGTH,
    },
    {
      id: 'variety',
      label: `Use at least 3 character types, or ${PASSWORD_PASSPHRASE_LENGTH}+ characters as a passphrase.`,
      isMet: characterTypeCount >= 3 || hasPassphraseLength,
    },
    {
      id: 'common',
      label: 'Avoid common words, defaults, and product names.',
      isMet: !hasCommonTerm,
    },
    {
      id: 'personal',
      label: 'Do not include your name or email.',
      isMet: !hasContextTerm,
    },
    {
      id: 'patterns',
      label: 'Avoid repeated characters and keyboard or number runs.',
      isMet: !hasRepeatedPasswordRun(password) && !hasPasswordSequence(password),
    },
  ];
  const missingRequirements = requirements
    .filter((requirement) => !requirement.isMet)
    .map((requirement) => requirement.label);
  const isValid = missingRequirements.length === 0;

  return {
    isValid,
    metCount: passwordCharacterLength === 0 ? 0 : requirements.length - missingRequirements.length,
    missingRequirements,
    requirements,
    state: passwordCharacterLength === 0 ? 'empty' : isValid ? 'ready' : 'building',
  };
};

export const formatPasswordSecurityMessage = (report: PasswordSecurityReport) =>
  `Secure password missing: ${report.missingRequirements.join(' ')}`;

const getSecureRandomIndex = (maxExclusive: number) => {
  if (!Number.isSafeInteger(maxExclusive) || maxExclusive <= 0) {
    throw new Error('Secure password generation received an invalid character set.');
  }

  const cryptoApi = globalThis.crypto;
  if (!cryptoApi?.getRandomValues) {
    throw new Error('Secure password generation is unavailable in this browser.');
  }

  const randomValues = new Uint32Array(1);
  const randomLimit = 0x1_0000_0000;
  const maxUnbiased = randomLimit - (randomLimit % maxExclusive);

  do {
    cryptoApi.getRandomValues(randomValues);
  } while (randomValues[0]! >= maxUnbiased);

  return randomValues[0]! % maxExclusive;
};

const pickSecurePasswordCharacter = (characters: string) =>
  characters[getSecureRandomIndex(characters.length)]!;

const shuffleSecurePasswordCharacters = (characters: string[]) => {
  for (let index = characters.length - 1; index > 0; index -= 1) {
    const swapIndex = getSecureRandomIndex(index + 1);
    [characters[index], characters[swapIndex]] = [characters[swapIndex]!, characters[index]!];
  }

  return characters;
};

const generateSecurePasswordCandidate = () => {
  const characters = PASSWORD_GENERATOR_GROUPS.map(pickSecurePasswordCharacter);

  while (characters.length < PASSWORD_GENERATOR_LENGTH) {
    characters.push(pickSecurePasswordCharacter(PASSWORD_GENERATOR_POOL));
  }

  return shuffleSecurePasswordCharacters(characters).join('');
};

export const generateSecurePassword = () => {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const password = generateSecurePasswordCandidate();
    if (getPasswordSecurityReport(password).isValid) return password;
  }

  throw new Error('Secure password generation failed.');
};

const readAuthError = (error: unknown) => {
  if (!error || typeof error !== 'object') {
    return {
      code: '',
      message: error instanceof Error ? error.message.toLowerCase() : '',
      name: error instanceof Error ? error.name.toLowerCase() : '',
      status: 0,
    };
  }

  const candidate = error as AuthErrorLike;
  return {
    code: typeof candidate.code === 'string' ? candidate.code.toLowerCase() : '',
    message: typeof candidate.message === 'string' ? candidate.message.toLowerCase() : '',
    name: typeof candidate.name === 'string' ? candidate.name.toLowerCase() : '',
    status: typeof candidate.status === 'number' ? candidate.status : 0,
  };
};

export const isRecoveryIdentityMiss = (error: unknown) => {
  const { code, message } = readAuthError(error);
  return (
    code.includes('user_not_found') ||
    code.includes('email_not_found') ||
    message.includes('user not found') ||
    message.includes('email address not found')
  );
};

export const getSafeAuthErrorMessage = (error: unknown, operation: AuthOperation) => {
  const { code, message, name, status } = readAuthError(error);
  const rateLimited =
    status === 429 || code.includes('over_request_rate_limit') || message.includes('rate limit');
  const credentialRejected =
    code.includes('invalid_credentials') ||
    code.includes('email_not_confirmed') ||
    message.includes('invalid login credentials') ||
    message.includes('email not confirmed');
  const retryable =
    status >= 500 ||
    code.includes('retryable') ||
    code.includes('timeout') ||
    name.includes('retryable') ||
    name === 'aborterror' ||
    name === 'timeouterror' ||
    message.includes('failed to fetch') ||
    message.includes('fetch failed') ||
    message.includes('network error') ||
    message.includes('network request') ||
    message.includes('timed out') ||
    message.includes('aborted') ||
    (status === 0 && !credentialRejected);

  if (rateLimited) {
    return operation === 'forgot-password'
      ? 'Too many reset requests. Wait a few minutes and try again.'
      : 'Too many attempts. Wait a few minutes and try again.';
  }

  if (retryable) {
    if (operation === 'signup') {
      return 'Account creation is temporarily unavailable. Check your connection and try again.';
    }
    if (operation === 'forgot-password') {
      return 'Password recovery is temporarily unavailable. Check your connection and try again.';
    }
    if (operation === 'reset-password') {
      return 'Password recovery is temporarily unavailable. Check your connection and try again while this page is open.';
    }
    return 'Secure sign-in is temporarily unavailable. Check your connection and try again.';
  }

  if (operation === 'login') {
    return 'Email or password is incorrect.';
  }

  if (operation === 'signup') {
    if (
      code.includes('weak_password') ||
      code.includes('password_hibp') ||
      message.includes('password is known to be weak') ||
      message.includes('pwned') ||
      message.includes('breached')
    ) {
      return 'Choose a stronger, unique password that has not appeared in a known data breach.';
    }
    if (code.includes('email_address_invalid') || message.includes('invalid email')) {
      return 'Enter a valid email address.';
    }
    return 'We could not create the account. Review your details and try again.';
  }

  if (operation === 'forgot-password') {
    return 'We could not send a reset link. Check your connection and try again.';
  }

  if (operation === 'reset-password') {
    if (
      code.includes('weak_password') ||
      code.includes('password_hibp') ||
      message.includes('password is known to be weak') ||
      message.includes('pwned') ||
      message.includes('breached')
    ) {
      return 'Choose a stronger, unique password that has not appeared in a known data breach.';
    }
    if (code.includes('same_password') || message.includes('different from the old password')) {
      return 'Choose a password you have not used for this account.';
    }
    return 'We could not update the password. Check your connection and try again while this recovery page is open.';
  }

  return 'Secure sign-in could not start. Try again.';
};
