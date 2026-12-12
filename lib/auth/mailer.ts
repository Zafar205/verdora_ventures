import nodemailer from "nodemailer";

export async function sendResetEmail(to: string, link: string) {
  const host = process.env.SMTP_HOST;
  if (host) {
    const t = nodemailer.createTransport({
      host,
      port: Number(process.env.SMTP_PORT ?? 587),
      secure: process.env.SMTP_PORT === "465",
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
    });
    await t.sendMail({
      from: process.env.MAIL_FROM ?? "Sustain Agro <no-reply@localhost>",
      to,
      subject: "Reset your Sustain Agro password",
      text: `Someone asked to reset the password for this account.\n\nReset it here (valid for 1 hour, single use):\n${link}\n\nIf this wasn't you, ignore this email.`,
    });
    return;
  }
  // Without SMTP the link goes to the server log. Allowed in development, or explicitly with MAIL_MODE=console.
  if (process.env.NODE_ENV !== "production" || process.env.MAIL_MODE === "console") {
    console.log(`[auth] password reset link for ${to}: ${link}`);
  } else {
    console.error("[auth] SMTP_HOST not configured: password reset email NOT sent");
  }
}
