/**
 * Plain-language text for the `?error=` codes Better Auth sends back after a
 * Google round trip, or a sign-up refused while the switch is off.
 */
export function authErrorMessage(code: string | undefined): string | null {
  if (!code) return null;
  switch (code.toLowerCase()) {
    case "signup_disabled":
      return "There's no account for that address and sign-up is closed. Ask an administrator to create one for you.";
    case "account_not_linked":
      return "An account with this email already exists. Sign in with your password, then connect Google from your profile.";
    case "email_not_verified":
      return "Confirm your email address first: use the link we sent you.";
    case "access_denied":
      return "Google sign-in was cancelled.";
    case "banned":
      return "This account has been suspended.";
    default:
      return "Google sign-in didn't work. Try again, or use your email and password.";
  }
}
