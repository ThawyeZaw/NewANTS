export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface RenderedEmailTemplate {
  subject: string;
  text: string;
  html: string;
}

export function buildVerificationEmail(options: {
  name: string;
  verifyUrl: string;
  expiresHours?: number;
}): RenderedEmailTemplate {
  const expiresHours = options.expiresHours ?? 24;
  const displayName = options.name.trim() || 'Scholar';
  const safeName = escapeHtml(displayName);
  const safeUrl = escapeHtml(options.verifyUrl);

  const subject = 'Verify your ANTs account email';
  const text = [
    `Hi ${displayName},`,
    '',
    'Welcome to The ANTs (Study & Flow). Please verify your email address using the link below:',
    options.verifyUrl,
    '',
    `This link expires in ${expiresHours} hours and can only be used once.`,
    'If you did not create an ANTs account, you can safely ignore this message.',
  ].join('\n');

  const html = `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:24px;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;">
    <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:14px;padding:28px;">
      <p style="margin:0 0 8px;font-size:12px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#d97706;">The ANTs Ecosystem</p>
      <h1 style="margin:0 0 12px;font-size:20px;font-weight:700;color:#0f172a;">Verify your email address</h1>
      <p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#334155;">Hi ${safeName}, confirm your email address to keep your Study and Flow account secure.</p>
      <p style="margin:0 0 20px;">
        <a href="${safeUrl}" style="display:inline-block;background:#f59e0b;color:#111827;text-decoration:none;font-weight:700;font-size:14px;padding:11px 20px;border-radius:10px;">Verify Email Address</a>
      </p>
      <p style="margin:0 0 8px;font-size:12px;line-height:1.5;color:#64748b;">Or copy this link into your browser:</p>
      <p style="margin:0 0 16px;font-size:12px;word-break:break-all;color:#334155;">${safeUrl}</p>
      <p style="margin:0;font-size:12px;color:#64748b;">Expires in ${expiresHours} hours. If you didn&apos;t sign up, you can ignore this email.</p>
    </div>
  </body>
</html>`;

  return { subject, text, html };
}

export function buildPasswordResetEmail(options: {
  name: string;
  resetUrl: string;
  expiresMinutes?: number;
}): RenderedEmailTemplate {
  const expiresMinutes = options.expiresMinutes ?? 60;
  const displayName = options.name.trim() || 'Scholar';
  const safeName = escapeHtml(displayName);
  const safeUrl = escapeHtml(options.resetUrl);

  const subject = 'Reset your ANTs password';
  const text = [
    `Hi ${displayName},`,
    '',
    'We received a request to reset the password for your ANTs account. Open the link below to choose a new password:',
    options.resetUrl,
    '',
    `This link expires in ${expiresMinutes} minutes and can only be used once.`,
    'If you did not request a password reset, you can safely ignore this email — your password will not change.',
  ].join('\n');

  const html = `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:24px;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;">
    <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:14px;padding:28px;">
      <p style="margin:0 0 8px;font-size:12px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#d97706;">The ANTs Ecosystem</p>
      <h1 style="margin:0 0 12px;font-size:20px;font-weight:700;color:#0f172a;">Reset your password</h1>
      <p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#334155;">Hi ${safeName}, click below to set a new password for your Flow and Study account.</p>
      <p style="margin:0 0 20px;">
        <a href="${safeUrl}" style="display:inline-block;background:#f59e0b;color:#111827;text-decoration:none;font-weight:700;font-size:14px;padding:11px 20px;border-radius:10px;">Reset Password</a>
      </p>
      <p style="margin:0 0 8px;font-size:12px;line-height:1.5;color:#64748b;">Or copy this link into your browser:</p>
      <p style="margin:0 0 16px;font-size:12px;word-break:break-all;color:#334155;">${safeUrl}</p>
      <p style="margin:0;font-size:12px;color:#64748b;">Expires in ${expiresMinutes} minutes. If you didn&apos;t request this, no action is needed.</p>
    </div>
  </body>
</html>`;

  return { subject, text, html };
}
