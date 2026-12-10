import nodemailer from 'nodemailer';
import { env } from '../../config/env';

export type EmailProviderName = 'resend' | 'brevo' | 'smtp' | 'none';

export class EmailNotConfiguredError extends Error {
  constructor(
    message = 'Email delivery provider is not configured on the server. Set RESEND_API_KEY + EMAIL_FROM (recommended for deployment), BREVO_API_KEY + EMAIL_FROM, or SMTP_* credentials.'
  ) {
    super(message);
    this.name = 'EmailNotConfiguredError';
  }
}

export function getConfiguredEmailProvider(): EmailProviderName {
  const explicit = env.emailProvider;
  if (explicit === 'resend' && env.resendApiKey && env.emailFrom) return 'resend';
  if (explicit === 'brevo' && env.brevoApiKey && env.emailFrom) return 'brevo';
  if (explicit === 'smtp' && env.smtpHost && env.smtpUser && env.smtpPass) return 'smtp';
  if (explicit) return 'none';

  // Auto-detect cloud-safe HTTPS APIs before SMTP
  if (env.resendApiKey && env.emailFrom) return 'resend';
  if (env.brevoApiKey && env.emailFrom) return 'brevo';
  if (env.smtpHost && env.smtpUser && env.smtpPass) return 'smtp';
  return 'none';
}

export function isEmailProviderConfigured(): boolean {
  return getConfiguredEmailProvider() !== 'none';
}

function buildOtpEmailContent(otpCode: string, expiryMinutes: number): {
  subject: string;
  text: string;
  html: string;
} {
  const subject = `${otpCode} is your PRAVAHA verification code`;
  const text = [
    'PRAVAHA — High-Speed Rail Passenger Verification',
    '',
    `Your verification code is: ${otpCode}`,
    `This code expires in ${expiryMinutes} minutes and can be used once.`,
    '',
    'If you did not request this code, you can safely ignore this email.',
  ].join('\n');

  const html = `
    <div style="font-family:Inter,Segoe UI,Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;background:#ffffff;border:1px solid #e5e7ef;border-radius:12px;color:#101035;">
      <div style="font-size:13px;font-weight:700;letter-spacing:0.8px;color:#30229E;margin-bottom:12px;">PRAVAHA</div>
      <h2 style="margin:0 0 8px;font-size:20px;color:#101035;">Verify your email address</h2>
      <p style="margin:0 0 20px;font-size:14px;line-height:1.5;color:#5F647D;">
        Enter the one-time verification code below to sign in to your PRAVAHA passenger account.
      </p>
      <div style="background:#EDE9FE;border:1px solid #D6CCF9;border-radius:10px;padding:16px;text-align:center;margin-bottom:20px;">
        <span style="font-size:28px;font-weight:800;letter-spacing:6px;color:#30229E;">${otpCode}</span>
      </div>
      <p style="margin:0 0 8px;font-size:13px;color:#5F647D;">
        Valid for <strong>${expiryMinutes} minutes</strong> • Single use only.
      </p>
      <p style="margin:0;font-size:12px;color:#85859C;">
        If you did not request this verification code, no action is required.
      </p>
    </div>
  `.trim();

  return { subject, text, html };
}

/** Dispatches a verification OTP email via HTTPS API (Resend / Brevo) or TLS SMTP. */
export async function sendOtpEmail(
  email: string,
  otpCode: string,
  expiryMinutes = 5
): Promise<void> {
  const provider = getConfiguredEmailProvider();
  if (provider === 'none') {
    throw new EmailNotConfiguredError();
  }

  const { subject, text, html } = buildOtpEmailContent(otpCode, expiryMinutes);
  const fromHeader = `${env.emailFromName} <${env.emailFrom || env.smtpUser}>`;

  if (provider === 'resend') {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.resendApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: fromHeader,
        to: [email],
        subject,
        text,
        html,
      }),
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new Error(`Resend email delivery failed (${res.status}): ${errBody.slice(0, 160)}`);
    }
    return;
  }

  if (provider === 'brevo') {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': env.brevoApiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        sender: { name: env.emailFromName, email: env.emailFrom },
        to: [{ email }],
        subject,
        textContent: text,
        htmlContent: html,
      }),
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new Error(`Brevo email delivery failed (${res.status}): ${errBody.slice(0, 160)}`);
    }
    return;
  }

  const transporter = nodemailer.createTransport({
    host: env.smtpHost,
    port: env.smtpPort,
    secure: env.smtpSecure || env.smtpPort === 465,
    auth: {
      user: env.smtpUser,
      pass: env.smtpPass,
    },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  });

  await transporter.sendMail({
    from: fromHeader,
    to: email,
    subject,
    text,
    html,
  });
}
