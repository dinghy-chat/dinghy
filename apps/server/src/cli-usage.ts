export const USAGE = `Usage:
  chat sign-in-link <email>
      Prints a sign-in link for an operator. It works once, for 15 minutes. This works with no
      mail server.
  chat test-email <email>
      Sends one email with the settings in .env, and prints what the mail server answered.
  chat two-factor-reset <email>
      Turns off two-step sign-in for an operator who lost their authenticator app and their
      recovery codes, and ends their sessions. Check first that the request comes from them.
  chat export <workspace-id> <file.tar>
      Writes a workspace's data and images to one file. The signing secret stays out of it.
  chat import <file.tar> [--link-members]
      Adds an exported workspace to this server. It refuses a workspace that is already here. When
      its members have accounts here, it names them and stops, until you pass --link-members.
      The workspace gets a new signing secret, which an owner sees in Settings.
  chat migrate
      Creates the database roles and runs pending migrations under a lock. On an install that holds
      data, it takes a backup first. It reads ADMIN_DATABASE_URL, and ROLE_SECRETS_DIR for passwords.
  chat backup
      Writes the database, images and app secrets to one private file in BACKUP_DIR. With
      BACKUP_S3_BUCKET set, it also uploads a copy that only the backup private key can open. With
      BACKUP_HEARTBEAT_URL set, it then pings that address, so a monitor can alert when a night has no
      backup. Run it with the same settings as chat migrate.
  chat restore <file>
      Replaces this server's data with a backup. Stop the app first. A failure leaves the old data.
      An encrypted backup needs BACKUP_PRIVATE_KEY.
  chat backup-key
      Makes a new key pair for the remote copy, and prints the private key once.
  chat init
      For the install's init service: writes the secrets, and leaves existing ones alone.
  chat setup [--telemetry on|off] [--email <email>] [--name <name>] [--workspace <name>] [--origin <https://site>]
      Creates the owner, the workspace and the web push keys, and prints the widget snippet. It asks
      for anything you leave out. It runs once. Use --telemetry off to skip daily usage reports.
  chat signups
      For the cloud: prints CSV of the owners of workspaces that wait for the cloud to open, with
      email, name, workspace and signup time. An account that has not created its workspace yet is
      not listed. Run it with the same settings as chat migrate.
  chat workspaces
      Lists each workspace's ID, public key, state and name. The export and suspend commands take
      the ID. Run it with the same settings as chat migrate.
  chat suspend <workspace-id> [reason]
      Stops a workspace: nobody can send or upload, its widget goes off and its open chats close.
      Its operators can still sign in and read, and see a banner. The reason is for you, and they do
      not see it. Run it with the same settings as chat migrate.
  chat unsuspend <workspace-id>
      Lifts a suspension.
  chat allow-emails <workspace-id>
      Lifts the limits on a workspace whose emails to visitors bounced too often or were reported as
      spam, and forgets those bounces and reports. Run it with the same settings as chat migrate.
  chat free <workspace-id>
      For the cloud: turns on a workspace that never pays, with no Stripe subscription. It keeps
      the plan's limits. It refuses a workspace that has a subscription.
  chat demo <workspace-id> [--yes]
      For the cloud's app review account: replaces the workspace's conversations, visitors,
      contacts, labels and saved replies with the Harbor Coffee demo, and adds its teammates within
      the operator limit, after open invites. The workspace's owner plays the demo's owner. It
      leaves campaigns as they are, and sends no email, push or webhook. Without --yes, it only prints what it would do. Run it with the same settings as
      chat migrate.
  chat push-keys
      For development: prints new VAPID keys for web push. Changing the keys ends every device's
      subscription, so make them once.
  chat create-operator <email> <name> [--workspace <name> --origin <https://site>]
      For development: creates an operator, and optionally a workspace that it owns, and prints a
      sign-in link.`;
