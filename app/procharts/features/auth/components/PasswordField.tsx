'use client';

import { useMemo, useState } from 'react';

import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  generateSecurePassword,
  getPasswordSecurityReport,
  type PasswordSecurityContext,
  type PasswordSecurityReport,
} from '../lib/passwordSecurity';

interface PasswordFieldProps {
  autoFocus?: boolean;
  context?: PasswordSecurityContext;
  describedBy?: string;
  disabled?: boolean;
  errorMessageId?: string;
  id: string;
  invalid?: boolean;
  label: string;
  mode: 'current' | 'new' | 'confirmation';
  onChange: (value: string) => void;
  onError?: (message: string) => void;
  report?: PasswordSecurityReport;
  showGuidance?: boolean;
  showTools?: boolean;
  value: string;
}

const READINESS_SEGMENTS = [1, 3, 5, 7] as const;

function PasswordVisibilityIcon({ visible }: { visible: boolean }) {
  return visible ? (
    <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24">
      <path d="M3 3l18 18" />
      <path d="M10.6 10.6A2 2 0 0 0 12 14a2 2 0 0 0 1.4-.6" />
      <path d="M9.9 5.2A10.4 10.4 0 0 1 12 5c5.5 0 9 5.3 9 7a6.8 6.8 0 0 1-1.8 2.8" />
      <path d="M6.6 6.6C4.4 8 3 10.5 3 12c0 1.7 3.5 7 9 7 1.3 0 2.5-.3 3.5-.8" />
    </svg>
  ) : (
    <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24">
      <path d="M2.8 12s3.4-7 9.2-7 9.2 7 9.2 7-3.4 7-9.2 7-9.2-7-9.2-7Z" />
      <circle cx="12" cy="12" r="2.7" />
    </svg>
  );
}

export function PasswordField({
  autoFocus = false,
  context = {},
  describedBy,
  disabled = false,
  errorMessageId,
  id,
  invalid,
  label,
  mode,
  onChange,
  onError,
  report: suppliedReport,
  showGuidance = false,
  showTools = false,
  value,
}: PasswordFieldProps) {
  const [visible, setVisible] = useState(false);
  const [copyState, setCopyState] = useState<'idle' | 'copied'>('idle');
  const computedReport = useMemo(() => getPasswordSecurityReport(value, context), [context, value]);
  const report = suppliedReport ?? computedReport;
  const isNewPassword = mode !== 'current';
  const guidanceId = `${id}-guidance`;
  const requirementsId = `${id}-requirements`;
  const isInvalid = invalid ?? (mode === 'new' && value.length > 0 && !report.isValid);
  const descriptionIds = [showGuidance ? guidanceId : undefined, describedBy]
    .filter(Boolean)
    .join(' ');
  const readinessLabel =
    report.state === 'ready'
      ? 'Standard ready'
      : report.state === 'building'
        ? `${report.metCount} of ${report.requirements.length} checks ready`
        : 'Not started';

  const handlePasswordGenerate = () => {
    try {
      onChange(generateSecurePassword());
      setVisible(true);
      setCopyState('idle');
    } catch (error) {
      onError?.(error instanceof Error ? error.message : 'Secure password generation failed.');
    }
  };

  const handlePasswordCopy = async () => {
    if (!value) return;

    try {
      await navigator.clipboard.writeText(value);
      setCopyState('copied');
    } catch {
      onError?.('Copy is unavailable. Select the password and copy it manually.');
    }
  };

  return (
    <div className="header-panel-field auth-password-field">
      <label htmlFor={id}>{label}</label>
      <div className="auth-password-control">
        <input
          id={id}
          aria-describedby={descriptionIds || undefined}
          aria-errormessage={isInvalid ? errorMessageId : undefined}
          aria-invalid={isInvalid || undefined}
          autoComplete={mode === 'current' ? 'current-password' : 'new-password'}
          autoFocus={autoFocus}
          disabled={disabled}
          maxLength={isNewPassword ? PASSWORD_MAX_LENGTH : undefined}
          minLength={isNewPassword ? PASSWORD_MIN_LENGTH : undefined}
          placeholder={
            mode === 'current' ? 'Your password' : `${PASSWORD_MIN_LENGTH}+ unique characters`
          }
          required
          type={visible ? 'text' : 'password'}
          value={value}
          onChange={(event) => {
            onChange(event.target.value);
            setCopyState('idle');
          }}
        />
        <button
          type="button"
          className="auth-password-visibility"
          aria-label={visible ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
          disabled={disabled}
          title={visible ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
          onClick={() => setVisible((current) => !current)}
        >
          <PasswordVisibilityIcon visible={visible} />
        </button>
      </div>
      {showGuidance ? (
        <div className="auth-password-guidance" id={guidanceId} data-state={report.state}>
          <div className="auth-password-guidance-header">
            <div>
              <strong>Secure password standard</strong>
              <span className="auth-password-readiness">{readinessLabel}</span>
            </div>
            {showTools ? (
              <div className="auth-password-tool-row">
                <button
                  type="button"
                  className="auth-password-tool"
                  disabled={disabled}
                  onClick={handlePasswordGenerate}
                >
                  Generate secure password
                </button>
                <button
                  type="button"
                  className="auth-password-tool auth-password-copy"
                  disabled={disabled || value.length === 0}
                  onClick={() => void handlePasswordCopy()}
                >
                  {copyState === 'copied' ? 'Copied' : 'Copy'}
                </button>
              </div>
            ) : null}
          </div>
          <div className="auth-password-readiness-rail" aria-hidden="true">
            {READINESS_SEGMENTS.map((threshold) => (
              <span key={threshold} data-ready={report.metCount >= threshold ? 'true' : 'false'} />
            ))}
          </div>
          <p>
            Use a unique password from a password manager or generate one here. Credentials stay in
            the dedicated authentication service, separate from chart data.
          </p>
          <ul className="auth-password-requirements" id={requirementsId}>
            {report.requirements.map((requirement) => (
              <li key={requirement.id} className={requirement.isMet ? 'met' : 'missing'}>
                <span className="auth-password-requirement-dot" aria-hidden="true" />
                <span>{requirement.label}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
