export interface MobileAuthUser {
  id: string;
  email: string;
  displayName: string;
}

export type MobileOAuthProvider = 'google' | 'github';

export interface MobileAuthController {
  ready: boolean;
  user: MobileAuthUser | null;
  busy: boolean;
  error: string | null;
  notice: string | null;
  login: (email: string, password: string) => Promise<boolean>;
  loginWithProvider: (provider: MobileOAuthProvider) => Promise<void>;
  signup: (email: string, password: string, displayName: string) => Promise<boolean>;
  recover: (email: string) => Promise<boolean>;
  logout: () => Promise<void>;
  clearFeedback: () => void;
  retryInitialization: () => void;
}
