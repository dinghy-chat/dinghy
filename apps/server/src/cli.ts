// The `chat` command. It runs on the server, with the same settings as the app.
//
// Each command imports what it needs when it runs. The whole app takes most of a second to load, and
// visitors wait for `init` and `migrate` during an upgrade.
import { USAGE } from "./cli-usage.ts";

async function main(): Promise<number> {
  const [command, ...args] = process.argv.slice(2);
  switch (command) {
    case "push-keys": {
      const { generateVAPIDKeys } = await import("web-push");
      const keys = generateVAPIDKeys();
      console.log(`VAPID_PUBLIC_KEY=${keys.publicKey}\nVAPID_PRIVATE_KEY=${keys.privateKey}`);
      return 0;
    }
    case "init": {
      const { runInit } = await import("./install.ts");
      return runInit(process.env.INIT_DIR ?? "/init");
    }
    case "migrate":
    case "backup":
    case "restore":
    case "backup-key": {
      const { databaseCommand } = await import("./cli-database.ts");
      return databaseCommand(command, args);
    }
    case "signups":
    case "workspaces":
    case "suspend":
    case "unsuspend":
    case "allow-emails":
    case "free":
    case "demo": {
      const { adminCommand } = await import("./cli-app.ts");
      return adminCommand(command, args);
    }
    case "sign-in-link":
    case "two-factor-reset":
    case "create-operator":
    case "export":
    case "import":
    case "setup": {
      const { appCommand } = await import("./cli-app.ts");
      return appCommand(command, args);
    }
    case "test-email": {
      const { testEmailCommand } = await import("./cli-app.ts");
      return testEmailCommand(args);
    }
    default:
      console.error(USAGE);
      return 2;
  }
}

process.exitCode = await main();
