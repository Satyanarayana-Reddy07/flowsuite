// Password reset email through Brevo's HTTPS API (Render's free plan blocks SMTP ports).
export async function sendReset(to: string, link: string) {
  const key = process.env.BREVO_API_KEY,
    from = process.env.MAIL_FROM;
  if (!key || !from) {
    // local development only: never write reset links to cloud logs
    if (process.env.RENDER) console.warn('Email is not configured: set BREVO_API_KEY and MAIL_FROM');
    else console.log('Password reset link:', link);
    return;
  }
  const r = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': key, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sender: { email: from, name: 'FlowSuite' },
      to: [{ email: to }],
      subject: 'Reset your FlowSuite password',
      textContent: `Set a new password (the link works for 1 hour):\n${link}\n\nIf you did not ask for this, ignore this email.`,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!r.ok) throw new Error('Email API returned ' + r.status + ' ' + (await r.text()));
}
