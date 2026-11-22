import type { FastifyBaseLogger } from 'fastify';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  /** Category for logging; the body is never logged. */
  kind: 'PASSWORD_RESET' | 'PASSWORD_CHANGED';
}

/** Mail port. Resend adapter is not implemented yet (no approved account/key). */
export interface Mailer {
  send(message: MailMessage): Promise<void>;
}

/**
 * Local development mailer: prints the message to stdout so a developer can follow reset links.
 * Refuses to run outside local/test so tokens never land in deployed logs.
 */
export class ConsoleMailer implements Mailer {
  constructor(
    private readonly log: FastifyBaseLogger,
    private readonly appEnv: string,
  ) {}
  async send(message: MailMessage): Promise<void> {
    if (this.appEnv !== 'local' && this.appEnv !== 'test') {
      this.log.error(
        { kind: message.kind },
        'no production mail transport configured; message not sent',
      );
      return;
    }
    this.log.info({ kind: message.kind }, 'dev mail generated (printed to stdout, not logged)');
    process.stdout.write(
      `\n--- DEV MAIL to ${message.to} ---\n${message.subject}\n${message.text}\n--- END ---\n`,
    );
  }
}

export class MemoryMailer implements Mailer {
  readonly sent: MailMessage[] = [];
  async send(message: MailMessage): Promise<void> {
    this.sent.push(message);
  }
}
