export interface MobileAuthUser {
  id: string;
  email: string;
  displayName: string;
}

export interface MobileAuthController {
  ready: boolean;
  user: MobileAuthUser | null;
  busy: boolean;
  error: string | null;
  notice: string | null;
  login: (email: string, password: string) => Promise<boolean>;
  signup: (email: string, password: string, displayName: string) => Promise<boolean>;
  recover: (email: string) => Promise<boolean>;
  logout: () => Promise<void>;
  clearFeedback: () => void;
  retryInitialization: () => void;
}
