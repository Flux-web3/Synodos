import type { FastifyBaseLogger } from 'fastify';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  /** Category for logging; the body is never logged. */
  kind: 'PASSWORD_RESET' | 'PASSWORD_CHANGED';
}

/**
 * Mail port. No hosted provider is implemented: the zero-cost staging constraint excludes buying a
 * sender domain, and another project's provider key must not be reused (docs/ops/staging-architecture-decision.md).
 */
export interface Mailer {
  /**
   * Whether a message handed to send() actually reaches the recipient (or, in tests, a recorded
   * outbox). Flows whose only purpose is delivering a secret by email (password reset) must refuse
   * when this is false instead of telling the user a message was sent.
   */
  readonly deliverable: boolean;
  send(message: MailMessage): Promise<void>;
}

/**
 * Local development mailer: prints the message to stdout so a developer can follow reset links.
 * Refuses to run outside local/test so tokens never land in deployed logs.
 */
export class ConsoleMailer implements Mailer {
  readonly deliverable: boolean;
  constructor(
    private readonly log: FastifyBaseLogger,
    private readonly appEnv: string,
  ) {
    // Printing to the developer's own terminal is delivery only on a developer machine.
    this.deliverable = appEnv === 'local' || appEnv === 'test';
  }
  async send(message: MailMessage): Promise<void> {
    if (!this.deliverable) {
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
  /** Tests construct an undeliverable mailer to exercise the deployed no-provider behaviour. */
  constructor(readonly deliverable = true) {}
  async send(message: MailMessage): Promise<void> {
    if (!this.deliverable) return; // emulate a transport that cannot deliver: nothing is recorded
    this.sent.push(message);
  }
}
